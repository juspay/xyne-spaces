// Spaces connector: one thread = one source, with the thread's ticket and call
// attached (see design decision "spaces-thread-source"). Uses the saved Spaces
// sign-in of the xyne-spaces MCP (~/.xyne/agent/spaces.json), so run
// `xyne-spaces-mcp login` once before importing.
import type { SpacesClient } from "@xyne/spaces-sdk";
import { createSpacesSdk, isSessionUsable, resolveConfig } from "xyne-spaces-mcp/dist/config.js";
import { addSource, type SourcePerson } from "../sources.js";
import { HttpError } from "../store.js";

export interface ImportProgress {
  (text: string): void;
}

export interface ImportResult {
  channel: string;
  threads: number;
  added: number;
  unchanged: number;
  skipped: { conversationId: string; reason: string }[];
  failed: { conversationId: string; error: string }[];
}

const TIME_ZONE = process.env.BRAIN_TIMEZONE?.trim() || "Asia/Kolkata";

function fmtTime(ms: number | null | undefined): string {
  if (!ms) return "";
  const d = new Date(ms);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour === "24" ? "00" : parts.hour}:${parts.minute}`;
}

const fmtDate = (ms: number | null | undefined) => fmtTime(ms).slice(0, 10);

let client: SpacesClient | null = null;
let generation = 0;

function sdkClient(): SpacesClient {
  if (client) return client;
  if (!process.env.XYNE_SPACES_BASE_URL) process.env.XYNE_SPACES_BASE_URL = "https://juspay.spaces.xyne.ai";
  const config = resolveConfig();
  if (!config.session || !isSessionUsable(config.session)) {
    throw new HttpError(401, "Not signed in to Xyne Spaces — run `xyne-spaces-mcp login` (see apps/second-brain/README.md).");
  }
  client = createSpacesSdk(config);
  generation++;
  return client;
}

/**
 * Run a Spaces call, recovering from transit-encryption failures. Every client registers its own
 * key for the session; when a response was encrypted for another key (another client with the same
 * sign-in, or a registration the server lost), a fresh client registers a new key and the call is
 * retried. Concurrent callers share one client and only the first to fail replaces it.
 */
async function withRetry<T>(fn: (sdk: SpacesClient) => Promise<T>, attempts = 6): Promise<T> {
  for (let i = 1; ; i++) {
    const sdk = sdkClient();
    const gen = generation;
    try {
      return await fn(sdk);
    } catch (e) {
      const err = e as { code?: string; reason?: string };
      const transit = err.code === "encryption_error" || err.reason === "REQUEST_NOT_DECRYPTED";
      // A long import outlives the 24h cookie; around a renewal a call can come back forbidden or
      // unauthenticated. A fresh client re-reads the renewed session from the shared file.
      const session = ["forbidden", "unauthorized", "rate_limited", "unavailable", "service_unavailable", "server_error", "internal_error", "timeout", "network_error"].includes(err.code ?? "");
      if ((!transit && !session) || i >= attempts) throw e;
      if (gen === generation) client = null;
      await new Promise((r) => setTimeout(r, (session ? 5000 : 1000) * i));
    }
  }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Message content as readable text: HTML tags and entities removed, mention markup flattened. */
export function cleanContent(text: string): string {
  return text
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/@\[([^\]]+)\]\([^)]*\)/g, "@$1")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** One-line plain text. */
function plain(text: string): string {
  return cleanContent(text).replace(/\s+/g, " ").trim();
}

const ID_TOKEN = /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|c[a-z0-9]{20,}|\d{12,})\b/gi;

/**
 * Fallback title from the root message: first sentence without leading mentions, bullets
 * or raw ids. Provisional — the compile agent replaces it with a precise one.
 */
export function titleFromMessage(text: string, mentionNames: string[] = []): string {
  let t = plain(text);
  for (const n of [...mentionNames].sort((a, b) => b.length - a.length)) t = t.split(`@${n}`).join(" ");
  t = t
    .replace(ID_TOKEN, " ")
    .replace(/^[\s\-*•·🧵]+/u, "")
    .replace(/^(@\S+\s*)+/, "")
    .replace(/^(hi|hey|hello)\b[\s,!]*/i, "")
    .replace(/^[\s\-:,]+/, "")
    .replace(/\s+/g, " ")
    .trim();
  const sentence = /^(.{12,}?[.?!])(\s|$)/.exec(t)?.[1] ?? t;
  t = sentence.length > 110 ? `${sentence.slice(0, 107).replace(/\s+\S*$/, "")}…` : sentence;
  return t || "Untitled thread";
}

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
const NOISE = /^(\+1|thanks?( you)?|thx|ty|ok(ay)?|done|noted|cool|great|sure|👍|🙏|✅|yes|no)[.!\s]*$/i;
/** Membership notices: never knowledge. */
const MEMBERSHIP = /\b(was added by|were added by|joined the channel|left the channel|was removed by|were removed by)\b/i;

interface MessageLike {
  senderId: string;
  content: string;
  msgType?: string;
  createdAt: number;
  isDeleted?: boolean;
  attachments?: { originalFilename?: string }[];
  childConversationId?: string | null;
}

async function allMessages(conversationId: string): Promise<MessageLike[]> {
  const out: MessageLike[] = [];
  let offset = 0;
  for (let i = 0; i < 20; i++) {
    const page = (await withRetry((c) => c.messages.listByConversation(conversationId, { limit: 200, offset }))) as unknown as {
      items: MessageLike[];
      hasMore: boolean;
      nextOffset: number;
    };
    out.push(...page.items);
    if (!page.hasMore || page.items.length === 0) break;
    offset = page.nextOffset;
  }
  return out.filter((m) => !m.isDeleted).sort((a, b) => a.createdAt - b.createdAt);
}

async function names(ids: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>([["system", "System"]]);
  const want = [...new Set(ids)].filter((id) => id && !map.has(id));
  for (let i = 0; i < want.length; i += 50) {
    // Profile rows also carry personal fields (phone, birthday); only the display name is kept.
    const profiles = (await withRetry((c) => c.users.getProfiles(want.slice(i, i + 50)))) as unknown as {
      userId?: string;
      id?: string;
      displayName?: string;
      name?: string;
    }[];
    for (const p of profiles) {
      const id = p.userId ?? p.id;
      if (id) map.set(id, p.displayName || p.name || id);
    }
  }
  return map;
}

/** Build the source text for one thread. Returns null when the thread is noise. */
export { withRetry };

export async function threadSource(
  conv: { conversationId: string; channelId: string; ticketId: string | null; callId: string | null; createdAt: number },
  channelName: string,
): Promise<
  | { skip: string }
  | { text: string; title: string; participants: string[]; people: SourcePerson[]; ticketId?: string; callId?: string }
> {
  const messages = await allMessages(conv.conversationId);
  const ticket = conv.ticketId
    ? ((await withRetry((c) => c.tickets.getDetails(conv.ticketId!))) as unknown as Record<string, unknown> | null)
    : null;
  const call = conv.callId ? ((await withRetry((c) => c.calls.getById(conv.callId!))) as unknown as Record<string, unknown> | null) : null;

  const human = messages.filter((m) => m.msgType !== "BOT" && m.senderId !== "system" && !MEMBERSHIP.test(plain(m.content)));
  const substantive = human.filter((m) => !NOISE.test(plain(m.content)) && words(plain(m.content)) >= 2);
  if (!ticket && !call && (substantive.length === 0 || words(substantive.map((m) => plain(m.content)).join(" ")) < 6)) {
    return { skip: human.length ? "only acknowledgements" : "bot/system messages only" };
  }

  const ids = [...messages.map((m) => m.senderId), String(ticket?.assignedTo ?? ""), String(ticket?.createdBy ?? "")];
  const who = await names(ids);
  const name = (id: unknown) => who.get(String(id)) ?? String(id ?? "");

  const root = human[0] ?? messages[0];
  const callTitle = typeof call?.title === "string" && call.title.trim() ? call.title.trim() : "";
  const title = ticket?.title
    ? `${ticket.xyneId}: ${plain(String(ticket.title))}`
    : callTitle || titleFromMessage(root?.content ?? "", [...who.values()]);

  const lines: string[] = [
    `# ${title}`,
    "",
    `Channel: #${channelName} · thread started ${fmtTime(conv.createdAt)} by ${name(root?.senderId)} · ${messages.length} message(s)`,
    "",
  ];

  if (ticket) {
    lines.push(
      "## Ticket",
      `${ticket.xyneId} "${plain(String(ticket.title ?? ""))}" · status ${ticket.status} · stage ${ticket.stageName} · priority ${ticket.priority}` +
        ` · assignee ${ticket.assignedTo ? name(ticket.assignedTo) : "unassigned"} · created by ${name(ticket.createdBy)}` +
        ` · as of ${fmtDate(Number(ticket.updatedAt))}`,
    );
    let desc = cleanContent(String(ticket.description ?? ""));
    // Some descriptions arrive with every line doubled-spaced; restore single line breaks.
    if (desc.includes("\n\n") && !/[^\n]\n[^\n]/.test(desc)) desc = desc.replace(/\n\n/g, "\n");
    if (desc && plain(desc) !== plain(String(ticket.title ?? ""))) lines.push("", desc);
    lines.push("");
  }

  lines.push("## Messages");
  for (const m of messages) {
    const body = cleanContent(m.content ?? "").replace(/\n/g, "\n  ");
    const files = (m.attachments ?? []).map((a) => a.originalFilename).filter(Boolean);
    const who2 = m.msgType === "BOT" ? `${name(m.senderId)} (bot)` : name(m.senderId);
    lines.push(`[${fmtTime(m.createdAt)}] ${who2}: ${body}${files.length ? `\n  (attachments: ${files.join(", ")})` : ""}`);
  }
  lines.push("");

  if (call) {
    const started = Number(call.startedAt ?? call.startsAt ?? 0);
    const ended = Number(call.endedAt ?? 0);
    const minutes = started && ended ? Math.round((ended - started) / 60000) : 0;
    lines.push(`## Call — ${callTitle || "untitled call"} (${fmtTime(started)}${minutes ? `, ${minutes} min` : ""})`);
    const summary = typeof call.aiSummary === "string" ? call.aiSummary.trim() : "";
    const transcript = typeof call.transcript === "string" ? call.transcript.trim() : "";
    lines.push("### Summary", summary || "_No AI summary available._", "");
    if (transcript) lines.push("### Transcript", transcript, "");
  }

  const participants = [...new Set(human.map((m) => name(m.senderId)))];
  // Who was in the thread and in what role, by Spaces user id (accumulated for the people job).
  const people = new Map<string, { id: string; name: string; roles: Set<string> }>();
  const addPerson = (id: unknown, role: string) => {
    const key = String(id ?? "");
    if (!key || key === "system") return;
    const p = people.get(key) ?? { id: key, name: name(key), roles: new Set<string>() };
    p.roles.add(role);
    people.set(key, p);
  };
  human.forEach((m, i) => addPerson(m.senderId, i === 0 ? "started" : "replied"));
  if (ticket?.assignedTo) addPerson(ticket.assignedTo, "ticket-assignee");
  if (ticket?.createdBy) addPerson(ticket.createdBy, "ticket-creator");
  return {
    text: lines.join("\n").replace(/\n{3,}/g, "\n\n"),
    title,
    participants,
    people: [...people.values()].map((p) => ({ id: p.id, name: p.name, roles: [...p.roles].sort() })),
    ...(ticket ? { ticketId: String(ticket.xyneId) } : {}),
    ...(conv.callId ? { callId: conv.callId } : {}),
  };
}

