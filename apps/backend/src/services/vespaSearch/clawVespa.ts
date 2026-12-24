import { isCiphertextValue } from '@xyne/shared';
import { UnreadableString, api } from '@xyne/spec';
import type { z } from 'zod';
import { parseDateToTimestamp, parseTimeKeyword } from '@/vespa/src/utils/dateParser';
import { VespaQueryParams } from '@/vespa/src/utils/YqlBuilder';

/**
 * Claw's Vespa tools (spaces-vespa-search, spaces-corpus-scan, spaces-evidence-pack, the profile
 * lookup, the kb-* tools' reads): the YQL builders and the answer guard, pure. The ACL and
 * workspace clauses come from the authenticated principal, never from the request; every agent
 * value is a bound parameter. The tools' own registry in packages/xyne-claw-shared
 * (vespa-search-areas.ts) must stay in step.
 */

export class ClawVespaError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ClawVespaError';
  }
}

const bad = (message: string): never => {
  throw new ClawVespaError(400, message);
};

export interface Principal {
  userId: string;
  workspaceId: string;
  /** Finds public content only (claw/publicOnly.ts). The caller must still check each hit in Postgres. */
  publicOnly?: boolean;
}

// ── Search areas ──────────────────────────────────────────────────────────────

type DataType = 'string' | 'number' | 'date' | 'boolean';
type FilterTier = 'exact' | 'range';
type Operator = 'eq' | 'in' | 'nin' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'containsAny';

interface FieldDef {
  name: string;
  dataType: DataType;
  vespaField?: string;
  tier: FilterTier;
  operators: Operator[];
  /** A "mine" flag: eq=true restricts to rows whose column holds the caller's id. */
  injectsUserIdInto?: string;
}

const ALLOWED_OPS: Record<DataType, Record<FilterTier, ReadonlySet<Operator>>> = {
  string: { exact: new Set<Operator>(['eq', 'in', 'nin', 'contains', 'containsAny']), range: new Set<Operator>() },
  number: {
    exact: new Set<Operator>(['eq', 'in', 'nin']),
    range: new Set<Operator>(['eq', 'in', 'nin', 'gt', 'gte', 'lt', 'lte']),
  },
  date: { exact: new Set<Operator>(), range: new Set<Operator>(['gt', 'gte', 'lt', 'lte']) },
  boolean: { exact: new Set<Operator>(['eq']), range: new Set<Operator>() },
};

const COMPARISON_SYMBOL: Record<'gt' | 'gte' | 'lt' | 'lte', string> = { gt: '>', gte: '>=', lt: '<', lte: '<=' };

const strField = (name: string, operators: Operator[], vespaField?: string): FieldDef => ({
  name,
  dataType: 'string',
  ...(vespaField ? { vespaField } : {}),
  tier: 'exact',
  operators,
});
const boolField = (name: string, vespaField: string): FieldDef => ({
  name,
  dataType: 'boolean',
  vespaField,
  tier: 'exact',
  operators: ['eq'],
});
const mineField = (name: string, vespaField: string): FieldDef => ({
  name,
  dataType: 'boolean',
  tier: 'exact',
  operators: ['eq'],
  injectsUserIdInto: vespaField,
});
const dateField = (name: string, vespaField: string): FieldDef => ({
  name,
  dataType: 'date',
  vespaField,
  tier: 'range',
  operators: ['gt', 'gte', 'lt', 'lte'],
});

export interface SearchArea {
  source: string;
  baseConditions: string[];
  /** Selects the ACL clause; null = none. */
  aclSchemaKey: string | null;
  timestampField: string;
  fields: FieldDef[];
  allowedGroupByFields: string[];
  allowedDocTypes?: string[];
  embeddingFields?: string[];
}

const entityFields = (): FieldDef[] => [strField('entityName', ['containsAny'], 'entityNames')];

const chatFields = (tsField: string): FieldDef[] => [
  strField('conversationId', ['in'], 'threadId'),
  strField('channelId', ['contains', 'in']),
  strField('senderId', ['contains'], 'userId'),
  strField('senderEmail', ['contains'], 'userEmail'),
  strField('messageType', ['in', 'nin']),
  boolField('isDM', 'isIm'),
  boolField('isGroupDM', 'isMpim'),
  ...entityFields(),
  dateField('createdDate', tsField),
];

const fileLikeFields = (tsField: string, extra: FieldDef[] = []): FieldDef[] => [
  strField('channelId', ['contains']),
  strField('ownerId', ['contains']),
  mineField('mine', 'ownerId'),
  dateField('createdDate', tsField),
  dateField('updatedDate', 'updatedAt'),
  ...extra,
];

export const SEARCH_AREAS: Record<string, SearchArea> = {
  channel: {
    source: 'chat_container',
    baseConditions: [],
    aclSchemaKey: 'channel',
    timestampField: 'createdAt',
    fields: [
      strField('channelId', ['in'], 'docId'),
      strField('channelName', ['contains', 'in']),
      strField('scopeType', ['in', 'nin']),
      strField('visibility', ['in']),
      strField('projectId', ['in', 'contains']),
      mineField('mine', 'permissions'),
      dateField('createdDate', 'createdAt'),
      dateField('lastActiveDate', 'lastActivityAt'),
    ],
    allowedGroupByFields: ['scopeType', 'visibility', 'projectId'],
  },
  message: {
    source: 'chat_message',
    baseConditions: ['docType contains "message"'],
    aclSchemaKey: 'message',
    timestampField: 'createdAtTimestamp',
    fields: chatFields('createdAtTimestamp'),
    // createdAt = day-string ("12/05/2026") → per-day grouping (not the ms timestamp).
    allowedGroupByFields: ['channelId', 'senderId', 'messageType', 'conversationId', 'createdAt'],
  },
  ticket: {
    source: 'ticket',
    baseConditions: ['docType contains "ticket"'],
    aclSchemaKey: 'ticket',
    timestampField: 'createdAtTimestamp',
    fields: [
      strField('status', ['in', 'nin']),
      strField('priority', ['in', 'nin']),
      strField('stage', ['in', 'nin']),
      strField('assignedTo', ['contains']),
      strField('createdBy', ['contains']),
      strField('channelId', ['contains']),
      strField('projectId', ['contains', 'in']),
      strField('boardId', ['contains']),
      strField('tags', ['containsAny']),
      strField('xyneId', ['in', 'contains']),
      strField('ticketId', ['in'], 'docId'),
      strField('conversationId', ['in'], 'convId'),
      ...entityFields(),
      dateField('createdDate', 'createdAtTimestamp'),
    ],
    allowedGroupByFields: ['status', 'priority', 'stage', 'createdBy', 'projectId', 'channelId', 'boardId', 'createdAt'],
  },
  attachment: {
    source: 'file',
    baseConditions: ['docType contains "file"', 'subApp contains "CHAT_ATTACHMENT"'],
    aclSchemaKey: 'file',
    timestampField: 'createdAt',
    fields: [
      strField('channelId', ['contains']),
      strField('uploaderId', ['contains'], 'ownerId'),
      mineField('mine', 'ownerId'),
      strField('messageId', ['in']),
      strField('conversationId', ['in'], 'conversationId'),
      dateField('createdDate', 'createdAt'),
    ],
    allowedGroupByFields: ['channelId', 'uploaderId', 'conversationId'],
  },
  canvas: {
    source: 'file',
    baseConditions: ['docType contains "file"', 'subApp contains "CANVAS"'],
    aclSchemaKey: 'file',
    timestampField: 'createdAt',
    fields: fileLikeFields('createdAt'),
    allowedGroupByFields: ['channelId', 'ownerId'],
  },
  transcript: {
    source: 'file',
    baseConditions: ['docType contains "file"', 'subApp contains "TRANSCRIPT"'],
    aclSchemaKey: 'file',
    timestampField: 'createdAt',
    fields: fileLikeFields('createdAt', [
      strField('conversationId', ['in'], 'conversationId'),
      strField('callType', ['in'], 'callType'),
    ]),
    allowedGroupByFields: ['channelId', 'ownerId', 'callType', 'conversationId'],
  },
  file: {
    source: 'file',
    baseConditions: ['docType contains "file"'],
    aclSchemaKey: 'file',
    timestampField: 'createdAt',
    fields: fileLikeFields('createdAt', [
      strField('subApp', ['in']),
      strField('messageId', ['in']),
      strField('ticketId', ['in']),
      strField('conversationId', ['in']),
      strField('callType', ['in']),
      strField('collectionId', ['in'], 'clId'),
      strField('folderId', ['in'], 'clFd'),
    ]),
    allowedGroupByFields: ['channelId', 'ownerId', 'subApp', 'callType', 'conversationId', 'collectionId', 'folderId'],
  },
  mail: {
    source: 'mail',
    baseConditions: [],
    aclSchemaKey: 'mail',
    timestampField: 'timestamp',
    fields: [
      strField('channelId', ['contains', 'in']),
      strField('from', ['contains']),
      strField('to', ['containsAny']),
      strField('cc', ['containsAny']),
      strField('bcc', ['containsAny']),
      strField('subject', ['contains']),
      strField('attachmentName', ['containsAny'], 'attachmentFilenames'),
      strField('mailId', ['in']),
      strField('threadId', ['in']),
      strField('gmailThreadId', ['in'], 'parentThreadId'),
      dateField('createdDate', 'timestamp'),
    ],
    allowedGroupByFields: ['threadId', 'channelId'],
  },
  user: {
    source: 'user',
    baseConditions: ['docType contains "user"'],
    aclSchemaKey: null,
    timestampField: 'createdAt',
    fields: [
      strField('email', ['contains']),
      strField('name', ['contains', 'in']),
      strField('status', ['in']),
      dateField('createdDate', 'createdAt'),
    ],
    allowedGroupByFields: ['status'],
  },
  memory: {
    source: 'memory',
    baseConditions: [],
    aclSchemaKey: 'memory',
    timestampField: 'createdAt',
    fields: [
      strField('reviewStatus', ['in']),
      strField('agentUsed', ['contains']),
      strField('tags', ['containsAny']),
      dateField('createdDate', 'createdAt'),
    ],
    allowedGroupByFields: ['reviewStatus', 'agentUsed'],
    allowedDocTypes: ['FACT', 'SOP'],
  },
  project: {
    source: 'project',
    baseConditions: ['docType contains "project"'],
    aclSchemaKey: null,
    timestampField: 'createdAt',
    fields: [
      strField('projectId', ['in'], 'docId'),
      strField('name', ['contains', 'in']),
      strField('createdBy', ['contains']),
      dateField('createdDate', 'createdAt'),
    ],
    allowedGroupByFields: ['createdBy'],
  },
};

