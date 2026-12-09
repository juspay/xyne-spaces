import { z } from 'zod';
import { defineIngestParser, type IngestFact, type IngestRecord } from '@xyne/spec';
import { textHash } from '../../extract.js';
import { adfMediaRefs, adfMentions, adfToText } from './adf.js';
import {
  jiraUserView,
  meaningfulCustomFieldValues,
  previewCustomFieldValue,
  readableCustomValue,
  summarizeCustomFieldValue,
  type JiraCustomFieldKind,
} from './fields.js';

/** Value names of a `jiraIssues` record. */
export const jiraIssueValue = {
  summary: 'summary',
  descriptionText: 'descriptionText',
  descriptionAdf: 'descriptionAdf',
  attachmentFilename: (attachmentId: string) => `attachment.${attachmentId}.filename`,
  customField: (fieldId: string) => `field.${fieldId}`,
  customFieldPreview: (fieldId: string) => `fieldPreview.${fieldId}`,
} as const;

const FACT_TEXT_MAX = 512;
const short = (value: unknown): string | null => (typeof value === 'string' && [...value].length <= FACT_TEXT_MAX ? value : null);
const clip = (value: string): string => [...value].slice(0, FACT_TEXT_MAX).join('');
const named = (value: unknown, keys: readonly string[]): IngestFact => {
  if (!value || typeof value !== 'object') return null;
  const source = value as Record<string, unknown>;
  const out: Record<string, IngestFact> = {};
  for (const key of keys) {
    const kept = typeof source[key] === 'boolean' || typeof source[key] === 'number' ? (source[key] as boolean | number) : short(source[key]);
    if (kept !== null) out[key] = kept;
  }
  return out;
};
const issueRef = (value: unknown): IngestFact => named(value, ['id', 'key']);

