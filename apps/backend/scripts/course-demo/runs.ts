import { createHash, randomUUID } from 'crypto';
import { iconUrlForKey } from '../../../../packages/xyne-claw-shared/src/types/citation';
import type { AgentSlug, Run, ToolCall } from './threads';
import { FILES } from './files';

/**
 * Turns an agent line's declared tool calls into the run claw-auth would have recorded: tool
 * invocations shaped like xyne-claw's (args, a stringified `{content:[{type,text}]}` result with
 * one `[clf-<toolCallId>#N]` row per citable result, structured citations stamped with
 * `iconKey`), token and latency figures, and the reply with its `{cI#N}` tokens resolved.
 *
 * The result texts follow the formats of the Spaces tools in
 * packages/xyne-claw-shared/src/mcp/spaces-tools/xyne-spaces-tools.ts.
 */

export type Segment = { n: number; timestamp: string; speaker: string; text: string };

export type SeededLecture = {
  n: number;
  title: string;
  callId: string;
  externalId: string;
  conversationId: string;
  channelId: string;
  canvasId: string;
  canvasTitle: string;
  startedAt: Date;
  endedAt: Date;
  hostName: string;
  attendeeNames: string[];
  segments: Segment[];
  /** The detailed summary markdown, without `[clf-N]` tokens. */
  canvasMarkdown: string;
};

export type SeededMessage = {
  messageId: string;
  conversationId: string;
  channelId: string;
  channelSlug: string;
  byName: string;
  text: string;
  at: Date;
};

export type SeededFile = {
  attachmentId: string;
  messageId: string;
  conversationId: string;
  channelId: string;
  channelSlug: string;
  byName: string;
  at: Date;
};

export type RunIndex = {
  workspaceId: string;
  lectures: Map<number, SeededLecture>;
  /** Line keys → the message they became. */
  lines: Map<string, SeededMessage>;
  /** Thread keys → their messages so far, in order. */
  threads: Map<string, SeededMessage[]>;
  files: Map<string, SeededFile>;
};

type Citation = Record<string, unknown> & { kind: string; chunkIndex: number; iconKey: string };

export type BuiltInvocation = {
  toolName: string;
  args: Record<string, unknown>;
  result: string;
  status: 'completed';
  isError: false;
  startedAt: string;
  durationMs: number;
  toolCallId: string;
  citations?: Citation[];
};

export type BuiltRun = {
  sessionId: string;
  agentSlug: AgentSlug;
  toolInvocations: BuiltInvocation[];
  toolsUsed: string[];
  /** The reply with `[clf-…#N]` tokens, as stored on the run and the assistant chat message. */
  result: string;
  reasoning: string;
  /** The `/chat/postMessage` metadata claw-auth bakes for a cited reply. */
  messageMetadata: Record<string, unknown>;
  startedAt: Date;
  completedAt: Date;
  provider: string;
  model: string;
  tokenUsage: { input: number; output: number; cacheRead: number; cacheWrite: number };
  latency: {
    totalMs: number;
    llmTotalMs: number;
    llmDecodeMs: number;
    llmWaitMs: number;
    llmTurns: number;
    llmRetries: number;
    firstTurnTtftMs: number;
    tokensPerSec: number;
    toolMs: number;
  };
  judge: { backend: string; calls: number; failed: number; compactionCalls: number };
};

const SPACES = 'Xyne_Spaces__';
const TOOL_NAME: Record<ToolCall['t'], string> = {
  'search-tools': 'search-tools',
  'load-tools': 'load-tools',
  'meeting-insights': `${SPACES}spaces-meeting-insights`,
  transcript: `${SPACES}spaces-calls`,
  'read-canvas': `${SPACES}spaces-read-canvas`,
  search: `${SPACES}spaces-vespa-search`,
  thread: `${SPACES}spaces-messages`,
  'fetch-file': `${SPACES}spaces-fetch-attachment`,
  write: 'write',
};

/** Deterministic noise for timings and token counts, seeded per run. */
function rng(seed: string) {
  let h = createHash('sha256').update(seed).digest().readUInt32LE(0);
  return (min: number, max: number) => {
    h = (Math.imul(h ^ (h >>> 15), 2246822507) + 0x9e3779b9) >>> 0;
    return min + (h % (max - min + 1));
  };
}