// Every area exposes only these two rank profiles; `unranked` is a Vespa built-in.
const RANK_PROFILES = ['default_native', 'unranked'];

// HNSW embedding tensors per source, for hybrid retrieval on scored free-text queries.
SEARCH_AREAS['message']!.embeddingFields = ['text_embeddings'];
SEARCH_AREAS['channel']!.embeddingFields = ['chunk_embeddings'];
SEARCH_AREAS['ticket']!.embeddingFields = ['combined_embeddings'];
SEARCH_AREAS['attachment']!.embeddingFields = ['chunk_embeddings'];
SEARCH_AREAS['canvas']!.embeddingFields = ['chunk_embeddings'];
SEARCH_AREAS['transcript']!.embeddingFields = ['chunk_embeddings'];
SEARCH_AREAS['file']!.embeddingFields = ['chunk_embeddings'];
SEARCH_AREAS['mail']!.embeddingFields = ['chunk_embeddings'];
SEARCH_AREAS['memory']!.embeddingFields = ['summary_embeddings'];

// Fail at module load on a registry entry whose operators or groupBy are illegal.
for (const [areaName, area] of Object.entries(SEARCH_AREAS)) {
  for (const f of area.fields) {
    const legal = ALLOWED_OPS[f.dataType][f.tier];
    for (const op of f.operators) {
      if (!legal.has(op)) {
        throw new Error(`clawVespa: area "${areaName}" field "${f.name}" declares op "${op}" illegal for ${f.dataType}/${f.tier}.`);
      }
    }
  }
  for (const g of area.allowedGroupByFields) {
    // Not a filter field = a curated raw attribute column (the day-string createdAt).
    const gf = area.fields.find((f) => f.name === g);
    if (!gf) continue;
    if (gf.dataType === 'boolean') throw new Error(`clawVespa: area "${areaName}" groupBy "${g}" is a boolean field.`);
    if (gf.dataType === 'date') throw new Error(`clawVespa: area "${areaName}" groupBy "${g}" is a date filter field.`);
    // Grouping an array puts one doc into a group per element.
    if (gf.operators.includes('containsAny')) throw new Error(`clawVespa: area "${areaName}" groupBy "${g}" is multi-valued.`);
  }
}

const AREA_ALIASES: Record<string, string> = {
  chat: 'message',
  conversation: 'message',
  people: 'user',
  chat_attachment: 'attachment',
};
const AREA_NAMES = Object.keys(SEARCH_AREAS);

function resolveArea(name: string): SearchArea | null {
  const key = (name ?? '').trim().toLowerCase();
  return SEARCH_AREAS[AREA_ALIASES[key] ?? key] ?? null;
}

/** Document summary per source; `claw` holds just what the tools read (the default one carries whole file bodies). */
const SUMMARY_BY_SOURCE: Record<string, string> = { chat_message: 'claw', ticket: 'claw', mail: 'claw', file: 'claw' };

/** Sortable field names: the date/number attributes. */
const sortableFieldsForArea = (area: SearchArea): string[] =>
  area.fields.filter((f) => f.dataType === 'date' || f.dataType === 'number').map((f) => f.name);

// ── Dates (IST) ───────────────────────────────────────────────────────────────

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000; // Asia/Kolkata, fixed +05:30, no DST
const DATE_LITERAL_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;

/** dd/mm/yy[yy] with an optional HH:MM[:SS] in IST (midnight when no time) → epoch ms. */
function istDateToMs(literal: string): number {
  const m = DATE_LITERAL_RE.exec(literal);
  const invalid = () =>
    bad(`Invalid date literal "${literal}" in YQL — expected dd/mm/yy or "dd/mm/yy HH:MM" (e.g. 01/06/26 or "01/06/26 14:30").`);
  if (!m) return invalid();
  const [, dd, mm, yy, HH, MM, SS] = m as unknown as [string, string, string, string, string?, string?, string?];
  const day = Number(dd);
  const month = Number(mm);
  const year = yy.length === 2 ? 2000 + Number(yy) : Number(yy);
  const hour = HH != null ? Number(HH) : 0;
  const min = MM != null ? Number(MM) : 0;
  const sec = SS != null ? Number(SS) : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31) invalid();
  if (hour > 23 || min > 59 || sec > 59) invalid();
  const ms = Date.UTC(year, month - 1, day, hour, min, sec) - IST_OFFSET_MS;
  if (!Number.isFinite(ms)) invalid();
  return ms;
}

// ── Principal, ACL and workspace ──────────────────────────────────────────────

/**
 * The caller's access, bound once: every query carries it, whatever its text holds. Bound only
 * when used: the gateway refuses a request property the YQL does not name.
 */
