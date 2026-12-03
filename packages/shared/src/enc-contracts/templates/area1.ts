/**
 * Compose templates added for area 1 of the unreadable-db conversion (AI / LLM prompts). Each one:
 * `export const fooTemplate = defineComposeTemplate({ name: 'foo', inputs: z.object({ … }), build })`
 * and an entry `foo: fooTemplate` below; compose.ts registers them all (COMPOSE_TEMPLATES).
 *
 * A prompt part made from sealed text (a message's HTML stripped and cut, a JSON input holding
 * message bodies, a desk's prompt with the email filled in) is built here, next to the plaintext,
 * and comes back sealed: the backend sends it to the model as one whole message part.
 */
import { z } from 'zod';
import { defineComposeTemplate } from '../composeDefine.js';
import { unreadableString } from '../unreadable-string.js';
import { parseInitialMessageMd } from '../../utils/activityMetadataParser.js';
import { fillPriorityPrompt, formatSummaryPrompt, stripHtmlText } from '../../utils/llmPromptText.js';

type TextStep = 'trim' | 'stripHtml';

/** What is done to a sealed value's text before it is placed: in order, then cut to maxLength. */
const textStepsSchema = z.array(z.enum(['trim', 'stripHtml'])).optional();

const applySteps = (text: string, steps: readonly TextStep[] | undefined, maxLength: number | undefined): string => {
  let value = text;
  for (const step of steps ?? []) value = step === 'trim' ? value.trim() : stripHtmlText(value);
  return maxLength !== undefined ? value.slice(0, maxLength) : value;
};

/** One part of a joined text value: plain text, or a sealed value with its steps. */
const joinPartSchema = z.union([
  z.string(),
  z.object({ sealed: unreadableString().nullable(), steps: textStepsSchema, maxLength: z.number().int().positive().optional() }),
]);

/**
 * A JSON text (an LLM's user message, a classifier's state) holding sealed values: `skeleton`
 * is the plain JSON with null where each sealed value goes, `sealed` places each value (after
 * its steps) at its path; a value made of several parts (a message's text and its attachment
 * names) is `parts`, joined, then cut to `maxLength`. Printed with `indent` spaces, as
 * JSON.stringify(input, null, indent) did.
 */
export const area1SealedJsonTemplate = defineComposeTemplate({
  name: 'area1SealedJson',
  inputs: z.object({
    skeleton: z.unknown(),
    sealed: z.array(
      z.object({
        path: z.array(z.union([z.string(), z.number().int().nonnegative()])).min(1),
        value: unreadableString().nullable().optional(),
        parts: z.array(joinPartSchema).optional(),
        steps: textStepsSchema,
        maxLength: z.number().int().positive().optional(),
      }),
    ),
    indent: z.number().int().min(0).max(8).optional(),
  }),
  build: inputs => {
    const root = JSON.parse(JSON.stringify(inputs.skeleton ?? null)) as unknown;
    for (const leaf of inputs.sealed) {
      let node = root as Record<string | number, unknown> | null;
      for (const key of leaf.path.slice(0, -1)) {
        node = (node?.[key] ?? null) as Record<string | number, unknown> | null;
      }
      if (!node || typeof node !== 'object') throw new Error('area1SealedJson: path not in skeleton');
      const key = leaf.path[leaf.path.length - 1];
      if (leaf.parts) {
        const joined = leaf.parts
          .map(part =>
            typeof part === 'string'
              ? part
              : applySteps((part.sealed as unknown as string | null) ?? '', part.steps, part.maxLength),
          )
          .join('');
        node[key] = applySteps(joined, leaf.steps, leaf.maxLength);
        continue;
      }
      const text = (leaf.value as unknown as string | null | undefined) ?? null;
      node[key] = text === null ? null : applySteps(text, leaf.steps, leaf.maxLength);
    }
    return JSON.stringify(root, null, inputs.indent);
  },
});

