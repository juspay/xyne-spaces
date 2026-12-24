/**
 * Conditions and expressions on text the worker cannot read.
 *
 * A run's saved data holds its text encrypted (storedRunJson.ts), and a step's output may be
 * sealed from the start. The engine would compare the ciphertext and answer wrongly, so it asks
 * here (@xyne/workflow-sdk EvaluationAdapter, the executor's). A comparison with no sealed value
 * in it is left to the engine's own (DefaultEvaluationAdapter). One on sealed text is answered by the encryption service, which matches the
 * text without returning it (matchTextSafe, the email filters' check): equals, contains, starts
 * and ends with, case-sensitive as the engine's are, and greater or less than a number when the
 * text is one. Any other comparison on sealed text fails the step with what it cannot do, rather
 * than answering from ciphertext: text is never ordered against text (that would give its
 * content away one comparison at a time), and two sealed values are never compared.
 */
import {
  UnreadableString,
  WORKFLOW_EXPRESSION_VALUE_MARKS,
  workflowExpressionTemplate,
  type TextMatchMode,
} from '@xyne/spec';
import {
  ConditionOperator,
  DefaultEvaluationAdapter,
  type ResolvedCondition,
  type ResourceAttributes,
} from '@xyne/workflow-sdk';
import { composeSafe, matchTextSafe } from '@/services/encryption/unreadableBuilder';
import { attrsOf, mapStrings } from '../utils';
import {
  holdsEmbeddedSealed,
  holdsSealed,
  joinSealed,
  markSealed,
  swapSealedIn,
} from './embeddedSealed';
import { expressionReads, inputRead, sealedPaths, sealedValueRead } from './sealedExpression';
import { isStorageCiphertext, storedOf } from './workflowTransit';

/** The compose template's own bounds (composeTemplates.ts workflowExpression). */
const EXPRESSION_MAX_VALUES = 5_000;
const EXPRESSION_MAX_INPUT = 2_000_000;

export class SealedEvaluationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SealedEvaluationError';
  }
}

const MODES: Partial<Record<ConditionOperator, TextMatchMode>> = {
  [ConditionOperator.EQ]: 'equals',
  [ConditionOperator.NEQ]: 'equals',
  [ConditionOperator.CONTAINS]: 'contains',
  [ConditionOperator.NOT_CONTAINS]: 'contains',
  [ConditionOperator.STARTS_WITH]: 'startsWith',
  [ConditionOperator.ENDS_WITH]: 'endsWith',
  [ConditionOperator.GT]: 'gt',
  [ConditionOperator.GTE]: 'gte',
  [ConditionOperator.LT]: 'lt',
  [ConditionOperator.LTE]: 'lte',
};
const NEGATED: ReadonlySet<ConditionOperator> = new Set([
  ConditionOperator.NEQ,
  ConditionOperator.NOT_CONTAINS,
]);
const PRESENCE: ReadonlySet<ConditionOperator> = new Set([
  ConditionOperator.EXISTS,
  ConditionOperator.NOT_EXISTS,
  ConditionOperator.IS_EMPTY,
]);
const NUMBER_MODES: ReadonlySet<TextMatchMode> = new Set(['gt', 'gte', 'lt', 'lte']);

/** Whether a comparand reads as a number: one, or text that is one. */
function isNumber(value: string | number | boolean): boolean {
  if (typeof value === 'number') return Number.isFinite(value);
  return typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value));
}

/** The workflow's attributes, as the engine hands them to the adapter: which workspace the run is in. */
type WorkflowAttributes = ResourceAttributes<'workflow'>;

function workspaceOf(attributes: WorkflowAttributes): string {
  const workspaceId = attrsOf(attributes)?.workspaceId;
  if (!workspaceId)
    throw new SealedEvaluationError("a condition on sealed text needs the workflow's workspace");
  return workspaceId;
}