function aclConditionForSchema(schema: string | null, bindUser: () => string): string | null {
  const key = (schema ?? '').toLowerCase();
  if (key === '' || key === 'user' || key === 'project' || key === 'sam_transcript') return null;
  const p = bindUser();
  switch (key) {
    case 'ticket':
    case 'channel':
    case 'chat_container':
      return `(permissions contains ${p} or isPrivate contains "false")`;
    case 'file':
      return `(permissions contains ${p} or ownerId contains ${p} or channelPermissions contains ${p} or isPrivate contains "false")`;
    default:
      // message, attachment, mail, mail_attachment, memory, and any unknown source (fail closed).
      return `permissions contains ${p}`;
  }
}

/** The public rows of an area, for a public-only caller; every other area is refused. */
function publicConditionForSchema(schema: string | null): string {
  switch (schema) {
    case 'channel':
    case 'message':
      return '(isPrivate contains "false" and isIm contains "false" and isMpim contains "false")';
    case 'ticket':
      return 'isPrivate contains "false"';
    default:
      throw new ClawVespaError(403, 'Only public channels, messages and tickets can be searched without the access of the person who asked.');
  }
}

/** The workspace clause, and the ACL clause when the area has one. */
function guardClauses(params: VespaQueryParams, principal: Principal, aclKey: string | null): { workspace: string; acl: string | null } {
  if (!principal.workspaceId?.trim()) throw new ClawVespaError(403, 'Forbidden: workspace context required');
  if (!principal.userId?.trim()) throw new ClawVespaError(401, 'Unauthorized');
  return {
    workspace: `workspaceId contains ${params.bind('workspaceId', principal.workspaceId)}`,
    acl: principal.publicOnly
      ? publicConditionForSchema(aclKey)
      : aclConditionForSchema(aclKey, () => params.bind('permissions', principal.userId)),
  };
}

// ── Filters ───────────────────────────────────────────────────────────────────

const vespaCol = (f: FieldDef): string => f.vespaField ?? f.name;

const asStringList = (v: unknown): string[] =>
  (Array.isArray(v) ? v : [v])
    .map((x) => (typeof x === 'string' ? x : typeof x === 'number' ? String(x) : ''))
    .filter((s) => s.length > 0);

const asNumberList = (v: unknown): number[] =>
  (Array.isArray(v) ? v : [v])
    .map((x) => (typeof x === 'number' ? x : typeof x === 'string' ? Number(x) : NaN))
    .filter((n) => Number.isFinite(n));

/** One AND-able clause for a (field, op, value), or null when the value is missing or wrong-shaped. */
function clauseForFieldOp(field: FieldDef, op: Operator, value: unknown, params: VespaQueryParams): string | null {
  if (value === undefined || value === null) return null;
  const col = vespaCol(field);
  const contains = (v: string) => `${col} contains ${params.bind(col, v)}`;

  if (field.dataType === 'string') {
    const s = asStringList(value);
    if (!s.length) return null;
    switch (op) {
      case 'eq':
      case 'contains':
        return contains(s[0]!);
      case 'in':
      case 'containsAny':
        return s.length === 1 ? contains(s[0]!) : `(${s.map(contains).join(' or ')})`;
      case 'nin':
        return `!(${s.map(contains).join(' or ')})`;
      default:
        return null;
    }
  }

  if (field.dataType === 'number') {
    const n = asNumberList(value);
    if (!n.length) return null;
    switch (op) {
      case 'eq':
        return `${col} = ${n[0]}`;
      case 'in':
        return `${col} in (${n.join(', ')})`;
      case 'nin':
        return `!(${col} in (${n.join(', ')}))`;
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte':
        return `${col} ${COMPARISON_SYMBOL[op]} ${n[0]}`;
      default:
        return null;
    }
  }

  if (field.dataType === 'date') {
    const raw = Array.isArray(value) ? value[0] : value;
    const lit = typeof raw === 'string' ? raw.trim() : '';
    if (!DATE_LITERAL_RE.test(lit)) {
      bad(`Filter "${field.name}.${op}" must be a date as dd/mm/yy (e.g. 01/06/26), got "${String(raw)}".`);
    }
    if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') return `${col} ${COMPARISON_SYMBOL[op]} ${istDateToMs(lit)}`;
    return null;
  }

  // boolean: the constants, never the agent's text
  if (op === 'eq') {
    const b = typeof value === 'boolean' ? value : String(value).toLowerCase() === 'true';
    return `${col} contains "${b ? 'true' : 'false'}"`;
  }
  return null;
}

// ── Requests to Vespa ─────────────────────────────────────────────────────────

const clampInt = (n: unknown, lo: number, hi: number, dflt: number): number => {
  const v = typeof n === 'number' && Number.isFinite(n) ? Math.floor(n) : dflt;
  return Math.min(Math.max(v, lo), hi);
};

const DEFAULT_NATIVE_USER_INPUT = '({defaultIndex:"default_native"}userInput(@query))';

/** The input set of the default_native profile. */
function defaultNativeInputs(query: string, now: number): Record<string, unknown> {
  const text = query.trim();
  return {
    'input.query(alpha)': 0.5,
    'input.query(query_length)': text.split(/\s+/).filter(Boolean).length || 0,
    'input.query(freshness_weight)': 0.0,
    'input.query(filtering_weight)': 0.0,
    'input.query(time_from)': 0,
    'input.query(time_to)': now,
    ...(text ? { 'input.query(e)': 'embed(hf-embedder, @query)' } : {}),
  };
}

export interface VespaRequest {
  yql: string;
  /** The one source schema the query reads. */
  source: string;
  /** The full POST body for Vespa's /search/. */
  payload: Record<string, unknown>;
}

function vespaRequest(
  source: string,
  yql: string,
  query: string,
  hits: number,
  offset: number,
  profile: string,
  summary: string | undefined,
  params: VespaQueryParams,
  now: number,
): VespaRequest {
  return {
    yql,
    source,
    payload: {
      // Bound values first: nothing an agent supplies can reach the structural keys below.
      ...params.toRequestProperties(),
      yql,
      query,
      hits,
      offset,
      timeout: '30s',
      tracelevel: 0,
      'ranking.profile': profile,
      ...(summary ? { 'presentation.summary': summary } : {}),
      ...(profile !== 'unranked' ? defaultNativeInputs(query, now) : {}),
    },
  };
}

export interface AreaSearchParams {
  searchArea: string;
  query?: string;
  filters?: Record<string, Record<string, unknown>>;
  docType?: string;
  groupBy?: string;
  groupOrder?: 'asc' | 'desc';
  maxGroups?: number;
  hitsPerGroup?: number;
  sort?: { by: string; dir?: 'asc' | 'desc' };
  hits?: number;
  offset?: number;
  rankProfile?: string;
}