/**
 * The summariser's user message (formatSummaryPrompt): the numbered messages with their HTML
 * stripped. A message's text is sealed (`content`) or plain (`plainContent`: an email, built
 * from unsealed fields).
 */
export const area1SummaryPromptTemplate = defineComposeTemplate({
  name: 'area1SummaryPrompt',
  inputs: z.object({
    summarizationType: z.enum(['thread', 'channel', 'searchMessage', 'recap', 'emailThread']),
    searchQuery: z.string().optional(),
    messages: z.array(
      z.object({
        authorName: z.string(),
        createdAtMs: z.number(),
        hasAttachment: z.boolean().optional(),
        content: unreadableString().nullable().optional(),
        plainContent: z.string().optional(),
      }),
    ),
  }),
  build: inputs =>
    formatSummaryPrompt(
      inputs.messages.map(message => ({
        authorName: message.authorName,
        createdAtMs: message.createdAtMs,
        hasAttachment: message.hasAttachment,
        content: (message.content as unknown as string | null | undefined) ?? message.plainContent ?? '',
      })),
      inputs.summarizationType,
      inputs.searchQuery,
    ),
});

/**
 * The email priority prompt with the email filled in (fillPriorityPrompt): the desk's sealed
 * prompt with its {subject}/{body} placeholders replaced, or the default prompt when it has no text.
 */
export const area1PriorityPromptTemplate = defineComposeTemplate({
  name: 'area1PriorityPrompt',
  inputs: z.object({
    customPrompt: unreadableString().nullable(),
    defaultPrompt: z.string(),
    subject: z.string(),
    body: z.string(),
  }),
  build: inputs =>
    fillPriorityPrompt(inputs.customPrompt as unknown as string | null, inputs.defaultPrompt, inputs.subject, inputs.body),
});

/**
 * A message's text as the proactivity policy reads it (services/proactivity/policy.ts): HTML to
 * plain text, then `clip` cuts it to `max` characters with an ellipsis, and `clean` also
 * collapses runs of quote marks and turns backticks into quotes (they point into XOR's state).
 */