class SealedEvaluation extends DefaultEvaluationAdapter {
  override async evaluateCondition(
    condition: ResolvedCondition,
    attributes: WorkflowAttributes
  ): Promise<boolean> {
    const { operator, variable: held, value } = condition;
    // Equality with sealed text on the right, or on a list or an object holding some: asked of the
    // encryption service value by value, which answers only whether they are the same.
    if (
      (operator === ConditionOperator.EQ || operator === ConditionOperator.NEQ) &&
      (holdsSealed(value) || (holdsSealed(held) && typeof held !== 'string'))
    ) {
      const same = await this.sameValues(held, value, attributes);
      return operator === ConditionOperator.EQ ? same : !same;
    }
    if (!holdsSealed(held)) {
      // A presence check never reads the comparison value; any other operator would compare plain
      // text with ciphertext.
      if (!holdsSealed(value) || PRESENCE.has(operator))
        return super.evaluateCondition(condition, attributes);
      throw new SealedEvaluationError(
        `a condition compares sealed text only as its variable: put the sealed field on the left of "${operator}"`
      );
    }
    // Text with sealed values in it (embeddedSealed.ts) is compared as the one text it reads as.
    const variable = holdsEmbeddedSealed(held)
      ? await joinSealed(held, workspaceOf(attributes))
      : held;
    // Sealed text is never empty or absent: only non-empty text is sealed.
    if (operator === ConditionOperator.EXISTS) return true;
    if (operator === ConditionOperator.NOT_EXISTS) return false;
    // A value with sealed text in it is not empty, whatever its shape: nothing is read.
    if (operator === ConditionOperator.IS_EMPTY) return false;
    if (!isStorageCiphertext(variable)) {
      throw new SealedEvaluationError(
        `a condition cannot use "${operator}" on a value that holds sealed text; compare one sealed text field`
      );
    }
    const mode = MODES[operator];
    if (!mode)
      throw new SealedEvaluationError(`a condition cannot use "${operator}" on sealed text`);
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      throw new SealedEvaluationError(
        `a condition on sealed text compares it with plain text, not with ${value === null || value === undefined ? 'nothing' : 'a list or an object'}`
      );
    }
    if (holdsSealed(value))
      throw new SealedEvaluationError(
        'a condition cannot compare sealed text with other sealed text'
      );
    if (NUMBER_MODES.has(mode) && !isNumber(value)) {
      throw new SealedEvaluationError(
        `a condition can use "${operator}" on sealed text only against a number`
      );
    }
    const matched = await matchTextSafe(UnreadableString.make(variable), [String(value)], {
      workspaceId: workspaceOf(attributes),
      caseSensitive: true,
      mode,
    });
    return NEGATED.has(operator) ? matched.length === 0 : matched.length > 0;
  }

  /**
   * Whether `a` and `b` hold the same: the same shape, plain values equal as a condition compares
   * them, and each pair with sealed text in it the same text, as the encryption service answers in
   * one expression (`$string(a0) = $string(b0) and …`): a yes or no, never the text. Two lists or
   * objects compare by content, keys in any order.
   */
  private async sameValues(
    a: unknown,
    b: unknown,
    attributes: WorkflowAttributes
  ): Promise<boolean> {
    const pairs: [unknown, unknown][] = [];
    const plainPairs: [unknown, unknown][] = [];
    const isRecord = (v: unknown): v is Record<string, unknown> =>
      v !== null && typeof v === 'object' && !Array.isArray(v);
    const walk = (x: unknown, y: unknown): boolean => {
      if (Array.isArray(x) || Array.isArray(y)) {
        return (
          Array.isArray(x) &&
          Array.isArray(y) &&
          x.length === y.length &&
          x.every((item, i) => walk(item, y[i]))
        );
      }
      if (isRecord(x) || isRecord(y)) {
        if (!isRecord(x) || !isRecord(y)) return false;
        const keys = Object.keys(x).sort();
        const other = Object.keys(y).sort();
        return (
          keys.length === other.length &&
          keys.every((key, i) => key === other[i] && walk(x[key], y[key]))
        );
      }
      (holdsSealed(x) || holdsSealed(y) ? pairs : plainPairs).push([x, y]);
      return true;
    };
    if (!walk(a, b)) return false;
    for (const [x, y] of plainPairs) {
      const condition = { operator: ConditionOperator.EQ, variable: x, value: y };
      if (!(await super.evaluateCondition(condition, attributes))) return false;
    }
    if (pairs.length === 0) return true;
    const vars: Record<string, unknown> = {};
    pairs.forEach(([x, y], i) => {
      vars[`a${i}`] = x;
      vars[`b${i}`] = y;
    });
    const expression = pairs
      .map((_, i) => `$string(vars.a${i}) = $string(vars.b${i})`)
      .join(' and ');
    return (await this.evaluateExpression(expression, { vars }, attributes)) === true;
  }

  /**
   * An expression that reads no sealed value is the engine's to evaluate. One that only carries
   * a value along (a plain path) is too, and sealed text it gives is marked, so it can sit inside
   * the author's text. One that may compute on sealed text is evaluated by the encryption service
   * (sealedExpression.ts, compose template `workflowExpression`). A number, true/false or nothing
   * (null, empty text) comes back as it is, so the run can count, compare and branch on it, and
   * "exists" / "is empty" answer as on plain data. A list or an object comes back in its shape, each
   * text in it sealed, so a later step can go over it (when its keys are ones the worker holds;
   * otherwise it is one sealed text). Text is one sealed text: no text computed from sealed text is
   * readable here.
   */
  override async evaluateExpression(
    source: string,
    input: Readonly<Record<string, unknown>>,
    attributes: WorkflowAttributes
  ): Promise<unknown> {
    const reads = expressionReads(source);
    if (!reads) return super.evaluateExpression(source, input, attributes);
    if (reads.kind === 'path') {
      const value = await super.evaluateExpression(source, input, attributes);
      return isStorageCiphertext(value) ? markSealed(value) : value;
    }
    const isSealed = (value: string): boolean =>
      isStorageCiphertext(value) || holdsEmbeddedSealed(value);
    if (sealedValueRead(reads, sealedPaths(input, isSealed)) === null)
      return super.evaluateExpression(source, input, attributes);

    // What the expression reads, with each sealed value replaced by a marked name; the values go beside it.
    const names = new Map<string, string>();
    const nameOf = (ciphertext: string): string => {
      let name = names.get(ciphertext);
      if (!name) names.set(ciphertext, (name = `v${names.size}`));
      return `${WORKFLOW_EXPRESSION_VALUE_MARKS.open}${name}${WORKFLOW_EXPRESSION_VALUE_MARKS.close}`;
    };
    const named = mapStrings(inputRead(reads, input), (text) => swapSealedIn(text, nameOf) ?? text);
    const data = JSON.stringify(named) ?? 'null';
    if (names.size > EXPRESSION_MAX_VALUES || data.length > EXPRESSION_MAX_INPUT) {
      throw new SealedEvaluationError(
        `an expression on encrypted text reads too much of the run (${names.size} encrypted values). Name the fields it needs, as in trigger.ticket.title, rather than a whole step or list.`
      );
    }
    let result: Awaited<ReturnType<typeof composeSafe>>;
    try {
      result = await composeSafe(
        {
          template: workflowExpressionTemplate,
          inputs: {
            expression: source,
            input: data,
            values: [...names].map(([ciphertext, name]) => ({
              name,
              value: UnreadableString.make(ciphertext),
            })),
          },
        },
        { workspaceId: workspaceOf(attributes) }
      );
    } catch (cause) {
      // The transformer gives no reason (an error may quote a value), only that the expression did not evaluate.
      const refused = cause instanceof Error && (cause as { status?: unknown }).status === 400;
      throw new SealedEvaluationError(
        refused
          ? 'the expression failed on the encrypted values it reads (a function may have been given a value it cannot use, or the expression is not allowed)'
          : `the expression could not be evaluated on encrypted text: ${cause instanceof Error ? cause.message : 'the encryption service did not answer'}`
      );
    }
    if (!result.unchanged && result.plain !== undefined) return result.plain;
    if (!result.unchanged && result.json !== undefined) return result.json;
    const stored = result.unchanged ? null : storedOf(result.value);
    if (stored === null)
      throw new SealedEvaluationError(
        'the encryption service gave no result for an expression on encrypted text'
      );
    return markSealed(stored);
  }
}

export const sealedEvaluation = new SealedEvaluation();