export function buildAreaSearch(p: AreaSearchParams, principal: Principal, now = Date.now()): VespaRequest {
  const area = resolveArea(p.searchArea);
  if (!area) return bad(`Unknown searchArea "${p.searchArea}". Valid areas: ${AREA_NAMES.join(', ')}.`);
  const params = new VespaQueryParams();
  const query = (p.query ?? '').trim();
  const hasSort = p.sort != null && !!p.sort.by;
  const hits = clampInt(p.hits, 0, 100, 20);
  const clauses: string[] = [];

  // 1. Retrieval: hybrid when the query is scored (no embedding for user/project; a sort or an
  // explicit `unranked` runs unranked, where the vector input is not supplied).
  if (query) {
    const emb = area.embeddingFields ?? [];
    const scored = emb.length > 0 && p.rankProfile !== 'unranked' && !hasSort;
    if (scored) {
      const targetHits = Math.max(hits, 100);
      const nn = emb.map((f) => `({targetHits:${targetHits}} nearestNeighbor(${f}, e))`).join(' or ');
      clauses.push(`(${DEFAULT_NATIVE_USER_INPUT} or ${nn})`);
    } else {
      clauses.push(DEFAULT_NATIVE_USER_INPUT);
    }
  }

  // 2. Baseline area constraints, then the workspace.
  clauses.push(...area.baseConditions);
  const guards = guardClauses(params, principal, area.aclSchemaKey);
  clauses.push(guards.workspace);

  // 3. Optional docType narrowing.
  if (p.docType != null && p.docType !== '') {
    if (!area.allowedDocTypes) bad(`docType is not applicable for area "${p.searchArea}" (its docType is fixed).`);
    if (!area.allowedDocTypes!.includes(p.docType)) {
      bad(`docType "${p.docType}" is not allowed for area "${p.searchArea}". Allowed: ${area.allowedDocTypes!.join(', ')}.`);
    }
    clauses.push(`docType contains ${params.bind('docType', p.docType)}`);
  }

  // 4. Filters: an unknown field or operator is an error.
  const fieldByName = new Map(area.fields.map((f) => [f.name, f]));
  for (const [fieldName, bag] of Object.entries(p.filters ?? {})) {
    const field = fieldByName.get(fieldName);
    if (!field) bad(`"${fieldName}" is not a valid filter for area "${p.searchArea}". Allowed: ${area.fields.map((f) => f.name).join(', ')}.`);
    if (!bag || typeof bag !== 'object' || Array.isArray(bag)) {
      bad(`Filter "${fieldName}" must be an operator object, e.g. { in: [...] } or { contains: "..." }.`);
    }
    if (field!.injectsUserIdInto) {
      for (const [op, val] of Object.entries(bag)) {
        if (op !== 'eq') bad(`op "${op}" is not allowed for filter "${fieldName}". Allowed ops: eq.`);
        if (val === true || String(val).toLowerCase() === 'true') {
          clauses.push(`${field!.injectsUserIdInto} contains ${params.bind(field!.injectsUserIdInto!, principal.userId)}`);
        }
      }
      continue;
    }
    for (const [op, val] of Object.entries(bag)) {
      if (!field!.operators.includes(op as Operator)) {
        bad(`op "${op}" is not allowed for filter "${fieldName}". Allowed ops: ${field!.operators.join('/')}.`);
      }
      const clause = clauseForFieldOp(field!, op as Operator, val, params);
      if (clause) clauses.push(clause);
    }
  }

  // 5. ACL.
  if (guards.acl) clauses.push(guards.acl);

  const hasGroupBy = p.groupBy != null && p.groupBy !== '';
  // A group counts rows that nothing has checked in Postgres.
  if (hasGroupBy && principal.publicOnly) throw new ClawVespaError(403, 'groupBy needs the access of the person who asked. Search without it.');
  if (hasGroupBy && hasSort) bad('groupBy and sort cannot be combined — Vespa grouping ignores order by. Use one or the other.');

  let yql = `select * from sources ${area.source} where ${clauses.join(' and ')}`;

  if (hasSort) {
    const sortable = sortableFieldsForArea(area);
    if (!sortable.includes(p.sort!.by)) {
      bad(`sort field "${p.sort!.by}" is not sortable for area "${p.searchArea}". Sortable: ${sortable.join(', ') || '(none)'}.`);
    }
    const field = area.fields.find((f) => f.name === p.sort!.by)!;
    yql += ` order by ${vespaCol(field)} ${p.sort!.dir === 'asc' ? 'asc' : 'desc'}`;
  }

  if (hasGroupBy) {
    if (!area.allowedGroupByFields.includes(p.groupBy!)) {
      bad(`groupBy "${p.groupBy}" is not allowed for area "${p.searchArea}". Allowed: ${area.allowedGroupByFields.join(', ') || '(none)'}.`);
    }
    const gf = area.fields.find((f) => f.name === p.groupBy);
    const orderExpr = p.groupOrder === 'asc' ? 'count()' : '-count()';
    const maxGroups = clampInt(p.maxGroups, 1, 50, 20);
    const perGroup = clampInt(p.hitsPerGroup, 1, 5, 5);
    yql += ` | all(group(${gf?.vespaField ?? p.groupBy}) order(${orderExpr}) max(${maxGroups}) each(output(count()) max(${perGroup}) each(output(summary()))))`;
  }

  let profile: string;
  if (p.rankProfile != null && p.rankProfile !== '') {
    if (!RANK_PROFILES.includes(p.rankProfile)) {
      bad(`rankProfile "${p.rankProfile}" is not available for area "${p.searchArea}". Allowed: ${RANK_PROFILES.join(', ')}.`);
    }
    profile = p.rankProfile;
  } else {
    // A text query scores (hybrid), even when grouping; `order by` replaces ranking.
    profile = query && !hasSort ? 'default_native' : 'unranked';
  }
  // Mail's body is only in claw_chunks, which an unscored mail query leaves empty.
  const summary = area.source === 'mail' && profile !== 'default_native' ? undefined : SUMMARY_BY_SOURCE[area.source];
  return vespaRequest(area.source, yql, query, hasGroupBy ? 0 : hits, clampInt(p.offset, 0, 10_000, 0), profile, summary, params, now);
}

// ── Corpus scan and evidence pack ─────────────────────────────────────────────

export type ScanBucket = 'year' | 'month';
export interface ScanScope {
  channels?: string[];
  after?: string;
  before?: string;
}
export interface ScanParams {
  searchArea: string;
  terms: string[];
  scope?: ScanScope;
  bucket: ScanBucket;
}

const MAX_SCAN_TERMS = 5;
const MAX_PACK_PER_BUCKET = 10;
const DEFAULT_PACK_PER_BUCKET = 6;
/** Bound on term×bucket fetch queries per call; the newest buckets win. */
const MAX_BUCKET_FETCHES = 24;
const SCAN_DATE_RE = /^\d{1,2}\/\d{1,2}\/\d{2}(?:\d{2})?(?: \d{2}:\d{2}(?::\d{2})?)?$/;

export interface ValidatedScan {
  area: SearchArea;
  areaName: string;
  /** Each kept term with its position in the request: answers name a term by its index. */
  terms: Array<{ index: number; term: string }>;
  /** The scope as applied (a month scan with no `after` gets the last two years). */
  scope: ScanScope;
  bucket: ScanBucket;
  autoBounded: boolean;
}

export function validateCorpusScan(req: ScanParams, opts: { autoBound: boolean; now?: number }): ValidatedScan {
  const areaName = (req.searchArea ?? '').trim();
  const area = resolveArea(areaName);
  if (!area) return bad(`corpus-scan: unknown searchArea "${areaName}".`);

  // Each term is a full corpus scan, so a case-insensitive duplicate is waste.
  const seen = new Set<string>();
  const terms: ValidatedScan['terms'] = [];
  (req.terms ?? []).forEach((raw, index) => {
    const term = String(raw).trim();
    if (!term || seen.has(term.toLowerCase())) return;
    seen.add(term.toLowerCase());
    terms.push({ index, term });
  });
  if (terms.length === 0) bad('corpus-scan: at least one term is required.');
  if (terms.length > MAX_SCAN_TERMS) {
    bad(`corpus-scan: at most ${MAX_SCAN_TERMS} terms per call (got ${terms.length}). Each term is a full corpus scan — pick the strongest variants.`);
  }
  if (req.bucket !== 'year' && req.bucket !== 'month') bad(`corpus-scan: bucket must be "year" or "month" (got "${String(req.bucket)}").`);

  const scope: ScanScope = { ...(req.scope ?? {}) };
  let autoBounded = false;
  if (opts.autoBound && req.bucket === 'month' && !scope.after) {
    // The first of the month two years back, in IST.
    const d = new Date((opts.now ?? Date.now()) - 730 * 24 * 3600 * 1000 + IST_OFFSET_MS);
    scope.after = `01/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;
    autoBounded = true;
  }
  if (scope.channels && scope.channels.length > 0 && !area.fields.some((f) => f.name === 'channelId')) {
    bad(`corpus-scan: area "${areaName}" has no channelId filter — drop scope.channels.`);
  }
  for (const [key, value] of [['after', scope.after], ['before', scope.before]] as const) {
    if (value !== undefined && !SCAN_DATE_RE.test(value)) {
      bad(`corpus-scan: scope.${key} must be dd/mm/yy (IST, optional " HH:MM") — got "${value}".`);
    }
  }
  return { area, areaName, terms, scope, bucket: req.bucket, autoBounded };
}

/** A multi-word term is the exact phrase: userInput otherwise matches any of its words. */
const termToQuery = (term: string): string => {
  const t = term.trim();
  return /\s/.test(t) ? `"${t.replace(/"/g, '')}"` : t;
};

