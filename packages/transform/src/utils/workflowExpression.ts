/**
 * A workflow `{% expression %}` over sealed values (compose template `workflowExpression`).
 *
 * The workflow worker cannot read a run's text, so it cannot evaluate an expression on it. It
 * sends the expression, the data it reads with each sealed value replaced by a marked name, and
 * the values; here the values are put back, the expression is evaluated, and the result goes back
 * as `{"text": ...}` (which the encryption service seals) or, for a number or true/false,
 * `{"plain": ...}` (which it hands to the worker as it is: a count or a yes/no the run can use,
 * the same kind of answer a condition on sealed text gives).
 *
 * The rules are the workflow engine's own (@xyne/workflow-sdk, expression/parse.ts), kept the same
 * here because this is where an author's expression meets readable text:
 *   - bounded: time, depth and the length of any list built, so no expression can hold the process;
 *   - no patterns: a regular expression can take exponential time inside one match, where no limit
 *     sees it; the pattern engine given to JSONata refuses;
 *   - no `$eval`: it would turn a value (text someone other than the author wrote) into an expression;
 *   - JSONata gets the data and nothing else: no functions, no bindings.
 */
import jsonata from 'jsonata';
import type { Expression } from 'jsonata';
import { WORKFLOW_EXPRESSION_VALUE_MARKS } from '@xyne/spec';

/** The workflow engine's EXPRESSION_LIMITS. */
const LIMITS = { timeout: 1000, stack: 200, sequence: 100_000 } as const;
const NO_PATTERNS = 'Patterns (/…/) are not supported in expressions.';

class NoPatterns {
  constructor() {
    throw new Error(NO_PATTERNS);
  }
}

const COMPILE_OPTIONS = { ...LIMITS, RegexEngine: NoPatterns as unknown as RegExpConstructor };

const CACHE_MAX = 200;
const cache = new Map<string, Expression>();

function walk(node: unknown, visit: (node: Record<string, unknown>) => void): void {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) return node.forEach((item) => walk(item, visit));
  visit(node as Record<string, unknown>);
  for (const value of Object.values(node)) walk(value, visit);
}

/** `source` compiled, after the checks the engine makes when a workflow is saved. Least recently used out first. */
function compile(source: string): Expression {
  const hit = cache.get(source);
  if (hit) {
    cache.delete(source);
    cache.set(source, hit);
    return hit;
  }
  const compiled = jsonata(source, COMPILE_OPTIONS);
  walk(compiled.ast(), (node) => {
    if (node.type === 'regex') throw new Error(NO_PATTERNS);
    if (node.type === 'variable' && node.value === 'eval') throw new Error('$eval is not available in expressions.');
  });
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(source, compiled);
  return compiled;
}

const { open, close } = WORKFLOW_EXPRESSION_VALUE_MARKS;
const MARKED = new RegExp(`${open}([^${open}${close}]+)${close}`, 'g');

/** `input` with every marked name replaced by its value (whole strings and inside longer text). */
function withValues(input: unknown, values: ReadonlyMap<string, string>): unknown {
  if (typeof input === 'string') return input.includes(open) ? input.replace(MARKED, (_match, name: string) => values.get(name) ?? '') : input;
  if (Array.isArray(input)) return input.map((item) => withValues(item, values));
  if (input && typeof input === 'object') return Object.fromEntries(Object.entries(input).map(([key, inner]) => [key, withValues(inner, values)]));
  return input;
}

/** A result with no function in it, as JSON can hold it. */
function plain(value: unknown): unknown {
  if (typeof value === 'function') throw new Error('The expression gives a function, not a value.');
  if (Array.isArray(value)) return value.map(plain);
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, inner]) => [key, plain(inner)]));
  }
  return value;
}

/** A result as the encryption service takes it: plain for a finite number or true/false, text for everything else. */
function answer(result: unknown): string {
  if (typeof result === 'boolean' || (typeof result === 'number' && Number.isFinite(result))) return JSON.stringify({ plain: result });
  if (result === undefined || result === null) return JSON.stringify({ text: '' });
  return JSON.stringify({ text: typeof result === 'string' ? result : JSON.stringify(result) });
}

export async function evaluateWorkflowExpression(expression: string, input: string, values: readonly { name: string; value: string }[]): Promise<string> {
  const byName = new Map<string, string>();
  for (const { name, value } of values) if (!byName.has(name)) byName.set(name, value);
  let result: unknown;
  try {
    result = plain(await compile(expression).evaluate(withValues(JSON.parse(input), byName)));
  } catch (cause) {
    // JSONata throws plain objects carrying `code` and `message`; a message may quote a value, so only the code leaves.
    const code = (cause as { code?: unknown } | null)?.code;
    const message = cause instanceof Error ? cause.message : typeof code === 'string' ? `the expression failed (${code})` : 'the expression could not be evaluated';
    throw new Error(`workflowExpression: ${message}`);
  }
  return answer(result);
}
