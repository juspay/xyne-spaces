import type { BlockNoteInlineContent } from '@/types/blockNoteTypes';
import type { SealedTranscriptInput } from './callLlmRetry';

// ── Call-summary citations ───────────────────────────────────────────────────
// Mirrors xyne-claw's `clf-` pattern: the summariser LLM emits a compact inline
// token `[clf-<n>]` after a claim (never a link), where <n> is the transcript
// SEGMENT number shown in the numbered transcript we feed it. Each token is
// mapped to a self-contained BlockNote `citation` inline node whose props carry
// the segment's metadata, so a citation survives canvas regeneration and the
// frontend chip can open the transcript at that moment.
const CITATION_TOKEN_RE = /\[clf-(\d+)\]/g;
export const MAX_CITATION_SNIPPET = 300;

export interface CitationSegment {
  n: number;
  timestamp: string; // "MM:SS" or "HH:MM:SS"
  speaker: string;
  speakerId?: string; // resolved participant userId (best-effort) → real avatar on the chip
  text: string;
}
export interface CitationContext {
  callId: string;
  segments: Map<number, CitationSegment>;
  /**
   * A sealed transcript: the backend has no segments, only how many entries there are. A
   * `[clf-n]` with 1 <= n <= this becomes a chip carrying the segment number alone; the viewer's
   * browser fills in its speaker, time and text from the transcript it opens.
   */
  sealedSegmentLimit?: number;
}

/**
 * A call whose transcript is sealed (python-agent transcription/sealed.py). Prompts carry
 * sealedTranscriptPlaceholder / sealedTranscriptNumberedPlaceholder (with the run's nonce), which the encryption
 * service fills in on the gateway; the backend reads only the reply.
 */
export interface SealedSummaryInput {
  workspaceId: string;
  transcript: SealedTranscriptInput;
  /**
   * The bound for segment numbers the model may cite: the header's segmentCount (segments are
   * numbered after same-speaker consolidation, so fewer than entries), or its entryCount for an
   * object written before segmentCount existed.
   */
  segmentCount: number;
}

/** A chip for segment `n` of a sealed transcript: the number only. */
export function sealedCitationSegment(citationCtx: CitationContext | undefined, n: number): CitationSegment | undefined {
  const limit = citationCtx?.sealedSegmentLimit;
  if (!limit || !Number.isInteger(n) || n < 1 || n > limit) return undefined;
  return { n, timestamp: '', speaker: '', text: '' };
}

// The "[MM:SS]" (or "[H:MM:SS]") that starts a formatted transcript line.
const TRANSCRIPT_TIMESTAMP_RE = /^\[(\d{1,2}:\d{2}(?::\d{2})?)\]/;

/**
 * One formatted transcript line, "[MM:SS] Speaker: text": the speaker runs to the first colon.
 * Parsed by hand rather than by one regex, whose `\s*(.+?):\s*` backtracks polynomially.
 */
function parseTranscriptLine(line: string): [timestamp: string, speaker: string, text: string] | null {
  const stamp = TRANSCRIPT_TIMESTAMP_RE.exec(line);
  if (!stamp) return null;
  const rest = line.slice(stamp[0].length).trimStart();
  const colon = rest.indexOf(':', 1);
  if (colon < 0) return null;
  return [stamp[1]!, rest.slice(0, colon), rest.slice(colon + 1).trimStart()];
}

/**
 * Parse a formatted transcript ("[MM:SS] Speaker: text" lines) into numbered
 * segments AND produce a copy with each line prefixed by its segment number
 * (`[12] [03:24] Alice: …`) for the LLM to cite. Deterministic, so numbering for
 * the prompt and building the citation map from the SAME transcript string always
 * agree on segment ids. Non-matching lines pass through and are not numbered.
 */
export function numberTranscriptSegments(formatted: string): { numbered: string; segments: CitationSegment[] } {
  const numberedLines: string[] = [];
  const segments: CitationSegment[] = [];
  let n = 0;
  for (const rawLine of formatted.split('\n')) {
    const parsed = parseTranscriptLine(rawLine.trimEnd());
    if (!parsed) {
      numberedLines.push(rawLine);
      continue;
    }
    n += 1;
    const [timestamp, speaker, text] = parsed;
    segments.push({ n, timestamp, speaker: speaker.trim(), text: text.trim() });
    numberedLines.push(`[${n}] [${timestamp}] ${speaker}: ${text}`);
  }
  return { numbered: numberedLines.join('\n'), segments };
}