/** The grouping expression of a bucket; Vespa's time.* take seconds, the field holds ms. */
function bucketExpression(timestampField: string, bucket: ScanBucket): string {
  const secs = `tolong(${timestampField} / 1000)`;
  return bucket === 'year' ? `time.year(${secs})` : `time.year(${secs}) * 100 + time.monthofyear(${secs})`;
}

/** The scan's conditions: lexical term (when given), area, workspace, scope, bucket range, ACL. */
function scanConditions(
  scan: ValidatedScan,
  principal: Principal,
  params: VespaQueryParams,
  withTerm: boolean,
  range?: { after: string; before: string },
): string[] {
  const { area, scope } = scan;
  const c: string[] = [];
  if (withTerm) c.push('userInput(@query)');
  c.push(...area.baseConditions);
  const guards = guardClauses(params, principal, area.aclSchemaKey);
  c.push(guards.workspace);
  if (scope.channels && scope.channels.length > 0) {
    const column = vespaCol(area.fields.find((f) => f.name === 'channelId')!);
    const ors = scope.channels.map((id) => `${column} contains ${params.bind(column, id)}`);
    c.push(ors.length === 1 ? ors[0]! : `(${ors.join(' or ')})`);
  }
  const ts = area.timestampField;
  if (scope.after) c.push(`${ts} >= ${istDateToMs(scope.after)}`);
  if (scope.before) c.push(`${ts} < ${istDateToMs(scope.before)}`);
  if (range) {
    c.push(`${ts} >= ${istDateToMs(range.after)}`);
    c.push(`${ts} < ${istDateToMs(range.before)}`);
  }
  if (guards.acl) c.push(guards.acl);
  return c;
}

/** The count query of one term (`term` null: the whole scope, the denominator). */
export function buildScanCount(scan: ValidatedScan, principal: Principal, term: string | null, now = Date.now()): VespaRequest {
  const params = new VespaQueryParams();
  const conditions = scanConditions(scan, principal, params, term !== null);
  // max(200) covers decades of year buckets and 16+ years of months.
  const yql =
    `select * from sources ${scan.area.source} where ${conditions.join(' and ')} | ` +
    `all(group(${bucketExpression(scan.area.timestampField, scan.bucket)}) max(200) each(output(count())))`;
  return vespaRequest(scan.area.source, yql, term === null ? '' : termToQuery(term), 0, 0, 'unranked', undefined, params, now);
}

/** The date range of one bucket key (year 2026, month 202606), upper bound exclusive. */
function bucketRange(bucketKey: number, bucket: ScanBucket): { after: string; before: string } {
  if (bucket === 'year') return { after: `01/01/${bucketKey}`, before: `01/01/${bucketKey + 1}` };
  const year = Math.trunc(bucketKey / 100);
  const month = bucketKey % 100;
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const mm = (m: number) => String(m).padStart(2, '0');
  return { after: `01/${mm(month)}/${year}`, before: `01/${mm(nextMonth)}/${nextYear}` };
}

export interface ValidatedPack {
  scan: ValidatedScan;
  perBucket: number;
}

export function validateEvidencePack(req: ScanParams & { perBucket?: number }, now?: number): ValidatedPack {
  const scan = validateCorpusScan(req, { autoBound: false, ...(now !== undefined ? { now } : {}) });
  const perBucket = req.perBucket ?? DEFAULT_PACK_PER_BUCKET;
  if (!Number.isInteger(perBucket) || perBucket < 1 || perBucket > MAX_PACK_PER_BUCKET) {
    bad(`evidence-pack: perBucket must be an integer 1..${MAX_PACK_PER_BUCKET} (got ${String(req.perBucket)}).`);
  }
  return { scan, perBucket };
}

/** The earliest `perBucket` members of one (term, bucket) cell, oldest first. */
export function buildPackFetch(
  pack: ValidatedPack,
  principal: Principal,
  term: string,
  bucketKey: number,
  now = Date.now(),
): VespaRequest {
  const { scan, perBucket } = pack;
  const params = new VespaQueryParams();
  const conditions = scanConditions(scan, principal, params, true, bucketRange(bucketKey, scan.bucket));
  const yql = `select * from sources ${scan.area.source} where ${conditions.join(' and ')} order by ${scan.area.timestampField} asc`;
  return vespaRequest(scan.area.source, yql, termToQuery(term), perBucket, 0, 'unranked', undefined, params, now);
}

/** The cells to fetch, newest buckets first, capped; the cut cells are skipped. */
export function planPackFetches(termBuckets: Array<{ index: number; buckets: Array<{ key: number; count: number }> }>): {
  fetchList: Array<{ index: number; bucket: number }>;
  skipped: Array<{ index: number; bucket: number }>;
} {
  const fetchList: Array<{ index: number; bucket: number }> = [];
  for (const { index, buckets } of termBuckets) {
    for (const b of buckets) if (b.count > 0) fetchList.push({ index, bucket: b.key });
  }
  fetchList.sort((a, b) => b.bucket - a.bucket);
  const skipped = fetchList.splice(MAX_BUCKET_FETCHES);
  return { fetchList, skipped };
}

/** The activity profile of one member of the caller's workspace (no per-user ACL). */
export function buildActivityProfile(userId: string, principal: Principal, now = Date.now()): VespaRequest {
  const params = new VespaQueryParams();
  const guards = guardClauses(params, principal, null);
  const yql = `select * from sources user where docId contains ${params.bind('docId', userId)} and docType contains "user" and ${guards.workspace}`;
  return vespaRequest('user', yql, '', 1, 0, 'unranked', undefined, params, now);
}

// ── The knowledge base (kb-search, kb-search-within-doc, kb-get-chunks) ─────────
// A KB file is a `file` document of subApp "collections": its docId is the collection item's
// fileId, clId its root collection, and its access the `file` area's. Its chunk text comes back as
// Vespa holds it, and nothing here reads it: chunks are picked by rank scores and positions, and the
// answers carry the text as UnreadableString. The kb-* tools clean it once Claw has opened it.

const KB_FILES = ['docType contains "file"', 'subApp contains "collections"'];

export interface KbSearchParams {
  query: string;
  collectionIds?: string[];
  docIds?: string[];
  createdBy?: string;
  before?: string;
  after?: string;
  on?: string;
  range?: string;
  hits?: number;
  offset?: number;
}

/** A scored query's retrieval over KB files: hybrid, as the `file` area scores one. */
function kbRetrieval(hits: number): string {
  const nn = (SEARCH_AREAS['file']!.embeddingFields ?? []).map((f) => `({targetHits:${Math.max(hits, 100)}} nearestNeighbor(${f}, e))`);
  return nn.length ? `(${DEFAULT_NATIVE_USER_INPUT} or ${nn.join(' or ')})` : DEFAULT_NATIVE_USER_INPUT;
}