/** A field the egress proxy sealed `as: "json"` opens to its JSON text; read directly, it is the value. */
const opened = (value: unknown): any => {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

const contextSchema = z.object({
  /** Custom fields to read, by id, with how (`jiraCustomFieldKinds` of the field definitions); others are dropped. */
  customFields: z.record(z.string(), z.enum(['readable', 'text', 'epicLink'])).default({}),
});

export type JiraIssuesContext = z.input<typeof contextSchema>;

/**
 * One Jira issue as the importer reads it (text custom fields need `setTextHashKey`, as the
 * `textHash` fact does): `facts` hold `{ id, key, fields }` with `fields` the
 * readable view of the issue in Jira's own shape (status, priority, type, people, labels, dates,
 * parent, links, subtasks, the comment count, each attachment without its name, and the custom
 * fields of `customFields`), so code that reads `issue.fields.status.name` keeps working.
 * `facts.description` has the description's mentions (to resolve) and embedded files;
 * `facts.customFields` each custom field's summary, and a readable one's values.
 *
 * `values`: the summary (`tickets.title`), the description as text (`tickets.description`) and as
 * ADF JSON (rendered once its mentions are resolved), each attachment's file name, and each text
 * custom field (`form_entity_values.textValue`) with its preview rendering.
 */
function issueRecord(issue: any, kinds: Record<string, JiraCustomFieldKind>): IngestRecord | null {
  if (!issue || typeof issue !== 'object' || typeof issue.id !== 'string' || typeof issue.key !== 'string') return null;
  const fields = (opened(issue.fields) ?? {}) as Record<string, any>;
  const values: Record<string, string> = {};
  const columns: Record<string, string> = {};

  const summary = typeof fields.summary === 'string' ? fields.summary : '';
  if (summary) {
    values[jiraIssueValue.summary] = summary;
    columns[jiraIssueValue.summary] = 'tickets.title';
  }
  const description = fields.description ?? null;
  if (description) {
    const text = adfToText(description).trim();
    if (text) {
      values[jiraIssueValue.descriptionText] = text;
      columns[jiraIssueValue.descriptionText] = 'tickets.description';
    }
    values[jiraIssueValue.descriptionAdf] = JSON.stringify(description);
  }

  const attachments: IngestFact[] = [];
  for (const attachment of Array.isArray(fields.attachment) ? fields.attachment : []) {
    if (!attachment || typeof attachment.id !== 'string') continue;
    attachments.push({
      ...(named(attachment, ['id', 'mimeType', 'size', 'created', 'content']) as Record<string, IngestFact>),
      author: jiraUserView(attachment.author),
    });
    if (typeof attachment.filename === 'string') {
      values[jiraIssueValue.attachmentFilename(attachment.id)] = attachment.filename;
      columns[jiraIssueValue.attachmentFilename(attachment.id)] = 'message_attachments.originalFilename';
    }
  }

  const view: Record<string, IngestFact> = {
    status: fields.status ? { ...(named(fields.status, ['id', 'name']) as Record<string, IngestFact>), statusCategory: named(fields.status.statusCategory, ['key', 'name']) } : null,
    priority: named(fields.priority, ['id', 'name']),
    issuetype: named(fields.issuetype, ['id', 'name', 'subtask']),
    labels: Array.isArray(fields.labels) ? fields.labels.map(short).filter((label: string | null): label is string => label !== null) : [],
    created: short(fields.created),
    updated: short(fields.updated),
    duedate: short(fields.duedate),
    resolutiondate: short(fields.resolutiondate),
    parent: fields.parent ? { ...(issueRef(fields.parent) as Record<string, IngestFact>), fields: { issuetype: named(fields.parent.fields?.issuetype, ['id', 'name']) } } : null,
    reporter: jiraUserView(fields.reporter),
    creator: jiraUserView(fields.creator),
    assignee: jiraUserView(fields.assignee),
    attachment: attachments,
    subtasks: Array.isArray(fields.subtasks) ? fields.subtasks.map(issueRef) : [],
    issuelinks: Array.isArray(fields.issuelinks)
      ? fields.issuelinks.map((link: any) => ({
          ...(named(link, ['id']) as Record<string, IngestFact>),
          type: named(link?.type, ['id', 'name', 'inward', 'outward']),
          ...(link?.inwardIssue ? { inwardIssue: issueRef(link.inwardIssue) } : {}),
          ...(link?.outwardIssue ? { outwardIssue: issueRef(link.outwardIssue) } : {}),
        }))
      : [],
    comment: { total: typeof fields.comment?.total === 'number' ? fields.comment.total : 0 },
  };

  const customFields: Record<string, IngestFact> = {};
  for (const [fieldId, kind] of Object.entries(kinds)) {
    if (!(fieldId in fields)) continue;
    const raw = fields[fieldId];
    const summary = summarizeCustomFieldValue(raw);
    if (kind === 'text') {
      // Stored as a STRING form value is: trimmed, with its textHash. A value that is only a
      // number or a boolean is no one's text: it stays readable, for a NUMBER or BOOLEAN field.
      const text = meaningfulCustomFieldValues(raw).join(', ').trim();
      customFields[fieldId] = {
        kind,
        summary,
        textHash: text ? textHash(text) : null,
        scalar: text && (summary.importNumeric || summary.importBoolean) ? text : null,
      };
      if (text) {
        values[jiraIssueValue.customField(fieldId)] = text;
        columns[jiraIssueValue.customField(fieldId)] = 'form_entity_values.textValue';
      }
      if (summary.present && !summary.previewEmpty && !summary.previewOpaque) {
        values[jiraIssueValue.customFieldPreview(fieldId)] = previewCustomFieldValue(raw);
      }
      continue;
    }
    if (kind === 'epicLink') {
      view[fieldId] = typeof raw === 'string' ? short(raw.trim()) : null;
      customFields[fieldId] = { kind, summary };
      continue;
    }
    const value = readableCustomValue(raw);
    view[fieldId] = value === undefined ? null : value;
    customFields[fieldId] = {
      kind,
      summary,
      meaningful: meaningfulCustomFieldValues(raw).map(clip),
      preview: clip(previewCustomFieldValue(raw)),
    };
  }

  return {
    facts: {
      id: issue.id,
      key: issue.key,
      fields: view,
      description: {
        present: Boolean(description),
        mentions: description ? adfMentions(description).map(m => named(m, ['id', 'text', 'displayName'])) : [],
        mediaRefs: description ? (adfMediaRefs(description) as unknown as IngestFact[]) : [],
      },
      customFields,
    },
    values,
    columns,
  };
}

/**
 * A page of Jira issues (`POST /rest/api/3/search/jql`, `GET /rest/agile/1.0/board/{id}/issue`,
 * or a single `GET /rest/api/3/issue/{key}`): one record per issue, in order. The page's paging
 * fields stay readable in the answer itself, so they are not repeated here.
 */
export const jiraIssuesParser = defineIngestParser({
  name: 'jiraIssues',
  context: contextSchema,
  parse: (input, context) => {
    const answer = (input ?? {}) as Record<string, any>;
    const issues: unknown[] = Array.isArray(answer.issues) ? answer.issues : answer.id && answer.key ? [answer] : [];
    return { items: issues.map(issue => issueRecord(issue, context.customFields)).filter((r): r is IngestRecord => r !== null) };
  },
});
