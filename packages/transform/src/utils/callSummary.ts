// The call summary's text post-processing, moved from the backend (callDocumentService,
// recordingSummaryMarkedItems) so the transformer can run it on a reply the backend never sees.

const MARKED_ITEM_ANNOTATIONS = {
  action: '[xyne-action]',
  decision: '[xyne-decision]',
} as const;

// Matched against a trimmed line. `\s+(\S.*)` splits one way only, so the reply's text cannot make them backtrack.
const MARKED_ITEM_LINE_RE = /^[-*+]\s+\[xyne-(action|decision)\]\s+(\S.*)$/;
const SUMMARY_HEADING_RE = /^#{1,6}\s+(\S.*)$/;
const SUMMARY_BULLET_RE = /^[-*+]\s+(\S.*)$/;
const CITATION_TOKEN_RE = /\[clf-(\d+)\]/g;
const COMPLETE_ANNOTATION_RE = /\[xyne-(?:action|decision)\]\s*/g;
const MAX_MARKED_ITEMS = 15;

export interface RecordingSummaryMarkedItem {
  type: 'decision' | 'action';
  text: string;
  timestampSeconds: number;
}

interface TimestampedSegment {
  timestamp: string;
}

function isUserMarkedMoment(item: unknown): item is Record<string, unknown> {
  return (
    !!item &&
    typeof item === 'object' &&
    !Array.isArray(item) &&
    (item as Record<string, unknown>).type === 'moment'
  );
}

function markedItemTimestamp(item: unknown): number {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return 0;
  const timestamp = (item as Record<string, unknown>).timestampSeconds;
  return typeof timestamp === 'number' ? timestamp : 0;
}

function timestampToSeconds(timestamp: string): number | null {
  const match = timestamp.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/);
  if (!match) return null;

  const hours = match[1] ? Number.parseInt(match[1], 10) : 0;
  const minutes = Number.parseInt(match[2], 10);
  const seconds = Number.parseInt(match[3], 10);
  if (minutes > 59 || seconds > 59) return null;

  return hours * 3600 + minutes * 60 + seconds;
}