/** kb-search's date filters on createdAt, in cmd+K's formats (dateParser.ts) and with its bounds (YqlBuilder.ts). */
function kbDateClauses(p: KbSearchParams): string[] {
  const day = (name: string, value: string, boundary: 'start' | 'end'): number =>
    parseDateToTimestamp(value, boundary) ?? bad(`kb-search: ${name} must be a date as YYYY-MM-DD, dd/mm/yy or "dd mon yy".`);
  const c: string[] = [];
  if (p.before) c.push(`createdAt < ${day('before', p.before, 'start')}`);
  if (p.after) c.push(`createdAt > ${day('after', p.after, 'end')}`);
  if (p.on) c.push(`createdAt >= ${day('on', p.on, 'start')}`, `createdAt <= ${day('on', p.on, 'end')}`);
  if (p.range) {
    const r = parseTimeKeyword(p.range) ?? bad('kb-search: range must be a time keyword such as today, yesterday, this week, last 7 days or last 30 days.');
    c.push(`createdAt >= ${r.from}`, `createdAt <= ${r.to}`);
  }
  return c;
}

/** KB files matching `query`, each with its best term-matched chunks (the `claw` summary's claw_chunks). */
export function buildKbSearch(p: KbSearchParams, principal: Principal, now = Date.now()): VespaRequest {
  const query = (p.query ?? '').trim();
  if (!query) bad('kb-search: a query is required.');
  const params = new VespaQueryParams();
  const hits = clampInt(p.hits, 1, 50, 20);
  const guards = guardClauses(params, principal, 'file');
  const scope = [
    clauseForFieldOp(strField('collectionId', ['in'], 'clId'), 'in', p.collectionIds, params),
    clauseForFieldOp(strField('docId', ['in']), 'in', p.docIds, params),
    clauseForFieldOp(strField('createdBy', ['eq']), 'eq', p.createdBy, params),
  ].filter((c): c is string => c !== null);
  const clauses = [kbRetrieval(hits), ...KB_FILES, guards.workspace, ...scope, ...kbDateClauses(p), ...(guards.acl ? [guards.acl] : [])];
  const yql = `select * from sources file where ${clauses.join(' and ')}`;
  return vespaRequest('file', yql, query, hits, clampInt(p.offset, 0, 10_000, 0), 'default_native', 'claw', params, now);
}

/** One KB file by docId, under the caller's workspace and access. */
function kbFileConditions(docId: string, principal: Principal, params: VespaQueryParams): string[] {
  const guards = guardClauses(params, principal, 'file');
  return [...KB_FILES, guards.workspace, `docId contains ${params.bind('docId', docId)}`, ...(guards.acl ? [guards.acl] : [])];
}

/**
 * One KB file scored for `query` (kb-search-within-doc): its chunk_scores rank its chunks. The
 * `default` summary carries the whole body (chunks_summary), which those indices point into.
 */
export function buildKbDocSearch(docId: string, query: string, principal: Principal, now = Date.now()): VespaRequest {
  const q = query.trim();
  if (!q) bad('kb-search-within-doc: a query is required.');
  const params = new VespaQueryParams();
  const yql = `select * from sources file where ${[kbRetrieval(1), ...kbFileConditions(docId, principal, params)].join(' and ')}`;
  return vespaRequest('file', yql, q, 1, 0, 'default_native', 'default', params, now);
}

/** One KB file's whole body, unscored (kb-get-chunks): the `default` summary's chunks_summary. */
export function buildKbFileRead(docId: string, principal: Principal, now = Date.now()): VespaRequest {
  const params = new VespaQueryParams();
  const yql = `select * from sources file where ${kbFileConditions(docId, principal, params).join(' and ')}`;
  return vespaRequest('file', yql, '', 1, 0, 'unranked', 'default', params, now);
}

// ── Answers ───────────────────────────────────────────────────────────────────

const hitFieldSchemas = api.vespaSearch.claw.areaSearch.response.shape.hits.element.shape.fields.shape;
export type ClawHit = z.output<typeof api.vespaSearch.claw.areaSearch.response>['hits'][number];
type RawHit = Record<string, unknown>;

/**
 * The fields the gateway keeps as workspace-key ciphertext twins (config/enc-fields.json; claw_chunks
 * and chunks_summary ride with chunks).
 */
const ENC_TWINS: Record<string, ReadonlySet<string>> = {
  chat_message: new Set(['links', 'messageChannelName', 'text', 'threadSenders', 'username']),
  ticket: new Set(['assignedTo', 'channelName', 'description', 'formFields', 'initialMessage', 'threadSenders', 'title', 'xyneId']),
  file: new Set(['chunks', 'chunks_summary', 'claw_chunks', 'description', 'fileName', 'image_chunks', 'urlInternal', 'urlOriginal']),
  mail: new Set(['chunks', 'claw_chunks', 'from', 'mailChannelName', 'subject', 'ticketFormFieldValues', 'ticketFormFields', 'to', 'xyneId']),
  chat_container: new Set(['channelName', 'description', 'entityTypeDefs', 'topic']),
  user: new Set(['email', 'name']),
  memory: new Set(['chatSummary', 'rawContent', 'userQuery']),
  project: new Set(['description', 'name']),
  // The second brain (clawBrain.ts): every hashed brain field has a twin, so none is hashed-only.
  brain_page: new Set([
    'affects', 'aliases', 'body', 'causedBy', 'embedText', 'identifiers', 'links', 'nameKeys', 'oneLiner', 'partOf', 'participants', 'path',
    'slug', 'supersedes', 'title',
  ]),
  brain_source: new Set(['chunks', 'identifiers', 'origin', 'synopsis', 'title', 'url']),
  brain_folder: new Set(['name', 'path']),
};

/** Fields the gateway hashes with no twin (config/hash-fields.json less enc-fields.json): their values are hashes. */
const HASHED_ONLY: Record<string, ReadonlySet<string>> = {
  chat_message: new Set(['channelName', 'metadata', 'userEmail']),
  ticket: new Set([
    'assignedToName', 'boardName', 'chunks', 'closedByName', 'createdByName', 'generatedTags', 'metadata', 'ownerEmail', 'projectName',
  ]),
  file: new Set(['chunks_map', 'labels', 'metadata']),
  mail: new Set([
    'attachmentFilenames', 'bcc', 'cc', 'channelName', 'entityMerchants', 'entityPeople', 'entityProducts', 'generatedTags', 'labels',
  ]),
  chat_container: new Set(['metadata']),
};

/** Storage (workspace key) ciphertext, not a session's or proxy's transit ciphertext. */
const isDekCiphertext = (v: string): boolean => isCiphertextValue(v) && !/^ENC:v\d+\|tk-/.test(v);

const MAX_ANSWER_BYTES = 4 * 1024 * 1024;
export const SEARCH_ARRAY_ITEMS = 20;
export const PACK_ARRAY_ITEMS = 3;

export interface AnswerPolicy {
  /** The area's source schema: every query has exactly one. */
  source: string;
  /** Stored data is encrypted (ENABLE_DB_ENCRYPTION): twinned fields must come back as ciphertext. */
  encrypted: boolean;
  /** The answer will not be re-encrypted for this caller (no transit key, or answer encryption off): twinned fields cannot be given out. */
  dropSealed: boolean;
  workspaceId: string;
}

