// The client manifest, computed from the contracts: per client, one rule per mutator and per route
// with a body, listing the body fields sent as plaintext: every field that is not
// unreadableString(). A client encrypts every field of the body the rule does not list. Nothing here is written by hand: a
// rule changes when its contract does.
//
// A RESPONSE rule is the same for a route's JSON answer: the paths of its strings that are not
// unreadableString(), which leave as plaintext. Every other string of the answer leaves encrypted.
import { GATEWAY_ANSWERS } from './contract/gateway-answers.js';
import { api, auth } from './contract/api/index.js';
import { mutatorContracts } from './contract/mutators.js';
import { requestContractOf, routeContracts } from './core/api-route.js';
import type { RouteAuth } from './core/api-route.js';
import type { RequestContract } from './core/define.js';
import { isUnreadableSchema } from './core/unreadable-string.js';

/** `default`: a signed-in user's client (routes with a `session` login, and every mutator). `apps`: a bot, and the replies of outside services. */
export type ClientManifestTag = 'default' | 'apps';

export type ClientManifestRule = {
  type: 'REQUEST' | 'MUTATOR' | 'RESPONSE';
  /** `"<METHOD> /path"` for REQUEST and RESPONSE, the mutator's name for MUTATOR. */
  value: string;
  /**
   * REQUEST, MUTATOR: the top-level body fields sent as plaintext, in the schema's order.
   * RESPONSE: the paths of the answer's plaintext strings, sorted: keys joined with `.`, `[]` per
   * array level, `*` for any key of a record (`id`, `items[].name`, `byId.*.kind`, `[].id`).
   */
  plaintextFields: string[];
};

/**
 * The logins whose client has a manifest, and which one. A route under any other login gets no
 * rule. A login is added here when its client starts fetching a manifest.
 */
const MANIFEST_OF_LOGIN: Partial<Record<RouteAuth, ClientManifestTag>> = {
  session: 'default',
  app: 'apps',
  'slack-app': 'apps',
};

/**
 * A route that gets no rule of one type, and why. Without a REQUEST rule the client encrypts
 * every string of the body; without a RESPONSE rule the answer is handled as without rules.
 */
export type ClientManifestGap = { tag: ClientManifestTag; rule: 'REQUEST' | 'RESPONSE'; route: string; why: string };

function plaintextFields(contract: RequestContract): string[] {
  return Object.keys(contract.schema.shape).filter((field) => !contract.unreadableFields.includes(field));
}

// Routes that differ only in a parameter's name are one route. A literal segment sorts before a
// parameter, so "/tickets/claw" comes before "/tickets/:ticketId".
function sortKey(rule: ClientManifestRule): string {
  return `${rule.type} ${rule.type !== 'MUTATOR' ? rule.value.replace(/:[^/]+/g, '￿') : rule.value}`;
}

type AnswerDef = {
  type?: string;
  innerType?: unknown;
  shape?: Record<string, unknown>;
  catchall?: unknown;
  element?: unknown;
  items?: unknown[];
  rest?: unknown;
  options?: unknown[];
  left?: unknown;
  right?: unknown;
  valueType?: unknown;
  in?: unknown;
  out?: unknown;
  values?: unknown[];
  getter?: () => unknown;
};

/** What a walk of an answer schema found: plaintext string paths, unreadable paths, and why the paths cannot say it all. */
type AnswerPaths = { plain: Set<string>; unreadable: Set<string>; problems: Set<string> };

const WRAPPERS = new Set(['optional', 'nullable', 'default', 'prefault', 'catch', 'readonly', 'nonoptional', 'promise']);
const NEVER_STRINGS = new Set(['number', 'int', 'bigint', 'boolean', 'null', 'undefined', 'void', 'never', 'nan', 'symbol', 'map', 'file']);
const KEY = /^[A-Za-z_]\w*$/;

function pathText(path: readonly string[]): string {
  return path.reduce((text, segment) => (segment === '[]' ? `${text}[]` : text === '' ? segment : `${text}.${segment}`), '');
}

