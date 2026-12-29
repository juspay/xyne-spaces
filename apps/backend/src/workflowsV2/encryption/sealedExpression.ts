/**
 * Which sealed values a `{% expression %}` may read.
 *
 * The engine evaluates an expression on the run's data, and a run's text is sealed
 * (storedRunJson.ts): a function on it (`$uppercase`, `$length`, `=`) would compute on ciphertext
 * and answer wrongly without failing. So an expression that may read a sealed value is evaluated
 * where the text can be read (the encryption service's transformer, compose template
 * `workflowExpression`; sealedEvaluation.ts), and every other one by the engine, as before.
 *
 * "May read" is decided from the expression's parsed form, on the safe side: every path the
 * expression names is taken as read whole, with everything under it. One expression is let
 * through: a plain path to a value (`trigger.ticket.title`), which only carries the value along,
 * as a `{{ref}}` does.
 */
import { EXPRESSION_ROOTS, expressionAst } from '@xyne/workflow-sdk';

type Node = Record<string, unknown>;
const ROOTS: ReadonlySet<string> = new Set(EXPRESSION_ROOTS);

const isNode = (value: unknown): value is Node =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function walk(value: unknown, visit: (node: Node) => void): void {
  if (Array.isArray(value)) return value.forEach((item) => walk(item, visit));
  if (!isNode(value)) return;
  visit(value);
  for (const inner of Object.values(value)) walk(inner, visit);
}

/** The leading names of a path's steps: `trigger.items[0].name` is trigger, items, name. */
function leadingNames(steps: unknown[]): {
  names: string[];
  whole: boolean;
  start: Node | undefined;
} {
  const names: string[] = [];
  for (const step of steps) {
    if (!isNode(step) || step.type !== 'name' || typeof step.value !== 'string')
      return { names, whole: false, start: isNode(steps[0]) ? steps[0] : undefined };
    names.push(step.value);
  }
  return { names, whole: true, start: isNode(steps[0]) ? steps[0] : undefined };
}

/** Whether a step filters, indexes or sorts: more than naming a field. */
const hasStages = (step: unknown): boolean =>
  isNode(step) &&
  (Array.isArray(step.stages) || Array.isArray(step.predicate) || step.group !== undefined);

export type ExpressionReads =
  /** A plain path to one value: carried along, never computed on. */
  | { kind: 'path' }
  /** `prefixes`: every root path read whole. `names`: field names read below some value it cannot follow. `all`: the whole input. */
  | { kind: 'reads'; prefixes: string[][]; names: Set<string>; all: boolean };

/** What `source` reads, or null when it does not compile (the engine reports that). */
export function expressionReads(source: string): ExpressionReads | null {
  const ast = expressionAst(source) as Node | null;
  if (!ast) return null;
  if (ast.type === 'path' && Array.isArray(ast.steps) && !ast.steps.some(hasStages)) {
    const { names, whole } = leadingNames(ast.steps);
    if (whole && names.length > 1 && ROOTS.has(names[0])) return { kind: 'path' };
  }
  const prefixes: string[][] = [];
  const names = new Set<string>();
  let all = false;
  walk(ast, (node) => {
    // The whole input, by name: `$$`, or `$` outside a path.
    if (node.type === 'variable' && (node.value === '$' || node.value === '')) all = true;
    if (node.type === 'wildcard' || node.type === 'descendant' || node.type === 'parent') {
      // Counted where the path that holds it is read below.
      return;
    }
    if (node.type !== 'path' || !Array.isArray(node.steps) || node.steps.length === 0) return;
    const { names: leading, start } = leadingNames(node.steps);
    if (leading.length > 0 && ROOTS.has(leading[0])) {
      prefixes.push(leading);
    } else if (leading.length > 0) {
      // A field of whatever value is in focus (inside a filter, a map): any field of that name.
      names.add(leading[0]);
    } else if (start && start.type !== 'variable') {
      // Starts with `*`, `**` or `%`: it can reach anything.
      all = true;
    }
    // A path from a variable (`$t.id`) reads what the variable was given, which is counted where it is bound.
  });
  return { kind: 'reads', prefixes, names, all };
}

/** The key paths of the sealed values in `input`, array positions left out. */
export function sealedPaths(input: unknown, isSealed: (value: string) => boolean): string[][] {
  const found: string[][] = [];
  const visit = (value: unknown, path: string[]): void => {
    if (typeof value === 'string') {
      if (isSealed(value)) found.push(path);
    } else if (Array.isArray(value)) {
      for (const item of value) visit(item, path);
    } else if (value && typeof value === 'object') {
      for (const [key, inner] of Object.entries(value)) visit(inner, [...path, key]);
    }
  };
  visit(input, []);
  return found;
}

/** The first sealed value's path that `reads` may read, as `a.b.c`; null when it reads none. */
export function sealedValueRead(
  reads: ExpressionReads,
  sealed: readonly string[][]
): string | null {
  if (reads.kind === 'path' || sealed.length === 0) return null;
  for (const path of sealed) {
    const read =
      reads.all ||
      reads.prefixes.some(
        (prefix) => prefix.length <= path.length && prefix.every((name, i) => name === path[i])
      ) ||
      path.some((key) => reads.names.has(key));
    if (read) return path.join('.');
  }
  return null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** `value` cut down to what lies under `prefixes`; whole from where a prefix ends or stops naming object keys. */
function under(value: unknown, prefixes: readonly string[][]): unknown {
  if (!isRecord(value) || prefixes.some((prefix) => prefix.length === 0)) return value;
  const out: Record<string, unknown> = {};
  for (const key of new Set(prefixes.map((prefix) => prefix[0]))) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    out[key] = under(
      value[key],
      prefixes.filter((prefix) => prefix[0] === key).map((prefix) => prefix.slice(1))
    );
  }
  return out;
}

/**
 * The part of `input` the expression reads: what lies under the root paths it names, or all of
 * it when it may reach anything. Evaluating on this part gives what evaluating on all of it does.
 */
export function inputRead(
  reads: ExpressionReads,
  input: Readonly<Record<string, unknown>>
): unknown {
  if (reads.kind !== 'reads' || reads.all || reads.names.size > 0) return input;
  return under(input, reads.prefixes);
}