/** One string value under the policy, or undefined to drop it. Throws when a twin is not ciphertext. */
export function guardString(field: string, v: string, policy: AnswerPolicy): string | undefined {
  if (policy.encrypted && HASHED_ONLY[policy.source]?.has(field)) return undefined;
  const twin = ENC_TWINS[policy.source]?.has(field) ?? false;
  if (twin && policy.dropSealed) return undefined;
  if (twin && policy.encrypted) {
    if (v === '') return v;
    if (v.startsWith('CC:')) return undefined;
    if (isDekCiphertext(v)) return v;
    throw new ClawVespaError(
      502,
      `Vespa answered ${policy.source}.${field} without encryption: the encryption gateway must serve encrypted summaries (ENC_SUMMARIES) for Claw.`,
      'VESPA_SUMMARY_NOT_ENCRYPTED',
    );
  }
  // The encryption service parses any ENC: string as ciphertext and fails the whole answer.
  return v.startsWith('ENC:') || v.startsWith('CC:') ? undefined : v;
}

/** Shapes the hits of one answer: the field whitelist, the string policy, the workspace check and the size budget. */
export function answerShaper(policy: AnswerPolicy) {
  let bytes = 0;
  let truncated = false;
  let foreign = 0;

  const fields = (raw: RawHit, maxArrayItems: number): ClawHit['fields'] => {
    const out: Record<string, unknown> = {};
    for (const [name, schema] of Object.entries(hitFieldSchemas)) {
      const parsed = schema.safeParse(raw[name]);
      if (!parsed.success || parsed.data === undefined) continue;
      const value: unknown = parsed.data;
      if (typeof value === 'string') {
        const kept = guardString(name, value, policy);
        if (kept !== undefined) out[name] = kept;
      } else if (Array.isArray(value)) {
        out[name] = (value as string[]).slice(0, maxArrayItems).flatMap((s) => {
          const kept = guardString(name, s, policy);
          return kept === undefined ? [] : [kept];
        });
      } else {
        out[name] = value;
      }
    }
    return out as ClawHit['fields'];
  };

  return {
    /** The hit, or null when it is of another workspace or past the size budget. */
    hit(raw: RawHit, maxArrayItems: number): ClawHit | null {
      const rawFields = (raw['fields'] ?? {}) as RawHit;
      if (typeof rawFields['workspaceId'] === 'string' && rawFields['workspaceId'] !== policy.workspaceId) {
        foreign++;
        return null;
      }
      if (truncated) return null;
      const hit: ClawHit = { relevance: typeof raw['relevance'] === 'number' ? raw['relevance'] : 0, fields: fields(rawFields, maxArrayItems) };
      bytes += Buffer.byteLength(JSON.stringify(hit));
      if (bytes > MAX_ANSWER_BYTES) {
        truncated = true;
        return null;
      }
      return hit;
    },
    fields,
    get truncated() {
      return truncated;
    },
    /** Hits dropped for another workspace (the YQL guard is the real check). */
    get foreign() {
      return foreign;
    },
  };
}
export type AnswerShaper = ReturnType<typeof answerShaper>;

interface RawGroup {
  value: string;
  count?: number;
  hits: RawHit[];
}

function extractGroups(items: RawHit[], groups: RawGroup[], inGroupList = false, groupValue?: string): void {
  for (const item of items) {
    const id = String(item['id'] ?? '');
    const children = Array.isArray(item['children']) ? (item['children'] as RawHit[]) : undefined;
    if (id.startsWith('grouplist:')) {
      if (children) extractGroups(children, groups, true);
    } else if (id.startsWith('group:')) {
      const val = String(item['value'] ?? id.split(':').pop() ?? '');
      const rawCount = (item['fields'] as RawHit | undefined)?.['count()'];
      const count = typeof rawCount === 'number' ? rawCount : undefined;
      const existing = groups.find((g) => g.value === val);
      if (existing) {
        if (count !== undefined) existing.count = count;
      } else if (inGroupList) {
        groups.push({ value: val, ...(count !== undefined ? { count } : {}), hits: [] });
      }
      if (children) extractGroups(children, groups, inGroupList, val);
    } else if (item['fields'] && inGroupList && groupValue) {
      const existing = groups.find((g) => g.value === groupValue);
      if (existing) existing.hits.push(item);
      else groups.push({ value: groupValue, hits: [item] });
    } else if (children) {
      extractGroups(children, groups, inGroupList, groupValue);
    }
  }
}

function rootOf(raw: unknown): { totalCount?: number; children: RawHit[] } {
  const root = ((raw as RawHit | null)?.['root'] ?? {}) as RawHit;
  const totalCount = (root['fields'] as RawHit | undefined)?.['totalCount'];
  return {
    ...(typeof totalCount === 'number' ? { totalCount } : {}),
    children: Array.isArray(root['children']) ? (root['children'] as RawHit[]) : [],
  };
}

const isGroupNode = (c: RawHit): boolean => {
  const id = String(c['id'] ?? '');
  return id.startsWith('group:') || id.startsWith('grouplist:');
};

/** The hits (flat or grouped) of an area search's Vespa answer. */
export function searchAnswerOf(
  raw: unknown,
  shaper: AnswerShaper,
): { totalCount?: number; hits: ClawHit[]; groups?: Array<{ value: string; count: number; hits: ClawHit[] }> } {
  const { totalCount, children } = rootOf(raw);
  const shape = (hits: RawHit[]) => hits.flatMap((h) => shaper.hit(h, SEARCH_ARRAY_ITEMS) ?? []);
  if (children.some(isGroupNode)) {
    const groups: RawGroup[] = [];
    extractGroups(children, groups);
    // A label is stored data too: one shaped like ciphertext would fail or be decrypted by the answer step.
    const labelled = groups.filter((g) => !g.value.startsWith('ENC:') && !g.value.startsWith('CC:'));
    return { hits: [], groups: labelled.map((g) => ({ value: g.value, count: g.count ?? g.hits.length, hits: shape(g.hits) })) };
  }
  return { ...(totalCount !== undefined ? { totalCount } : {}), hits: shape(children) };
}

/** A group value of a time bucket ("2024", "202403", "2024.0") as its numeric key; null if not numeric. */
const parseBucketKey = (value: string): number | null => {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? Math.trunc(n) : null;
};

/** The (key, count) buckets of a count query's Vespa answer, oldest first. */
export function bucketCountsOf(raw: unknown): Array<{ key: number; count: number }> {
  const groups: RawGroup[] = [];
  extractGroups(rootOf(raw).children, groups);
  const byKey = new Map<number, number>();
  for (const g of groups) {
    const key = parseBucketKey(g.value);
    if (key !== null) byKey.set(key, g.count ?? g.hits.length);
  }
  return [...byKey].map(([key, count]) => ({ key, count })).sort((a, b) => a.key - b.key);
}

/** The hits of a flat query's Vespa answer, shaped. */
export function flatHitsOf(raw: unknown, shaper: AnswerShaper, maxArrayItems: number): ClawHit[] {
  return rootOf(raw).children.flatMap((h) => shaper.hit(h, maxArrayItems) ?? []);
}

function tensorRecord(tensor: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  const cells = tensor && typeof tensor === 'object' && 'cells' in tensor ? (tensor as { cells: unknown }).cells : tensor;
  const put = (key: unknown, value: unknown) => {
    const n = Number(value);
    if (typeof key === 'string' && value !== null && value !== undefined && Number.isFinite(n)) out[key] = n;
  };
  if (Array.isArray(cells)) {
    for (const c of cells as Array<{ address?: { key?: unknown }; value?: unknown }>) put(c?.address?.key, c?.value);
  } else if (cells && typeof cells === 'object') {
    for (const [k, v] of Object.entries(cells)) put(k, v);
  }
  return out;
}