function walkAnswer(schema: unknown, path: string[], out: AnswerPaths, inside: Set<unknown>): void {
  if (isUnreadableSchema(schema)) {
    out.unreadable.add(pathText(path));
    return;
  }
  const def = (schema as { def?: AnswerDef } | undefined)?.def;
  const type = def?.type ?? '';
  if (WRAPPERS.has(type)) return walkAnswer(def?.innerType, path, out, inside);
  if (NEVER_STRINGS.has(type)) return;
  switch (type) {
    case 'string':
    case 'enum':
    case 'template_literal':
    case 'date':
      out.plain.add(pathText(path));
      return;
    case 'literal':
      if ((def?.values ?? []).some((value) => typeof value === 'string')) out.plain.add(pathText(path));
      return;
    case 'lazy': {
      const inner = def?.getter?.();
      if (inside.has(inner)) {
        out.problems.add(`the answer is recursive at "${pathText(path)}"`);
        return;
      }
      return walkAnswer(inner, path, out, inside);
    }
    case 'object': {
      if (def?.catchall !== undefined && (def.catchall as { def?: AnswerDef }).def?.type !== 'never') {
        out.problems.add(`the object at "${pathText(path)}" takes keys its schema does not name`);
      }
      const within = new Set(inside).add(schema);
      for (const [key, field] of Object.entries(def?.shape ?? {})) {
        if (KEY.test(key)) walkAnswer(field, [...path, key], out, within);
        else out.problems.add(`the key "${key}" at "${pathText(path)}" cannot be written in a path`);
      }
      return;
    }
    case 'array':
    case 'set':
      return walkAnswer(type === 'array' ? def?.element : def?.valueType, [...path, '[]'], out, inside);
    case 'tuple':
      for (const item of [...(def?.items ?? []), ...(def?.rest ? [def.rest] : [])]) walkAnswer(item, [...path, '[]'], out, inside);
      return;
    case 'record':
      return walkAnswer(def?.valueType, [...path, '*'], out, inside);
    case 'union':
      for (const option of def?.options ?? []) walkAnswer(option, path, out, inside);
      return;
    case 'intersection':
      walkAnswer(def?.left, path, out, inside);
      walkAnswer(def?.right, path, out, inside);
      return;
    case 'pipe':
      walkAnswer(def?.in, path, out, inside);
      walkAnswer(def?.out, path, out, inside);
      return;
    default:
      // any, unknown, custom, a transform: whatever is there is sent as it is today, so the
      // whole of it is listed. A path covers everything under it.
      if (path.length === 0) out.problems.add('the answer has no schema to read paths from');
      else out.plain.add(pathText(path));
  }
}

/** Whether the answer `schema` describes can be a JSON object or array: a rule is about those. */
function answersJson(schema: unknown): boolean {
  const def = (schema as { def?: AnswerDef } | undefined)?.def;
  const type = def?.type ?? '';
  if (WRAPPERS.has(type)) return answersJson(def?.innerType);
  if (type === 'lazy') return true;
  if (type === 'union') return (def?.options ?? []).some(answersJson);
  if (type === 'pipe') return answersJson(def?.in) || answersJson(def?.out);
  return !NEVER_STRINGS.has(type) && !['string', 'enum', 'template_literal', 'date', 'literal'].includes(type);
}

/**
 * The plaintext paths of an answer, or why no list of paths says which of its strings are
 * plaintext (the rule would then send an unreadable field as plaintext, or encrypt a string
 * that is sent as plaintext today).
 */
