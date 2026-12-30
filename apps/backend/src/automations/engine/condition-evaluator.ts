import type { Condition, LeafCondition } from '../types/automation-config';
import { assertKept, holdsUnreadable, isAgentStep, openAgentAnswer } from './agent-text';
import type { AutomationContext } from '../types/context';
import { ConditionOperator } from '../types/operators';
import { extractRefPath, isPureRef } from '../util/variable-ref';
import { logger } from '@/utils/logger';
import { db } from '@/database/client';
import { matchTextSafe } from '@/services/encryption/unreadableBuilder';
import { UnreadableString } from '@xyne/spec';

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

function resolveVariable(variable: string, context: AutomationContext): unknown {
  const path = extractRefPath(variable);
  if (!path) return undefined;

  const segments = path.split('.');
  if (segments.length === 0) return undefined;
  if (segments.some(s => FORBIDDEN_KEYS.has(s))) return undefined;
  assertKept(context, segments);

  const head = segments[0];
  if (head === undefined) return undefined;
  let current: unknown;
  let rest: string[];
  if (head === 'trigger' || head === 'automation') {
    current = (context as unknown as Record<string, unknown>)[head];
    rest = segments.slice(1);
  } else {
    current = context.steps[head];
    rest = segments.slice(1);
  }

  for (const segment of rest) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined;
    }
    if (!Object.prototype.hasOwnProperty.call(current, segment)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function looseEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  const aNil = a === null || a === undefined;
  const bNil = b === null || b === undefined;
  if (aNil && bNil) return true;
  if ((!aNil && typeof a === 'object') || (!bNil && typeof b === 'object')) return false;
  if (typeof a === 'number' && typeof b === 'string') return a === Number(b);
  if (typeof a === 'string' && typeof b === 'number') return Number(a) === b;
  if (typeof a === 'boolean' || typeof b === 'boolean') {
    return Number(a) === Number(b) || String(a) === String(b);
  }
  // The editor stores the operand as a string, so a real null/true from the
  // trigger payload arrives here as "null"/"true".
  return String(a) === String(b);
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value instanceof Date) return toFiniteNumber(+value);
  if (typeof value !== 'string') return null;

  const trimmed = value.trim();
  if (trimmed.length === 0) return null;

  // Numeric strings must win here, so "5" stays 5 instead of parsing as a date.
  const parsed = Number.isFinite(Number(trimmed)) ? Number(trimmed) : Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function applyNumericOperator(
  operator: ConditionOperator.GT | ConditionOperator.GTE | ConditionOperator.LT | ConditionOperator.LTE,
  resolved: unknown,
  refValue: unknown,
): boolean {
  const left = toFiniteNumber(resolved);
  const right = toFiniteNumber(refValue);
  if (left === null || right === null) return false;

  switch (operator) {
    case ConditionOperator.GT:
      return left > right;
    case ConditionOperator.GTE:
      return left >= right;
    case ConditionOperator.LT:
      return left < right;
    case ConditionOperator.LTE:
      return left <= right;
    default:
      return assertNever(operator);
  }
}

function applyOperator(
  operator: ConditionOperator,
  resolved: unknown,
  refValue: unknown,
): boolean {
  switch (operator) {
    case ConditionOperator.EXISTS:
      return resolved !== undefined && resolved !== null;

    case ConditionOperator.EQ:
      return looseEquals(resolved, refValue);
    case ConditionOperator.NEQ:
      return !looseEquals(resolved, refValue);

    case ConditionOperator.CONTAINS:
      if (typeof resolved === 'string' && typeof refValue === 'string') {
        return resolved.includes(refValue);
      }
      if (Array.isArray(resolved)) return resolved.includes(refValue);
      return false;

    // Case-sensitive, like CONTAINS — lets `ALARM |` match an alert header
    // without also matching `Cloudwatch Alarm |` further in the body.
    case ConditionOperator.STARTS_WITH:
      if (typeof resolved === 'string' && typeof refValue === 'string') {
        return resolved.startsWith(refValue);
      }
      return false;

    case ConditionOperator.GT:
    case ConditionOperator.GTE:
    case ConditionOperator.LT:
    case ConditionOperator.LTE:
      return applyNumericOperator(operator, resolved, refValue);

    case ConditionOperator.HAS_TAG: {
      if (!Array.isArray(resolved)) {
        logger.info(`[CONDITION] has_tag — resolved is not an array (got ${typeof resolved}), result=false`);
        return false;
      }
      const raw = String(refValue);
      // value format: "category:match:tag1,tag2"  e.g. "priority:any:critical,high"
      const firstColon = raw.indexOf(':');
      const secondColon = raw.indexOf(':', firstColon + 1);
      if (firstColon === -1 || secondColon === -1) {
        logger.info(`[CONDITION] has_tag — malformed value="${raw}", result=false`);
        return false;
      }
      const category = raw.slice(0, firstColon);
      const match = raw.slice(firstColon + 1, secondColon);
      const tags = raw.slice(secondColon + 1).split(',').filter(Boolean);
      if (match !== 'any' && match !== 'all') {
        logger.info(`[CONDITION] has_tag — invalid match="${match}", result=false`);
        return false;
      }
      if (tags.length === 0) {
        logger.info(`[CONDITION] has_tag — empty tag list, result=false`);
        return false;
      }
      const tagEntries = resolved as Array<{ category: string; tag: string }>;
      const presentTags = tagEntries.filter(t => t.category === category).map(t => t.tag);
      const result = match === 'all'
        ? tags.every(t => presentTags.includes(t))
        : tags.some(t => presentTags.includes(t));
      logger.debug(
        `[CONDITION] has_tag category=${category} match=${match} want=[${tags.join(',')}] present=[${presentTags.join(',')}] result=${result}`,
      );
      return result;
    }

    default:
      return assertNever(operator);
  }
}