/** The profile of a `user` answer, name and email under the string policy; null when there is none. */
export function activityProfileOf(raw: unknown, policy: Omit<AnswerPolicy, 'source'>) {
  const fields = rootOf(raw).children[0]?.['fields'] as RawHit | undefined;
  if (!fields) return null;
  if (typeof fields['workspaceId'] === 'string' && fields['workspaceId'] !== policy.workspaceId) return null;
  const text = (name: 'name' | 'email'): { [k in typeof name]?: string } => {
    const v = fields[name];
    const kept = typeof v === 'string' && v ? guardString(name, v, { ...policy, source: 'user' }) : undefined;
    return kept ? { [name]: kept } : {};
  };
  const updated = fields['personalizationLastUpdated'];
  return {
    ...text('name'),
    ...text('email'),
    channelWeights: tensorRecord(fields['channelWeights']),
    userWeights: tensorRecord(fields['userWeights']),
    channelTimestamps: tensorRecord(fields['channelTimestamps']),
    userTimestamps: tensorRecord(fields['userTimestamps']),
    ...(typeof updated === 'number' && Number.isFinite(updated) ? { personalizationLastUpdated: updated } : {}),
  };
}

// ── Knowledge base answers ────────────────────────────────────────────────────
// guardString checks a text's shape (ciphertext, or plain where stored data is plain), then it is
// boxed: the response boundary opens it and the answer step re-encrypts it for Claw.

/** How many chunks claw_chunks holds: claw_best_chunks in file.sd is `top(3, chunk_scores)`. */
const CLAW_CHUNKS = 3;

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** A chunk's text under the policy: undefined when it may not go out, '' when there is none. */
const chunkText = (field: string, v: unknown, policy: AnswerPolicy): string | undefined =>
  typeof v === 'string' ? guardString(field, v, policy) : '';

/** A hit's chunk scores (chunk index -> bm25 of the query terms in that chunk), best first. */
function chunkScoresOf(fields: RawHit): Array<{ index: number; score: number }> {
  const features = (fields['matchfeatures'] ?? {}) as RawHit;
  return Object.entries(tensorRecord(features['chunk_scores']))
    .map(([key, score]) => ({ index: Number(key), score }))
    .filter((c) => Number.isInteger(c.index) && c.index >= 0)
    .sort((a, b) => b.score - a.score || a.index - b.index);
}

/**
 * claw_chunks are the best CLAW_CHUNKS chunks by chunk_scores, in document order and without their
 * indices. The best indices, sorted ascending, line up with them, which gives each its index and
 * puts them best first. When that cannot be done cleanly (no scores, a count mismatch, a tie at the
 * cut) they keep document order, with no index.
 */
function clawChunksOf(scores: Array<{ index: number; score: number }>, texts: string[]): Array<{ index?: number; text: string }> {
  const top = scores.slice(0, CLAW_CHUNKS);
  const tieAtCut = scores.length > CLAW_CHUNKS && scores[CLAW_CHUNKS - 1]!.score === scores[CLAW_CHUNKS]!.score;
  const ranked =
    top.length === texts.length && !tieAtCut
      ? [...top]
          .sort((a, b) => a.index - b.index)
          .map((s, i) => ({ ...s, text: texts[i]! }))
          .sort((a, b) => b.score - a.score || a.index - b.index)
          .map(({ index, text }): { index?: number; text: string } => ({ index, text }))
      : texts.map((text) => ({ text }));
  return ranked.filter((c) => c.text !== '');
}

/** kb-search's files, each with its best chunks, best first. */
export function kbSearchAnswerOf(raw: unknown, policy: AnswerPolicy) {
  const { totalCount, children } = rootOf(raw);
  const hits = children.flatMap((hit) => {
    const fields = (hit['fields'] ?? {}) as RawHit;
    const docId = fields['docId'];
    if (typeof docId !== 'string' || !docId) return [];
    // The YQL guard is the real check; a hit of another workspace is dropped all the same.
    if (typeof fields['workspaceId'] === 'string' && fields['workspaceId'] !== policy.workspaceId) return [];
    // A text that may not go out keeps its place as '' so the rest still line up with their indices.
    const texts = asList(fields['claw_chunks']).map((v) => chunkText('claw_chunks', v, policy) ?? '');
    const clId = fields['clId'];
    return [{
      docId,
      ...(typeof clId === 'string' && clId ? { collectionId: clId } : {}),
      relevance: typeof hit['relevance'] === 'number' ? hit['relevance'] : 0,
      chunks: clawChunksOf(chunkScoresOf(fields), texts).map((c) => ({ ...c, text: UnreadableString.make(c.text) })),
    }];
  });
  return { ...(totalCount !== undefined ? { totalCount } : {}), hits };
}

/** The one KB file a docId query answered, or null (none the caller can read, or another workspace's). */
function kbFileOf(raw: unknown, policy: AnswerPolicy): RawHit | null {
  const fields = rootOf(raw).children[0]?.['fields'] as RawHit | undefined;
  if (!fields) return null;
  if (typeof fields['workspaceId'] === 'string' && fields['workspaceId'] !== policy.workspaceId) return null;
  return fields;
}

/**
 * Each chunk's pages and labels from the file's chunk map. The gateway hashes the map, and the
 * encrypted summaries leave it out, so this is empty behind it: the kb-* tools read the pages from
 * the chunk text's `[Page N]` prefix instead.
 */
function chunkMapOf(fields: RawHit, policy: AnswerPolicy): Map<number, { pages?: number[]; labels?: string[] }> {
  const out = new Map<number, { pages?: number[]; labels?: string[] }>();
  for (const entry of asList(fields['chunks_map'])) {
    const m = (entry ?? {}) as RawHit;
    if (typeof m['chunk_index'] !== 'number') continue;
    const pages = asList(m['page_numbers']).filter((n): n is number => Number.isInteger(n));
    const labels = asList(m['block_labels']).flatMap((s) => (typeof s === 'string' ? (guardString('chunks_map', s, policy) ?? []) : []));
    out.set(m['chunk_index'], { ...(pages.length ? { pages } : {}), ...(labels.length ? { labels } : {}) });
  }
  return out;
}

/** kb-search-within-doc: the file's best-scoring chunks (at most `limit`), best first, from its whole body. */
export function kbDocSearchAnswerOf(raw: unknown, limit: number, policy: AnswerPolicy) {
  const fields = kbFileOf(raw, policy);
  if (!fields) return { hits: [] };
  const body = asList(fields['chunks_summary']);
  const map = chunkMapOf(fields, policy);
  const hits = chunkScoresOf(fields)
    .slice(0, limit)
    .flatMap(({ index, score }) => {
      const text = chunkText('chunks_summary', body[index], policy);
      return text ? [{ index, score, text: UnreadableString.make(text), ...map.get(index) }] : [];
    });
  return { totalChunks: body.length, hits };
}

/** kb-get-chunks: chunks start..start+limit-1 of the file's body, in order; null when the caller cannot read the file. */
export function kbChunksOf(raw: unknown, range: { start: number; limit: number }, policy: AnswerPolicy) {
  const fields = kbFileOf(raw, policy);
  if (!fields) return null;
  const body = asList(fields['chunks_summary']);
  const { start, limit } = range;
  if (body.length > 0 && start >= body.length) bad(`kb-get-chunks: start ${start} is past the end of the file (${body.length} chunks).`);
  const map = chunkMapOf(fields, policy);
  const window = body.slice(start, start + limit);
  const chunks = window.flatMap((v, i) => {
    const text = chunkText('chunks_summary', v, policy);
    return text === undefined ? [] : [{ index: start + i, text: UnreadableString.make(text), ...map.get(start + i) }];
  });
  return { totalChunks: body.length, start, end: start + window.length - 1, chunks };
}