/**
 * Build one BlockNote `citation` inline node from one-or-more consecutive
 * segments. Top-level props mirror the FIRST segment (single-chip render + the
 * modal-open default + the server-spec textContent); the full run is carried as
 * a JSON `segments` array so the frontend can render a grouped "cluster" chip.
 */
function buildCitationNode(callId: string, segs: CitationSegment[]): BlockNoteInlineContent {
  const first = segs[0]!;
  return {
    type: 'citation',
    props: {
      callId,
      segment: String(first.n),
      timestamp: first.timestamp,
      speaker: first.speaker,
      speakerId: first.speakerId ?? '',
      snippet: first.text.slice(0, MAX_CITATION_SNIPPET),
      segments: JSON.stringify(
        segs.map(s => ({
          n: s.n,
          timestamp: s.timestamp,
          speaker: s.speaker,
          speakerId: s.speakerId ?? '',
          snippet: s.text.slice(0, MAX_CITATION_SNIPPET),
        })),
      ),
    },
  };
}

/**
 * Expand `[clf-<n>]` tokens in a text run into BlockNote `citation` inline nodes.
 * - a RUN of tokens separated only by whitespace → ONE grouped citation node
 * - known segment  → included in the group's metadata
 * - unknown segment / no context → dropped (never leaks as literal text); a group
 *   whose tokens are ALL unknown collapses to nothing
 * Returns the input as a single text node when there is nothing to expand, so
 * callers can splice the result unconditionally.
 */
export function expandCitations(
  text: string,
  styles: { bold?: boolean; italic?: boolean; code?: boolean },
  citationCtx?: CitationContext,
): BlockNoteInlineContent[] {
  if (!text) return [];
  if (text.indexOf('[clf-') === -1) return [{ type: 'text', text, styles }];

  const out: BlockNoteInlineContent[] = [];
  const re = new RegExp(CITATION_TOKEN_RE.source, 'g');
  const matches: Array<{ index: number; end: number; n: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    matches.push({ index: m.index, end: m.index + m[0].length, n: Number(m[1]) });
  }

  let last = 0;
  let i = 0;
  while (i < matches.length) {
    // Coalesce consecutive tokens separated ONLY by whitespace into one group.
    let j = i;
    while (j + 1 < matches.length && /^\s*$/.test(text.slice(matches[j]!.end, matches[j + 1]!.index))) {
      j += 1;
    }
    const groupStart = matches[i]!.index;
    const groupEnd = matches[j]!.end;
    let pre = text.slice(last, groupStart);

    const segs: CitationSegment[] = [];
    for (let k = i; k <= j; k++) {
      const n = matches[k]!.n;
      const seg = citationCtx?.segments.get(n) ?? sealedCitationSegment(citationCtx, n);
      if (seg) segs.push(seg);
    }

    if (segs.length > 0) {
      // Chip hugs the preceding word (drop the space before), KEEP the space after.
      if (pre.endsWith(' ')) pre = pre.slice(0, -1);
      if (pre) out.push({ type: 'text', text: pre, styles });
      out.push(buildCitationNode(citationCtx!.callId, segs));
      last = groupEnd;
    } else {
      // Whole group unknown → strip the token(s) and NORMALIZE the surrounding
      // whitespace so no stray leading / doubled / pre-punctuation space is left
      // (mirrors the resolved branch, which drops the space before the chip):
      //   "in Q4 [clf-x]."  → "in Q4."      (drop space before punctuation)
      //   "foo [clf-x] bar" → "foo bar"     (collapse the doubled space)
      //   "[clf-x] bar"     → "bar"         (drop the leading space at run start)
      if (pre.endsWith(' ')) {
        pre = pre.slice(0, -1); // drop the space before the removed token; keep what follows
        last = groupEnd;
      } else if (text[groupEnd] === ' ') {
        last = groupEnd + 1; // run start / after punctuation: drop the space AFTER instead
      } else {
        last = groupEnd;
      }
      if (pre) out.push({ type: 'text', text: pre, styles });
    }
    i = j + 1;
  }

  const tail = text.slice(last);
  if (tail) out.push({ type: 'text', text: tail, styles });
  // NOTE: `out` may be empty here — the whole run was citation token(s) that got
  // stripped/converted. Returning the ORIGINAL text would leak the raw `[clf-n]`
  // token as literal prose, so return `out` as-is (the early no-token guard
  // already handled the nothing-to-expand case).
  return out;
}