const IST = 'Asia/Kolkata';
export const istDateTime = (d: Date) =>
  d.toLocaleString('en-IN', { timeZone: IST, day: '2-digit', month: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit' });

const plainOneLine = (s: string, max = 280) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

function threadCitation(m: { channelId: string; conversationId: string; channelSlug: string }, chunkIndex: number, label: string, messageId?: string): Citation {
  return {
    kind: 'thread',
    channelId: m.channelId,
    conversationId: m.conversationId,
    chunkIndex,
    label,
    ...(messageId ? { messageId } : {}),
    channelName: m.channelSlug,
    channelType: 'DEFAULT',
    channelKind: 'DEFAULT',
    iconKey: 'spaces',
  };
}

const textResult = (text: string, details?: Record<string, unknown>) =>
  JSON.stringify({ content: [{ type: 'text', text }], ...(details ? { details } : {}) });

const lectureOf = (idx: RunIndex, n: number): SeededLecture => {
  const l = idx.lectures.get(n);
  if (!l) throw new Error(`run references lecture ${n}, which has not been seeded yet`);
  return l;
};

const segmentLines = (l: SeededLecture, segs: number[]) =>
  segs.map((n) => {
    const s = l.segments[n - 1];
    if (!s) throw new Error(`lecture ${l.n} has no transcript segment ${n}`);
    return `[${s.timestamp}] ${s.speaker}: ${s.text}`;
  });

/** One tool call: its args, result text and citations. `token(i)` is this call's `[clf-…#i]`. */
function renderTool(call: ToolCall, idx: RunIndex, token: (i: number) => string) {
  switch (call.t) {
    case 'search-tools': {
      const text =
        `Deployment catalog — 6 matches.\n\n## Connected — the user's connections reach these (6)\n` +
        `  - spaces-meeting-insights [xyne-spaces, read, granted to 3 agent(s)]\n      SEMANTIC / VECTOR search INSIDE the transcripts + AI summaries of Spaces calls & recordings\n` +
        `  - spaces-vespa-search [xyne-spaces, read, granted to 3 agent(s)]\n      Structured search across Xyne content. Declare WHAT you want — you do NOT write YQL\n` +
        `  - spaces-messages [xyne-spaces, read, granted to 3 agent(s)] — needs conversationId\n      Read the messages of one Spaces thread, oldest first\n` +
        `  - spaces-read-canvas [xyne-spaces, read, granted to 3 agent(s)] — needs viewAccessId\n      Read the full markdown content of an existing canvas\n` +
        `  - spaces-calls [xyne-spaces, read, granted to 3 agent(s)]\n      DETERMINISTIC (exact, non-semantic) lookup of calls, meetings, and RECORDINGS in Spaces\n` +
        `  - spaces-fetch-attachment [xyne-spaces, read, granted to 3 agent(s)] — needs attachmentId\n      Fetch one file attached to a Spaces message and return its extracted text`;
      return { args: { query: call.query, scope: 'claw', maxRisk: 'read', limit: 20 }, text, citations: [] as Citation[] };
    }
    case 'load-tools':
      return {
        args: { names: call.names },
        text: `Loaded ${call.names.length} tool(s): ${call.names.join(', ')}. They are now callable for the rest of this run.`,
        citations: [] as Citation[],
      };
    case 'meeting-insights': {
      const citations: Citation[] = [];
      const blocks = call.hits.map((hit, i) => {
        const l = lectureOf(idx, hit.lecture);
        const chunk = i + 1;
        citations.push(threadCitation({ channelId: l.channelId, conversationId: l.conversationId, channelSlug: 'lectures' }, chunk, l.title));
        const names = [l.hostName, ...l.attendeeNames.slice(0, 3)].join(', ');
        return [
          `${token(chunk)} ### ${chunk}. ${l.title}`,
          `**Lecture ${l.n} · CS201**`,
          ...segmentLines(l, hit.segments),
          `Date: ${istDateTime(l.startedAt)} · Channel: #lectures · Participants: ${names} and ${Math.max(l.attendeeNames.length - 3, 0)} others`,
          `Full transcript: spaces-calls callId=${l.callId} includeTranscript=true`,
        ].join('\n');
      });
      return {
        args: { query: call.query, limit: 10 },
        text: `Found ${call.hits.length} meeting insight(s):\n\n${blocks.join('\n\n---\n\n')}`,
        citations,
      };
    }
    case 'transcript': {
      const l = lectureOf(idx, call.lecture);
      const lines = segmentLines(l, call.segments);
      const mins = Math.round((l.endedAt.getTime() - l.startedAt.getTime()) / 60000);
      const text = [
        `${token(1)} ${l.title}`,
        `  Call ID: ${l.callId} · Status: ENDED · Type: VIDEO · Origin: CHANNEL`,
        `  Channel: #lectures · Host: ${l.hostName}`,
        `  Started: ${istDateTime(l.startedAt)} · Ended: ${istDateTime(l.endedAt)} · Duration: ${mins}m`,
        `  Participants: ${l.attendeeNames.length + 1} joined`,
        '',
        `Transcript (segments ${call.segments[0]}–${call.segments[call.segments.length - 1]} of ${l.segments.length}, requested lines only):`,
        ...lines,
      ].join('\n');
      return {
        args: { callId: l.callId, includeTranscript: true, transcriptSegments: call.segments },
        text,
        citations: [threadCitation({ channelId: l.channelId, conversationId: l.conversationId, channelSlug: 'lectures' }, 1, l.title)],
      };
    }
    case 'read-canvas': {
      const l = lectureOf(idx, call.lecture);
      return {
        args: { viewAccessId: l.canvasId },
        text: `${token(1)} ${l.canvasTitle}\n\n${l.canvasMarkdown}`,
        citations: [{ kind: 'canvas', viewAccessId: l.canvasId, chunkIndex: 1, label: l.canvasTitle, iconKey: 'spaces' }],
      };
    }
    case 'search': {
      const citations: Citation[] = [];
      const rows = call.hits.map((key, i) => {
        const m = idx.lines.get(key);
        if (!m) throw new Error(`search hit "${key}" is not a seeded line yet`);
        const chunk = i + 1;
        const label = `Message by ${m.byName} in #${m.channelSlug}`;
        citations.push(threadCitation(m, chunk, label, m.messageId));
        return [
          `${token(chunk)} ${label}`,
          `  ${plainOneLine(m.text, 420)}`,
          `  Date: ${istDateTime(m.at)} · Thread: ${m.conversationId}`,
        ].join('\n');
      });
      const first = call.channel ? idx.lines.get(call.hits[0]!) : undefined;
      return {
        args: {
          searchArea: 'message',
          query: call.query,
          ...(first ? { filters: { channelId: { contains: first.channelId } } } : {}),
          hits: 10,
        },
        text: `Found ${call.hits.length} result(s):\n\n${rows.join('\n\n')}`,
        citations,
      };
    }
    case 'thread': {
      const msgs = idx.threads.get(call.thread);
      if (!msgs?.length) throw new Error(`thread "${call.thread}" has no seeded messages yet`);
      const citations: Citation[] = [];
      const rows = msgs.map((m, i) => {
        citations.push(threadCitation(m, i + 1, `Message by ${m.byName} in #${m.channelSlug}`, m.messageId));
        return `${token(i + 1)} ${m.byName} · ${istDateTime(m.at)}\n  ${plainOneLine(m.text, 900)}`;
      });
      return {
        args: { conversationId: msgs[0]!.conversationId, limit: 50 },
        text: `${msgs.length} message(s) in #${msgs[0]!.channelSlug}, oldest first:\n\n${rows.join('\n\n')}`,
        citations,
      };
    }
    case 'fetch-file': {
      const f = idx.files.get(call.file);
      const def = FILES[call.file];
      if (!f || !def) throw new Error(`fetch-file "${call.file}" is not a seeded file yet`);
      const kb = Math.max(1, Math.round(def.bytes().length / 1024));
      const text = `${token(1)} ${def.name}\n  Type: ${def.mime} · Size: ${kb} KB · Shared in #${f.channelSlug} by ${f.byName} on ${istDateTime(f.at)}\n\n${def.text}`;
      return {
        args: { attachmentId: f.attachmentId },
        text,
        citations: [threadCitation(f, 1, def.name, f.messageId)],
      };
    }
    case 'write': {
      const def = FILES[call.file];
      if (!def) throw new Error(`write "${call.file}" names no file`);
      const path = `outputs/${def.name}`;
      return {
        args: { path, content: def.text },
        text: `Successfully wrote ${Buffer.byteLength(def.text)} bytes to ${path}`,
        citations: [] as Citation[],
      };
    }
  }
}

/** How many citable rows a tool call produces (what `{cI#N}` may point at). */
function rowCount(call: ToolCall, idx: RunIndex): number {
  switch (call.t) {
    case 'meeting-insights':
      return call.hits.length;
    case 'search':
      return call.hits.length;
    case 'thread':
      return idx.threads.get(call.thread)?.length ?? 0;
    case 'transcript':
    case 'read-canvas':
    case 'fetch-file':
      return 1;
    default:
      return 0;
  }
}

export function buildRun(args: {
  agentSlug: AgentSlug;
  run: Run;
  replyTemplate: string;
  askedAt: Date;
  idx: RunIndex;
  /** Mentions etc. in the reply, already resolved except for `{cI#N}`. */
  resolveText: (s: string) => string;
}): BuiltRun {
  const { agentSlug, run, askedAt, idx } = args;
  const sessionId = randomUUID();
  const r = rng(sessionId);
  const toolCallIds = run.tools.map(
    (_, i) => `chatcmpl-tool-${createHash('sha256').update(`${sessionId}:${i}`).digest('hex').slice(0, 16)}`,
  );

  // Dispatch, first model turn, then each tool call and the model turn after it.
  let clock = askedAt.getTime() + r(900, 2200);
  const ttft = r(650, 1600);
  clock += ttft + r(800, 2600);
  const invocations: BuiltInvocation[] = run.tools.map((call, i) => {
    const rendered = renderTool(call, idx, (n) => `[clf-${toolCallIds[i]}#${n}]`);
    const durationMs =
      call.t === 'search-tools' || call.t === 'load-tools' ? r(40, 260) : call.t === 'write' ? r(8, 40) : r(380, 2600);
    const startedAt = new Date(clock);
    clock += durationMs + r(1800, 6500);
    return {
      toolName: TOOL_NAME[call.t],
      args: rendered.args,
      result: textResult(rendered.text),
      status: 'completed',
      isError: false,
      startedAt: startedAt.toISOString(),
      durationMs,
      toolCallId: toolCallIds[i]!,
      ...(rendered.citations.length > 0 ? { citations: rendered.citations } : {}),
    };
  });

  // Resolve `{cI#N}` → `[clf-<id>#N]`, refusing anything that would render as a dead chip.
  const cited = new Set<string>();
  const result = args.resolveText(args.replyTemplate).replace(/\{c(\d+)#(\d+)\}/g, (_m, i: string, n: string) => {
    const ti = Number(i);
    const chunk = Number(n);
    const call = run.tools[ti];
    if (!call) throw new Error(`reply cites tool ${ti}, but the run has ${run.tools.length} tool(s)`);
    const rows = rowCount(call, idx);
    if (chunk < 1 || chunk > rows) throw new Error(`reply cites {c${ti}#${chunk}}, but ${call.t} has ${rows} citable row(s)`);
    cited.add(toolCallIds[ti]!);
    return `[clf-${toolCallIds[ti]}#${chunk}]`;
  });

  const clawCitations = invocations
    .filter((inv) => inv.citations && cited.has(inv.toolCallId))
    .map((inv) => ({ toolCallId: inv.toolCallId, citations: inv.citations }));
  const messageMetadata: Record<string, unknown> = {
    contentFormat: 'markdown',
    ...(clawCitations.length > 0 ? { clawCitations, clawCitationIcons: { spaces: iconUrlForKey('spaces') } } : {}),
  };

  const toolMs = invocations.reduce((s, inv) => s + inv.durationMs, 0);
  const output = Math.round(result.length / 3.6) + Math.round(run.reasoning.length / 4) + r(60, 240);
  const tokensPerSec = r(42, 78);
  const llmDecodeMs = Math.round((output / tokensPerSec) * 1000);
  const llmTurns = run.tools.length + 1;
  const llmWaitMs = llmTurns * r(250, 900);
  const completedAt = new Date(clock + llmDecodeMs);
  const totalMs = completedAt.getTime() - askedAt.getTime();
  const toolText = invocations.reduce((s, inv) => s + inv.result.length, 0);

  return {
    sessionId,
    agentSlug,
    toolInvocations: invocations,
    toolsUsed: invocations.map((inv) => inv.toolName),
    result,
    reasoning: run.reasoning,
    messageMetadata,
    startedAt: new Date(askedAt.getTime() + r(400, 1200)),
    completedAt,
    provider: 'claude',
    model: 'claude-sonnet-4-5',
    tokenUsage: {
      input: 9_800 + Math.round(toolText / 3.8) + r(400, 2400),
      output,
      cacheRead: llmTurns * r(7_000, 11_000),
      cacheWrite: r(1_200, 3_600),
    },
    latency: {
      totalMs,
      llmTotalMs: Math.max(totalMs - toolMs - r(500, 1500), llmDecodeMs + llmWaitMs),
      llmDecodeMs,
      llmWaitMs,
      llmTurns,
      llmRetries: 0,
      firstTurnTtftMs: ttft,
      tokensPerSec,
      toolMs,
    },
    judge: { backend: 'xor', calls: r(1, 3), failed: 0, compactionCalls: 0 },
  };
}