type ThreadRow = { conversationId: string; channelId: string; ticketId: string | null; callId: string | null; createdAt: number };

/** Every thread in a channel, newest first, paging by creation time (`limit` 0 = all). */
async function listThreads(channelId: string, limit: number, progress: ImportProgress): Promise<ThreadRow[]> {
  if (limit > 0 && limit <= 100) {
    return (await withRetry((c) => c.conversations.listLatestByChannel(channelId, { limit }))) as unknown as ThreadRow[];
  }
  const seen = new Map<string, ThreadRow>();
  let start: { createdAt: number } | undefined;
  for (let page = 0; page < 10_000; page++) {
    const rows = (await withRetry((c) =>
      c.conversations.listByChannel(channelId, { limit: 100, ...(start ? { start: start as never } : {}) }),
    )) as unknown as ThreadRow[];
    // Paging forward repeats the cursor thread, so stop when a page brings nothing new.
    const fresh = rows.filter((r) => !seen.has(r.conversationId));
    for (const r of fresh) seen.set(r.conversationId, r);
    if (!fresh.length || (limit > 0 && seen.size >= limit)) break;
    start = { createdAt: rows[rows.length - 1]!.createdAt };
    if (page % 10 === 9) progress(`listed ${seen.size} threads…`);
  }
  const all = [...seen.values()];
  return limit > 0 ? all.slice(0, limit) : all;
}