export const area1ProactivityTextTemplate = defineComposeTemplate({
  name: 'area1ProactivityText',
  inputs: z.object({
    content: unreadableString(),
    form: z.enum(['clip', 'clean']),
    max: z.number().int().positive(),
  }),
  build: inputs => {
    const text = stripHtmlText(inputs.content as unknown as string);
    const clipped = text.length > inputs.max ? `${text.slice(0, inputs.max)}…` : text;
    return inputs.form === 'clip' ? clipped : clipped.replace(/"{3,}/g, '"').replace(/`/g, "'");
  },
});

/** Radar's thread card headline (radarFeedService threadPreviewOf): this many characters. */
const RADAR_THREAD_PREVIEW_CHARS = 200;
/** Tags the rich editor writes (radarFeedService EDITOR_HTML). */
const RADAR_EDITOR_HTML = /<\/?(p|div|span|br|ul|ol|li|a|strong|b|em|i|u|s|code|pre|blockquote|h[1-6]|img)\b[^>]*>/i;

/**
 * A Radar thread card's headline from the conversation's initial_message_md: a forwarded
 * `:::initialMessage` snapshot is unwrapped to its content, rich-editor HTML becomes one line of
 * text, cut to 200 characters. HTML to text is stripHtmlText here (the backend used html-to-text,
 * which shared does not have): links keep their label, images and custom emoji drop out.
 */
export const area1RadarThreadPreviewTemplate = defineComposeTemplate({
  name: 'area1RadarThreadPreview',
  inputs: z.object({ md: unreadableString() }),
  build: inputs => {
    const md = inputs.md as unknown as string;
    const source = md.trimStart().startsWith(':::initialMessage') ? parseInitialMessageMd(md)?.content || md : md;
    const isHtml = !source.trimStart().startsWith(':::initialMessage') && RADAR_EDITOR_HTML.test(source);
    const text = isHtml ? stripHtmlText(source.slice(0, RADAR_THREAD_PREVIEW_CHARS * 10)) : source;
    return text.slice(0, RADAR_THREAD_PREVIEW_CHARS);
  },
});

/**
 * A decision question quoting a candidate whose text holds sealed values (related context,
 * ticket duplicates): a chat thread's first `messages` (HTML stripped, empty ones dropped,
 * "Opening message:" / "Reply n:"), or else `lines` (each sealed part HTML stripped and, with
 * its own maxLength, cut with "..."; empty lines dropped). The text is clipped with "…" at
 * `maxChars` when given, fenced under `header` with runs of quote marks and backticks taken
 * out, then the question.
 */
export const area1QuotedCandidateQuestionTemplate = defineComposeTemplate({
  name: 'area1QuotedCandidateQuestion',
  inputs: z.object({
    header: z.string(),
    question: z.string(),
    maxChars: z.number().int().positive().optional(),
    messages: z.array(unreadableString()).optional(),
    lines: z.array(
      z.array(
        z.union([
          z.string(),
          z.object({ sealed: unreadableString(), maxLength: z.number().int().positive().optional() }),
        ]),
      ),
    ),
  }),
  build: inputs => {
    const sealedPart = (text: string, maxLength: number | undefined): string => {
      const plain = stripHtmlText(text);
      return maxLength !== undefined && plain.length > maxLength ? `${plain.slice(0, maxLength)}...` : plain;
    };
    const [opening, ...replies] = ((inputs.messages ?? []) as unknown as string[]).map(stripHtmlText).filter(Boolean);
    const text = opening
      ? [`Opening message: ${opening}`, ...replies.map((r, i) => `Reply ${i + 1}: ${r}`)].join('\n')
      : inputs.lines
          .map(line =>
            line
              .map(part => (typeof part === 'string' ? part : sealedPart(part.sealed as unknown as string, part.maxLength)))
              .join(''),
          )
          .filter(Boolean)
          .join('\n');
    const clipped = inputs.maxChars !== undefined && text.length > inputs.maxChars ? `${text.slice(0, inputs.maxChars)}…` : text;
    const quoted = clipped.replace(/"{3,}/g, '"').replace(/`/g, "'");
    return `${inputs.header}:\n"""\n${quoted}\n"""\n${inputs.question}`;
  },
});

/**
 * A sealed value made ready for a prompt (call AI): trimmed, control characters other than
 * newlines and tabs removed, cut to `maxLength` (with an ellipsis when `ellipsis`).
 */
export const area1PromptTextTemplate = defineComposeTemplate({
  name: 'area1PromptText',
  inputs: z.object({
    text: unreadableString(),
    trim: z.boolean().optional(),
    stripControl: z.boolean().optional(),
    maxLength: z.number().int().positive().optional(),
    ellipsis: z.boolean().optional(),
  }),
  build: inputs => {
    let text = inputs.text as unknown as string;
    if (inputs.trim) text = text.trim();
    // eslint-disable-next-line no-control-regex
    if (inputs.stripControl) text = text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
    if (inputs.maxLength !== undefined && text.length > inputs.maxLength) {
      text = `${text.slice(0, inputs.maxLength)}${inputs.ellipsis ? '…' : ''}`;
    }
    return text;
  },
});

export const AREA_1_TEMPLATES = {
  area1QuotedCandidateQuestion: area1QuotedCandidateQuestionTemplate,
  area1RadarThreadPreview: area1RadarThreadPreviewTemplate,
  area1SealedJson: area1SealedJsonTemplate,
  area1SummaryPrompt: area1SummaryPromptTemplate,
  area1PriorityPrompt: area1PriorityPromptTemplate,
  area1ProactivityText: area1ProactivityTextTemplate,
  area1PromptText: area1PromptTextTemplate,
} as const;