function assertNever(value: never): never {
  throw new Error(`Unhandled ConditionOperator: ${String(value)}`);
}

// The right-hand operand may either be a literal constant or, for
// variable-to-variable comparisons, a pure `{{context.<path>}}` reference that
// resolves against the automation context just like the left-hand `variable`.
// Anything that isn't a pure reference (numbers, booleans, plain strings) is
// treated as a literal — keeping existing variable-to-constant conditions intact.
function resolveOperand(value: unknown, context: AutomationContext): unknown {
  if (typeof value === 'string' && isPureRef(value)) {
    return resolveVariable(value, context);
  }
  return value;
}

function evaluateLeaf(leaf: LeafCondition, context: AutomationContext, answered?: UnreadableTextAnswers): boolean {
  const answer = answered?.get(leaf);
  if (answer !== undefined) return answer;
  return applyOperator(leaf.operator, resolveVariable(leaf.variable, context), resolveOperand(leaf.value, context));
}

/**
 * The trigger's sealed text fields: UnreadableStrings, never in the payload (null there). Per
 * variable path, the row it is read from (its id at `idPath` in the trigger) and the column.
 */
type UnreadableTextField =
  | { model: 'email'; idPath: readonly string[]; column: 'subject' | 'body' }
  | { model: 'ticket'; idPath: readonly string[]; column: 'title' };

const UNREADABLE_TEXT_FIELDS: Record<string, UnreadableTextField> = {
  'trigger.email.subject': { model: 'email', idPath: ['email', 'id'], column: 'subject' },
  'trigger.email.body': { model: 'email', idPath: ['email', 'id'], column: 'body' },
  'trigger.ticket.title': { model: 'ticket', idPath: ['ticket', 'id'], column: 'title' },
  'trigger.parentTicket.title': { model: 'ticket', idPath: ['parentTicket', 'id'], column: 'title' },
};

/** Per condition leaf on sealed text, its answer (asked of the encryption service). */
export type UnreadableTextAnswers = WeakMap<LeafCondition, boolean>;

/** The text operators the encryption service can answer on an UnreadableString, as its match mode. */
type TextMatch = { mode: 'contains' | 'equals' | 'startsWith'; negate?: boolean };
const TEXT_MATCH_MODES: Partial<Record<ConditionOperator, TextMatch>> = {
  [ConditionOperator.CONTAINS]: { mode: 'contains' },
  [ConditionOperator.EQ]: { mode: 'equals' },
  [ConditionOperator.NEQ]: { mode: 'equals', negate: true },
  [ConditionOperator.STARTS_WITH]: { mode: 'startsWith' },
};

/** A condition compares with readable values only: an agent's text on its right side is refused. */
function refuseAgentOperand(leaf: LeafCondition, context: AutomationContext): void {
  const path = typeof leaf.value === 'string' && isPureRef(leaf.value) ? extractRefPath(leaf.value) : null;
  if (path && isAgentStep(context, path.split('.')[0] ?? '') && holdsUnreadable(openAgentAnswer(resolveVariable(leaf.value as string, context)))) {
    throw new Error(`A condition can't compare with {{${path}}}: an agent's text answer is encrypted. Compare with a fixed value.`);
  }
}

/** The id at `path` in the trigger payload, if it is a string. */
function triggerId(context: AutomationContext, path: readonly string[]): string | null {
  let value: unknown = context.trigger;
  for (const key of path) value = value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
  return typeof value === 'string' ? value : null;
}

/** The sealed value a field names, read by its row's id; null when there is no such row. */
async function readUnreadableText(field: UnreadableTextField, id: string): Promise<UnreadableString | null> {
  if (field.model === 'email') {
    const email = await db.email.findUnique({ where: { id }, select: { subject: true, body: true } });
    return email ? email[field.column] : null;
  }
  const ticket = await db.ticket.findUnique({ where: { id }, select: { title: true } });
  return ticket?.title ?? null;
}

