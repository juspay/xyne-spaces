import type { IngestFact } from '@xyne/spec';

/** A Jira field definition (`/rest/api/3/field`), as far as classifying a custom field needs it. */
export type JiraFieldDefinitionLike = {
  id: string;
  name?: string;
  schema?: { type?: string; items?: string; custom?: string };
};

/**
 * How an import reads a custom field's value:
 * - `readable`: ids, people, options, numbers, dates, sprints: metadata, readable as native form
 *   options and people are; only the keys that name things (see `readableCustomValue`) are kept;
 * - `text`: what a person typed (text and unknown fields): stored in `form_entity_values.textValue`,
 *   which the backend cannot read, so it comes back as a value, never a fact;
 * - `epicLink`: the parent epic's issue key.
 */
export type JiraCustomFieldKind = 'readable' | 'text' | 'epicLink';

const normalize = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '');

const READABLE_SCHEMA_TYPES = new Set([
  'number',
  'date',
  'datetime',
  'option',
  'option-with-child',
  'user',
  'group',
  'boolean',
  'priority',
  'issuetype',
  'status',
  'version',
  'project',
  'component',
  'securitylevel',
  'resolution',
]);

export function isJiraEpicLinkField(definition: JiraFieldDefinitionLike): boolean {
  const name = normalize(definition.name || '');
  return (
    name === 'epiclink' ||
    name === 'epic_link' ||
    name === 'epiclinkdeprecated' ||
    normalize(definition.schema?.custom || '').includes('epiclink')
  );
}

export function jiraCustomFieldKind(definition: JiraFieldDefinitionLike): JiraCustomFieldKind {
  if (isJiraEpicLinkField(definition)) return 'epicLink';
  const type = definition.schema?.type;
  if (!type || type === 'string' || type === 'any') return 'text';
  if (type === 'array' || READABLE_SCHEMA_TYPES.has(type)) return 'readable';
  return 'text';
}

/** What `jiraIssues` reads of each custom field: its kind, by field id (others are dropped). */
export function jiraCustomFieldKinds(definitions: readonly JiraFieldDefinitionLike[]): Record<string, JiraCustomFieldKind> {
  const kinds: Record<string, JiraCustomFieldKind> = {};
  for (const definition of definitions) {
    if (definition.id.startsWith('customfield_')) kinds[definition.id] = jiraCustomFieldKind(definition);
  }
  return kinds;
}

const FACT_TEXT_MAX = 512;
const NAMING_KEYS = ['accountId', 'displayName', 'emailAddress', 'name', 'value', 'label', 'key', 'id', 'active', 'accountType'] as const;

const short = (value: unknown): string | undefined =>
  typeof value === 'string' && [...value].length <= FACT_TEXT_MAX ? value : undefined;

/**
 * A `readable` custom field's value with only what names things kept (`NAMING_KEYS`, an option's
 * `child`), so free text that rides along (a sprint's goal, an option's description) never
 * becomes a fact. Strings longer than a fact may be are dropped.
 */
export function readableCustomValue(value: unknown, depth = 0): IngestFact | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') return short(value);
  if (depth >= 3) return undefined;
  if (Array.isArray(value)) {
    return value.map(item => readableCustomValue(item, depth + 1)).filter((item): item is IngestFact => item !== undefined);
  }
  if (typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, IngestFact> = {};
    for (const key of NAMING_KEYS) {
      const kept = readableCustomValue(source[key], depth + 1);
      if (kept !== undefined && kept !== null) out[key] = kept;
    }
    if (source.child && typeof source.child === 'object') {
      const child = readableCustomValue(source.child, depth + 1);
      if (child && typeof child === 'object') out.child = child;
    }
    return out;
  }
  return undefined;
}

/** A Jira user as the importer resolves people: who, never anything they wrote. */
export function jiraUserView(user: unknown): IngestFact {
  if (!user || typeof user !== 'object') return null;
  const u = user as Record<string, unknown>;
  const view: Record<string, IngestFact> = {};
  for (const key of ['accountId', 'displayName', 'emailAddress', 'accountType'] as const) {
    const value = short(u[key]);
    if (value !== undefined) view[key] = value;
  }
  if (typeof u.active === 'boolean') view.active = u.active;
  return view;
}

/**
 * Jira's time-in-status encoding (`1_*:*1_*:*1234_*|*3_*:*…`): a digit then `_*:`, and `|*_`
 * further on the same line. Scanned once with indexOf, not a regex: the value is the source's
 * text, and an unanchored `\d+_\*:.*` re-scans the line from every digit (js/polynomial-redos).
 */
