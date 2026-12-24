/**
 * A workflow `{% expression %}` over sealed values (compose template `workflowExpression`).
 *
 * The workflow worker cannot read a run's text, so it cannot evaluate an expression on it. It
 * sends the expression, the data it reads with each sealed value replaced by a marked name, and
 * the values; here the values are put back, the expression is evaluated, and the result goes back
 * as `{"text": ...}` (which the encryption service seals) or, for a number or true/false,
 * `{"plain": ...}` (which it hands to the worker as it is: a count or a yes/no the run can use,
 * the same kind of answer a condition on sealed text gives). Nothing (no result, or empty text)
 * is `{"plain": null}` or `{"plain": ""}`, so "exists" and "is empty" answer as they do on plain
 * data. A list or an object is `{"json": ...}`, its shape kept and each text in it sealed by the
 * encryption service, so a later step can go over it; only when every key in it is one the worker
 * already holds (a key of the data it sent, or a name written in the expression): a key built
 * from a value's text would hand that text back readable, so such a result is one sealed text.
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

/** Every key of `data` (an object's own, at any depth). */
function keysOf(data: unknown, into: Set<string>): Set<string> {
  if (Array.isArray(data)) data.forEach((item) => keysOf(item, into));
  else if (data !== null && typeof data === 'object') {
    for (const [key, inner] of Object.entries(data)) {
      into.add(key);
      keysOf(inner, into);
    }
  }
  return into;
}

/** Whether every key of `result` is in `known`. */
function keysKnown(result: unknown, known: ReadonlySet<string>): boolean {
  if (Array.isArray(result)) return result.every((item) => keysKnown(item, known));
  if (result !== null && typeof result === 'object') {
    return Object.entries(result).every(([key, inner]) => known.has(key) && keysKnown(inner, known));
  }
  return true;
}

/**
 * A result as the encryption service takes it: plain for a finite number, true/false or nothing;
 * its shape for a list or an object whose keys the worker holds; text for everything else.
 */
function answer(result: unknown, knownKeys: () => ReadonlySet<string>): string {
  if (typeof result === 'boolean' || (typeof result === 'number' && Number.isFinite(result))) return JSON.stringify({ plain: result });
  if (result === undefined || result === null) return JSON.stringify({ plain: null });
  if (result === '') return JSON.stringify({ plain: '' });
  if (typeof result === 'object' && !(result instanceof Date) && keysKnown(result, knownKeys())) return JSON.stringify({ json: result });
  return JSON.stringify({ text: typeof result === 'string' ? result : JSON.stringify(result) });
}

/** The names written in an expression: its literal texts and the field names of its paths. */
function namesIn(expression: Expression): Set<string> {
  const names = new Set<string>();
  walk(expression.ast(), (node) => {
    if ((node.type === 'string' || node.type === 'name') && typeof node.value === 'string') names.add(node.value);
  });
  return names;
}

export async function evaluateWorkflowExpression(expression: string, input: string, values: readonly { name: string; value: string }[]): Promise<string> {
  const byName = new Map<string, string>();
  for (const { name, value } of values) if (!byName.has(name)) byName.set(name, value);
  let result: unknown;
  let data: unknown;
  let compiled: Expression;
  try {
    data = JSON.parse(input);
    compiled = compile(expression);
    result = plain(await compiled.evaluate(withValues(data, byName)));
  } catch (cause) {
    // JSONata throws plain objects carrying `code` and `message`; a message may quote a value, so only the code leaves.
    const code = (cause as { code?: unknown } | null)?.code;
    const message = cause instanceof Error ? cause.message : typeof code === 'string' ? `the expression failed (${code})` : 'the expression could not be evaluated';
    throw new Error(`workflowExpression: ${message}`);
  }
  // The keys the worker holds: those of the data it sent (with the values' marks in place of their
  // text, so no value's text is among them) and the names in the expression.
  return answer(result, () => keysOf(data, namesIn(compiled)));
}