function answerPlaintext(schema: unknown): { paths: string[] } | { why: string } {
  const found: AnswerPaths = { plain: new Set(), unreadable: new Set(), problems: new Set() };
  walkAnswer(schema, [], found, new Set());
  // A listed path covers what is under it, and the same path can be both in a union.
  for (const plain of found.plain) {
    for (const unreadable of found.unreadable) {
      if (unreadable === plain || unreadable.startsWith(`${plain}.`) || unreadable.startsWith(`${plain}[]`)) {
        found.problems.add(`"${plain}" is plaintext in one form of the answer and holds the unreadable "${unreadable}" in another`);
      }
    }
  }
  // `*` stands for every key: an unreadable field beside it would be covered too.
  for (const plain of found.plain) {
    if (!plain.includes('*')) continue;
    const pattern = new RegExp(`^${plain.replace(/[.[\]]/g, '\\$&').replace(/\*/g, '[^.[\\]]+')}(\\.|\\[|$)`);
    for (const unreadable of found.unreadable) {
      if (pattern.test(unreadable)) found.problems.add(`"${plain}" also covers the unreadable "${unreadable}"`);
    }
  }
  return found.problems.size > 0 ? { why: [...found.problems].sort().join('; ') } : { paths: [...found.plain].sort() };
}

function build(): { rules: Record<ClientManifestTag, ClientManifestRule[]>; gaps: ClientManifestGap[] } {
  const rules: Record<ClientManifestTag, ClientManifestRule[]> = { default: [], apps: [] };
  const gaps: ClientManifestGap[] = [];

  for (const [name, contract] of Object.entries(mutatorContracts)) {
    rules.default.push({ type: 'MUTATOR', value: name, plaintextFields: plaintextFields(contract) });
  }
  for (const contract of routeContracts(api)) {
    const request = requestContractOf(contract);
    const login = auth.of(contract);
    const tag = login && MANIFEST_OF_LOGIN[login];
    if (!tag) {
      if (request) throw new Error(`[client-manifest] ${contract.key} has an unreadable body field and the login "${login}": no client manifest covers it`);
      continue;
    }
    if (contract.body !== undefined) {
      // The top-level fields of the body: an object's (also when refined). Any other body has none to list.
      const shape = (contract.body as { shape?: unknown }).shape;
      if (shape && typeof shape === 'object') {
        const unreadable = request?.unreadableFields ?? [];
        rules[tag].push({ type: 'REQUEST', value: contract.key, plaintextFields: Object.keys(shape).filter((field) => !unreadable.includes(field)) });
      } else {
        gaps.push({ tag, rule: 'REQUEST', route: contract.key, why: 'the body is not an object with named fields' });
      }
    }
    if (!answersJson(contract.response)) continue;
    const answer = answerPlaintext(contract.response);
    if ('why' in answer) gaps.push({ tag, rule: 'RESPONSE', route: contract.key, why: answer.why });
    else rules[tag].push({ type: 'RESPONSE', value: contract.key, plaintextFields: answer.paths });
  }
  for (const answer of Object.values(GATEWAY_ANSWERS)) {
    rules.apps.push({ type: 'REQUEST', value: `POST ${answer.path}`, plaintextFields: plaintextFields(answer.contract) });
  }

  for (const [tag, list] of Object.entries(rules)) {
    list.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));
    const twice = list.find((rule, index) => index > 0 && sortKey(rule) === sortKey(list[index - 1]));
    if (twice) throw new Error(`[client-manifest] ${tag}: two contracts give the rule "${twice.type} ${twice.value}"`);
  }
  return { rules, gaps };
}

/** The rules of every client, sorted. Throws when two contracts give the same rule. */
export function clientManifestRules(): Record<ClientManifestTag, ClientManifestRule[]> {
  return build().rules;
}

/** The routes that get no REQUEST or no RESPONSE rule, and why. */
export function clientManifestGaps(): ClientManifestGap[] {
  return build().gaps;
}

/** One rule as its one line of text: what a manifest's hash is taken over, so the form is fixed. */
export function formatClientManifestRule({ type, value, plaintextFields }: ClientManifestRule): string {
  return `{"type": ${JSON.stringify(type)}, "value": ${JSON.stringify(value)}, "plaintextFields": [${plaintextFields.map((field) => JSON.stringify(field)).join(', ')}]}`;
}