const hasTimeInStatusEncoding = (text: string): boolean =>
  text.split('\n').some(line => {
    for (let at = line.indexOf('_*:'); at !== -1; at = line.indexOf('_*:', at + 1)) {
      const before = line.charCodeAt(at - 1);
      if (before >= 48 && before <= 57) return line.includes('|*_', at + 3);
    }
    return false;
  });

/** An opaque Jira encoding (a map dump, cached JSON, a PR summary, time-in-status), not a value a person reads. */
export const isOpaqueImportString = (value: string): boolean => {
  const trimmed = value.trim();
  if (!trimmed) return true;
  return (
    /\{[a-z]+=/.test(trimmed) ||
    trimmed.includes('json={"cachedValue"') ||
    trimmed.includes('dataType=pullrequest') ||
    hasTimeInStatusEncoding(trimmed)
  );
};

// Jira Automation "smart values" (`{{reporter.emailAddress}}`) are literal placeholders: not meaningful.
export const isSmartValuePlaceholder = (value: string): boolean => /\{\{[^{}]+\}\}/.test(value.trim());

/**
 * The importer's reading of a custom field value: the meaningful strings in it (a person's name,
 * an option, a number, an issue key), skipping opaque Jira encodings and automation placeholders.
 */
export function meaningfulCustomFieldValues(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed && !isOpaqueImportString(trimmed) && !isSmartValuePlaceholder(trimmed) ? [trimmed] : [];
  }
  if (typeof value === 'number' || typeof value === 'boolean') return [String(value)];
  if (Array.isArray(value)) return [...new Set(value.flatMap(item => meaningfulCustomFieldValues(item)).filter(Boolean))];
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const direct = [obj.displayName, obj.name, obj.value, obj.label]
      .filter((candidate): candidate is string => typeof candidate === 'string')
      .map(candidate => candidate.trim())
      .filter(candidate => candidate && !isOpaqueImportString(candidate) && !isSmartValuePlaceholder(candidate));
    if (direct.length > 0) return [...new Set(direct)];
    if (typeof obj.key === 'string' && /^[A-Z][A-Z0-9_]+-\d+$/.test(obj.key.trim())) return [obj.key.trim()];
  }
  return [];
}

const isOpaquePreviewString = (value: string): boolean => {
  const trimmed = value.trim();
  if (!trimmed) return true;
  return /\{[a-z]+=/.test(trimmed) || trimmed.includes('json={"cachedValue"') || trimmed.includes('summary={') || trimmed.includes('dataType=');
};

/** The preview's one-line rendering of a custom field value. */
export function previewCustomFieldValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(item => previewCustomFieldValue(item)).filter(Boolean).join(', ');
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.displayName === 'string') return obj.displayName;
    if (typeof obj.name === 'string') return obj.name;
    if (typeof obj.value === 'string') return obj.value;
    if (typeof obj.key === 'string') return obj.key;
    if (typeof obj.id === 'string') return obj.id;
    return JSON.stringify(obj);
  }
  return String(value);
}

const NUMERIC = /^-?\d+(\.\d+)?$/;

/**
 * What the preview and the importer need of one custom field value without reading it: whether
 * it is set, how it reads for type inference (boolean-like, numeric), and whether the preview
 * would show it (`previewOpaque`). Computed next to the plaintext, for every kind.
 */
export type CustomFieldSummary = {
  present: boolean;
  /** The importer's sample (`meaningfulCustomFieldValues` joined) is `true` / `false`. */
  importBoolean: boolean;
  importNumeric: boolean;
  importEmpty: boolean;
  /** The preview's sample (`previewCustomFieldValue`). */
  previewBoolean: boolean;
  previewNumeric: boolean;
  previewEmpty: boolean;
  previewOpaque: boolean;
};

export function summarizeCustomFieldValue(value: unknown): CustomFieldSummary {
  const present = !(
    value === null ||
    value === undefined ||
    (Array.isArray(value) && value.length === 0) ||
    (typeof value === 'string' && value.trim() === '')
  );
  const importSample = meaningfulCustomFieldValues(value).join(', ');
  const previewSample = present ? previewCustomFieldValue(value) : '';
  return {
    present,
    importBoolean: importSample === 'true' || importSample === 'false',
    importNumeric: NUMERIC.test(importSample),
    importEmpty: importSample === '',
    previewBoolean: previewSample === 'true' || previewSample === 'false',
    previewNumeric: NUMERIC.test(previewSample),
    previewEmpty: previewSample === '',
    previewOpaque: previewSample !== '' && isOpaquePreviewString(previewSample),
  };
}