/** Re-import specific threads (e.g. ones that failed) of a channel. */
export async function importSpacesThreads(userId: string, channelId: string, conversationIds: string[], progress: ImportProgress = () => {}): Promise<ImportResult> {
  return importSpacesChannel(userId, channelId, 0, progress, 4, new Set(conversationIds));
}

/** Import the most recent `limit` threads of a channel (0 = every thread) as sources for `userId`. */
export async function importSpacesChannel(
  userId: string,
  channelId: string,
  limit: number,
  progress: ImportProgress = () => {},
  concurrency = 4,
  only?: Set<string>,
): Promise<ImportResult> {
  // There is no single-channel getter; the caller's channel list carries the name.
  const mine = (await withRetry((c) => c.channels.list())) as unknown as Record<string, unknown>[];
  const row = mine.find((r) => r.channelId === channelId || r.id === channelId);
  const nested = (row?.channel ?? {}) as Record<string, unknown>;
  const channel = row
    ? {
        name: String(row.name ?? row.channelName ?? nested.name ?? channelId),
        workspaceId: String(row.workspaceId ?? nested.workspaceId ?? ""),
      }
    : null;
  if (!channel) throw new HttpError(404, `No Spaces channel ${channelId} among your channels (join it first)`);
  const channelName = (channel.name ?? channelId).replace(/[/\\]/g, "-");
  const baseUrl = (process.env.XYNE_SPACES_BASE_URL ?? "").replace(/\/+$/, "");
  const channelUrl = channel.workspaceId ? `${baseUrl}/${channel.workspaceId}/chat/dir/${channelId}` : baseUrl;

  // Oldest first: the channel is read in the order it happened.
  const threads = (await listThreads(channelId, limit, progress))
    .filter((t) => !only || only.has(t.conversationId))
    .sort((a, b) => a.createdAt - b.createdAt);
  progress(`#${channelName}: ${threads.length} thread(s), oldest first`);

  const result: ImportResult = { channel: channelName, threads: threads.length, added: 0, unchanged: 0, skipped: [], failed: [] };
  let done = 0;
  const one = async (conv: ThreadRow) => {
    try {
      const built = await threadSource(conv, channelName);
      if ("skip" in built) {
        result.skipped.push({ conversationId: conv.conversationId, reason: built.skip });
        return;
      }
      const r = await addSource(userId, `spaces/${channelName}/${conv.conversationId}.md`, Buffer.from(built.text), {
        title: built.title,
        connector: "spaces",
        externalId: conv.conversationId,
        url: channelUrl,
        participants: built.participants,
        people: built.people,
        ticketId: built.ticketId,
        callId: built.callId,
        folderKind: "channel",
        createdAt: new Date(conv.createdAt).toISOString(),
      });
      if (r.duplicate) result.unchanged++;
      else result.added++;
    } catch (e) {
      result.failed.push({ conversationId: conv.conversationId, error: (e as Error).message });
    } finally {
      done++;
      if (done % 25 === 0 || done === threads.length) {
        progress(`${done}/${threads.length} · ${result.added} added, ${result.unchanged} unchanged, ${result.skipped.length} noise, ${result.failed.length} failed`);
      }
    }
  };
  // A few threads at a time: each needs several Spaces calls and a Vespa feed with embedding.
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, concurrency) }, async () => {
      while (next < threads.length) await one(threads[next++]!);
    }),
  );
  return result;
}