/**
 * The answers to the conditions on the trigger's sealed text (the email's subject / body, the
 * ticket's title): contains, equals, not equals, starts with. They are UnreadableStrings, so the
 * encryption service checks them (matchTextSafe, case-sensitive like the operators). Any other
 * operator on them stays false, as for a missing value.
 */
export async function answerUnreadableTextConditions(
  conditions: readonly Condition[],
  context: AutomationContext,
): Promise<UnreadableTextAnswers> {
  const answers: UnreadableTextAnswers = new WeakMap();
  const agentLeaves: { leaf: LeafCondition; texts: UnreadableString[]; plainHit: boolean; needle: string; match: TextMatch }[] = [];
  const leaves: { leaf: LeafCondition; path: string; needle: string; match: { mode: 'contains' | 'equals' | 'startsWith'; negate?: boolean } }[] = [];
  const walk = (condition: Condition): void => {
    if ('all' in condition) condition.all.forEach(walk);
    else if ('any' in condition) condition.any.forEach(walk);
    else {
      const path = extractRefPath(condition.variable);
      const needle = resolveOperand(condition.value, context);
      const match = TEXT_MATCH_MODES[condition.operator];
      if (path && isAgentStep(context, path.split('.')[0] ?? '')) {
        const value = openAgentAnswer(resolveVariable(condition.variable, context));
        if (condition.operator === ConditionOperator.EXISTS || !holdsUnreadable(value)) {
          refuseAgentOperand(condition, context);
          return;
        }
        const list = Array.isArray(value) && condition.operator === ConditionOperator.CONTAINS;
        // A list holds a text, never the number or true/false that is asked for.
        const texts = (list ? (typeof needle === 'string' ? value : []) : [value]).filter((text): text is UnreadableString => text instanceof UnreadableString);
        if (!match || (!list && texts.length === 0)) {
          throw new Error(`The condition "${condition.operator}" on {{${path}}} can't be checked: an agent's text answer is encrypted. Use contains, equals, not equals or starts with, or have the agent answer a number or true/false.`);
        }
        refuseAgentOperand(condition, context);
        const plainHit = list && value.some(item => item === needle);
        // A value that is missing or an object is in no text.
        const asked = ['string', 'number', 'boolean'].includes(typeof needle);
        agentLeaves.push({ leaf: condition, texts: asked ? texts : [], plainHit, needle: String(needle), match: list ? { mode: 'equals' } : match });
        return;
      }
      refuseAgentOperand(condition, context);
      if (path && UNREADABLE_TEXT_FIELDS[path] && match && (typeof needle === 'string' || typeof needle === 'number')) {
        leaves.push({ leaf: condition, path, needle: String(needle), match });
      }
    }
  };
  conditions.forEach(walk);
  await Promise.all(
    agentLeaves.map(async ({ leaf, texts, plainHit, needle, match }) => {
      const found = await Promise.all(
        texts.map(text => matchTextSafe(text, [needle], { workspaceId: context.automation.workspaceId, caseSensitive: true, mode: match.mode })),
      );
      const matched = plainHit || found.some(hits => hits.length > 0);
      answers.set(leaf, match.negate ? !matched : matched);
    }),
  );
  if (leaves.length === 0) return answers;

  // One read per field path.
  const texts = new Map<string, Promise<UnreadableString | null>>();
  const textOf = (path: string): Promise<UnreadableString | null> => {
    let text = texts.get(path);
    if (!text) {
      const field = UNREADABLE_TEXT_FIELDS[path];
      const id = triggerId(context, field.idPath);
      text = id ? readUnreadableText(field, id) : Promise.resolve(null);
      texts.set(path, text);
    }
    return text;
  };
  await Promise.all(
    leaves.map(async ({ leaf, path, needle, match }) => {
      const text = await textOf(path);
      const matched = text
        ? (await matchTextSafe(text, [needle], { workspaceId: context.automation.workspaceId, caseSensitive: true, mode: match.mode })).length > 0
        : false;
      answers.set(leaf, match.negate ? !matched : matched);
    }),
  );
  return answers;
}

export class ConditionEvaluator {
  /** `answered`: the conditions on UnreadableString text, answered first (answerUnreadableTextConditions). */
  evaluate(condition: Condition, context: AutomationContext, answered?: UnreadableTextAnswers): boolean {
    if ('variable' in condition && 'operator' in condition) {
      return evaluateLeaf(condition, context, answered);
    }
    if ('all' in condition) {
      for (const child of condition.all) {
        if (!this.evaluate(child, context, answered)) return false;
      }
      return true;
    }
    if ('any' in condition) {
      for (const child of condition.any) {
        if (this.evaluate(child, context, answered)) return true;
      }
      return false;
    }
    throw new Error(`Unrecognised condition shape: ${JSON.stringify(condition)}`);
  }
}

export const conditionEvaluator = new ConditionEvaluator();