function removeCitationTokens(value: string): string {
  return value
    .replace(CITATION_TOKEN_RE, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function markedItemTypeFromHeading(heading: string): RecordingSummaryMarkedItem['type'] | null {
  const hasActionItems = /\baction\s+items?\b/i.test(heading);
  const hasDecisions = /\bdecisions?\b/i.test(heading);
  if (hasActionItems === hasDecisions) return null;
  return hasActionItems ? 'action' : 'decision';
}

/**
 * Remove the private LLM annotations before summary Markdown reaches the
 * canvas. The partial-marker branch also handles an in-flight streaming delta
 * that ends halfway through an annotation.
 */
export function stripRecordingSummaryMarkedItemAnnotations(markdown: string): string {
  return markdown
    .split('\n')
    .map((line) => {
      const withoutCompleteAnnotations = line.replace(COMPLETE_ANNOTATION_RE, '');
      const bulletMatch = withoutCompleteAnnotations.match(/^(\s*[-*+]\s+)(.*)$/);
      if (!bulletMatch) return withoutCompleteAnnotations;

      const [, bulletPrefix, content] = bulletMatch;
      const candidate = content.trimStart();
      const isPartialAnnotation = Object.values(MARKED_ITEM_ANNOTATIONS).some(
        annotation => candidate.length > 0 && annotation.startsWith(candidate),
      );
      return isPartialAnnotation ? bulletPrefix : withoutCompleteAnnotations;
    })
    .join('\n');
}

/**
 * Build timeline items from the exact action/decision bullets produced by the
 * detailed-summary call. The first valid citation on a bullet is resolved via
 * the deterministic transcript segment map, so timestamps are never guessed.
 */
export function extractMarkedItemsFromRecordingSummary(
  markdown: string,
  segments: ReadonlyMap<number, TimestampedSegment>,
): RecordingSummaryMarkedItem[] {
  const items: RecordingSummaryMarkedItem[] = [];
  let sectionType: RecordingSummaryMarkedItem['type'] | null = null;

  for (const rawLine of markdown.split('\n')) {
    if (items.length >= MAX_MARKED_ITEMS) break;
    const line = rawLine.trim();

    const heading = line.match(SUMMARY_HEADING_RE);
    if (heading) {
      sectionType = markedItemTypeFromHeading(heading[1]);
      continue;
    }

    const markedLine = line.match(MARKED_ITEM_LINE_RE);
    const ordinaryBullet = sectionType ? line.match(SUMMARY_BULLET_RE) : null;
    if (!markedLine && !ordinaryBullet) continue;

    const type = markedLine?.[1] ?? sectionType;
    const annotatedText = markedLine?.[2] ?? ordinaryBullet?.[1];
    if (!type || !annotatedText) continue;
    const citationMatches = annotatedText.matchAll(CITATION_TOKEN_RE);
    let timestampSeconds: number | null = null;
    for (const citationMatch of citationMatches) {
      const segmentNumber = Number.parseInt(citationMatch[1], 10);
      const segment = segments.get(segmentNumber);
      if (!segment) continue;

      timestampSeconds = timestampToSeconds(segment.timestamp);
      if (timestampSeconds !== null) break;
    }

    const text = removeCitationTokens(annotatedText);
    if (!text || timestampSeconds === null) continue;

    items.push({
      type: type === 'action' ? 'action' : 'decision',
      text,
      timestampSeconds,
    });
  }

  return items;
}

/** Replace generated items while retaining moments explicitly marked by the user. */
export function mergeRecordingSummaryMarkedItems(
  existingMarkedItems: unknown,
  generatedMarkedItems: readonly unknown[],
): unknown[] {
  const existingMoments = Array.isArray(existingMarkedItems)
    ? existingMarkedItems.filter(isUserMarkedMoment)
    : [];
  const merged: unknown[] = [...existingMoments, ...generatedMarkedItems];
  merged.sort((left, right) => markedItemTimestamp(left) - markedItemTimestamp(right));
  return merged;
}

/**
 * Some legacy custom-template prompts cause the model to copy the template
 * prompt-generation response shape and return { "systemPrompt": "..." }.
 * Accept that response defensively, but keep ordinary Markdown untouched.
 */
export function normalizeDetailedSummaryMarkdown(content: string): string {
  const trimmed = content.trim();
  const fenced = trimmed.length >= 6 && trimmed.startsWith('```') && trimmed.endsWith('```');
  const fencedJson = fenced ? trimmed.slice(3, -3).replace(/^json/i, '').trim() : undefined;
  const candidate = fencedJson ?? trimmed;

  try {
    const parsed: unknown = JSON.parse(candidate);
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      typeof (parsed as Record<string, unknown>).systemPrompt === 'string'
    ) {
      return ((parsed as Record<string, unknown>).systemPrompt as string).trim();
    }
  } catch {
    // Normal Markdown is not JSON and should pass through unchanged.
  }

  return content;
}

const MAX_CITATION_SNIPPET = 300;

export interface CallSummarySegment {
  n: number;
  timestamp: string;
  speaker: string;
  speakerId: string;
  snippet: string;
}

export interface CallSummaryParticipant {
  userId: string;
  username: string;
  userEmail: string;
  userPicture: string;
}

/**
 * An inline node as BlockNote's markdown parser reads it back: the editor's default parse rule
 * for a custom inline spec (`data-inline-content-type`, one `data-<prop>` per prop). Values are
 * entity-encoded so no markdown syntax (`|` in a table, `*`, `[`) can split the tag.
 */
function inlineNode(type: string, props: Record<string, string>): string {
  const attrs = Object.entries(props)
    .map(([name, value]) => {
      const encoded = value.replace(/[&"<>|*_~`[\]\\#\n\r]/g, c => `&#${c.charCodeAt(0)};`);
      return ` data-${name.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()}="${encoded}"`;
    })
    .join('');
  return `<span data-inline-content-type="${type}"${attrs}></span>`;
}

function citationNode(callId: string, segs: CallSummarySegment[]): string {
  const first = segs[0]!;
  return inlineNode('citation', {
    callId,
    segment: String(first.n),
    timestamp: first.timestamp,
    speaker: first.speaker,
    speakerId: first.speakerId,
    snippet: first.snippet.slice(0, MAX_CITATION_SNIPPET),
    segments: JSON.stringify(
      segs.map(s => ({ n: s.n, timestamp: s.timestamp, speaker: s.speaker, speakerId: s.speakerId, snippet: s.snippet.slice(0, MAX_CITATION_SNIPPET) })),
    ),
  });
}

/**
 * `[clf-<n>]` tokens as citation chips, as the backend's expandCitations did on each text run:
 * a run of tokens separated only by whitespace is one chip (known segments only) that hugs the
 * preceding word; a run of unknown tokens goes, with the space around it normalized.
 */
function expandCitations(text: string, callId: string, segments: Map<number, CallSummarySegment>): string {
  const matches = [...text.matchAll(/\[clf-(\d+)\]/g)].map(m => ({ index: m.index!, end: m.index! + m[0].length, n: Number(m[1]) }));
  let out = '';
  let last = 0;
  let i = 0;
  while (i < matches.length) {
    let j = i;
    while (j + 1 < matches.length && /^\s*$/.test(text.slice(matches[j]!.end, matches[j + 1]!.index))) j += 1;
    const groupEnd = matches[j]!.end;
    let pre = text.slice(last, matches[i]!.index);
    const segs = matches.slice(i, j + 1).flatMap(m => segments.get(m.n) ?? []);
    if (pre.endsWith(' ')) {
      pre = pre.slice(0, -1);
      last = groupEnd;
    } else {
      last = segs.length === 0 && text[groupEnd] === ' ' ? groupEnd + 1 : groupEnd;
    }
    out += pre + (segs.length > 0 ? citationNode(callId, segs) : '');
    i = j + 1;
  }
  return out + text.slice(last);
}

/** `@Name` of a participant as a mention chip, longest name first and case-insensitive, as parseTextWithMentions did. */
function expandMentions(text: string, participants: Map<string, CallSummaryParticipant>, mentioned: Set<string>): string {
  if (participants.size === 0) return text;
  const names = [...participants.keys()].sort((a, b) => b.length - a.length).map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return text.replace(new RegExp(`@(?:${names.join('|')})`, 'gi'), match => {
    const p = participants.get(match.slice(1).toLowerCase());
    if (!p) return match;
    mentioned.add(p.userId);
    return inlineNode('mention', { userId: p.userId, username: p.username, userEmail: p.userEmail, userPicture: p.userPicture });
  });
}

export interface CallSummaryInputs {
  /** The LLM's reply; set by the encryption service, never by the backend. */
  reply: string;
  callId: string;
  segments: CallSummarySegment[];
  participants: CallSummaryParticipant[];
}

export interface CallSummaryOutput {
  /** The canvas markdown: annotations stripped, citations and mentions as inline chips. */
  markdown: string;
  /** Plain metadata for the backend. */
  facts: { mentions: string[] };
  /** Every section's; a template that switches Decisions or Action Items off filters by `type`. */
  markedItems: RecordingSummaryMarkedItem[];
}

/** The detailed-summary canvas from the LLM reply, as callDocumentService built it from plaintext. */
export function buildCallSummary(inputs: CallSummaryInputs): CallSummaryOutput {
  const annotated = normalizeDetailedSummaryMarkdown(inputs.reply);
  const segments = new Map(inputs.segments.map(s => [s.n, s]));
  const participants = new Map(inputs.participants.map(p => [p.username.toLowerCase(), p]));
  const mentioned = new Set<string>();
  // Link syntax is left alone: a chip inside a URL would break the link.
  const markdown = stripRecordingSummaryMarkedItemAnnotations(annotated)
    .split(/(\[[^\]\n]*\]\([^)\n]*\))/)
    .map((part, i) => (i % 2 ? part : expandCitations(expandMentions(part, participants, mentioned), inputs.callId, segments)))
    .join('');
  return { markdown, facts: { mentions: [...mentioned] }, markedItems: extractMarkedItemsFromRecordingSummary(annotated, segments) };
}