/**
 * Work fields of Spaces profiles: role, team, and the manager's name. Profiles also carry personal
 * fields (phone, birthday); those are dropped here and never stored.
 */
export async function fetchWorkProfiles(userIds: string[]): Promise<Map<string, { role: string; team: string; manager: string }>> {
  type Row = { userId?: string; id?: string; displayName?: string; role?: string | null; team?: string | null; manager?: string | null };
  const get = async (ids: string[]) => {
    const rows: Row[] = [];
    for (let i = 0; i < ids.length; i += 50) {
      rows.push(...((await withRetry((c) => c.users.getProfiles(ids.slice(i, i + 50)))) as unknown as Row[]));
    }
    return rows;
  };
  const rows = await get([...new Set(userIds)]);
  const managerIds = [...new Set(rows.map((r) => r.manager).filter((m): m is string => Boolean(m)))];
  const managers = new Map((await get(managerIds)).map((r) => [r.userId ?? r.id ?? "", r.displayName ?? ""]));
  const out = new Map<string, { role: string; team: string; manager: string }>();
  for (const r of rows) {
    const id = r.userId ?? r.id;
    if (!id) continue;
    out.set(id, { role: (r.role ?? "").trim(), team: (r.team ?? "").trim(), manager: r.manager ? (managers.get(r.manager) ?? "") : "" });
  }
  return out;
}
