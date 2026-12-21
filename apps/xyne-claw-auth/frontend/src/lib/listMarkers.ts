// Reference markers in list rows (conversation titles, run tasks), opened for this browser.
//
// A chat's history is opened in one request (lib/transit.ts openMarkers). A list is different:
// its rows belong to many conversations and each open is signed for one, so rows are grouped by
// agent and conversation, a few groups are asked for at a time, and what was opened is kept in
// memory so a row is asked for once. This file is the grouping, the memory and what a row shows;
// lib/openListMarkers.ts is the page's opener.
import { HttpError } from "./device";
import { privateRefOf } from "./transit";

/** Shown for a user message that holds no text: its run never started. */
export const MESSAGE_NOT_SENT = "Message not sent";
/** Shown for a run's task this browser can't open (another person's run, or an open that failed). */
export const ENCRYPTED_TASK = "Encrypted task";
/** Shown for a conversation with no title and no first message to show. */
export const NEW_CHAT = "New chat";
/** Shown in a row while its text is being opened. */
export const OPENING_TEXT = "…";
/** How much of a conversation's first message stands in for a title. */
const FALLBACK_TITLE_CHARS = 80;

const MARKER_START = "⟦ref:";
const MARKER = /⟦ref:(r_[0-9a-f]{24})⟧/g;

/** Whether `text` holds a reference marker. */
export function hasMarker(text: string | null | undefined): boolean {
  return typeof text === "string" && text.includes(MARKER_START);
}

/** The reference ids of the markers in `text`, each once. */
export function markerIds(text: string | null | undefined): string[] {
  if (!hasMarker(text)) return [];
  return [...new Set([...text!.matchAll(MARKER)].map((m) => m[1]!))];
}

/** `text` with its markers replaced by their opened text; nothing when one of them isn't in `opened`. */
export function fillMarkers(text: string, opened: (id: string) => string | undefined): string | undefined {
  if (!hasMarker(text)) return text;
  let complete = true;
  const filled = text.replace(MARKER, (marker, id: string) => {
    const value = opened(id);
    if (value === undefined) complete = false;
    return value ?? marker;
  });
  return complete ? filled : undefined;
}

/**
 * The references one list row needs: opened by the agent `slug`, for `conversationId`. `titleId`
 * is the one of `ids` that is a conversation's title: it may not be written yet, so it alone is
 * asked for again when it wasn't found.
 */
export type MarkerRow = { slug: string; conversationId: string; ids: readonly string[]; titleId?: string };

/** Opens `ids` of one conversation of one agent; ids it can't find are left out, a refusal rejects. */
export type OpenGroup = (slug: string, conversationId: string, ids: readonly string[]) => Promise<Map<string, string>>;

/** Groups asked for at once. */
const OPEN_CONCURRENCY = 6;
/** A title id that wasn't found (not written yet) is asked for again after this long. */
const REASK_MISSING_MS = 30_000;
/** Refusals that say this browser has no usable approval yet: the same rows open once it has one. */
const NOT_APPROVED = new Set(["device-not-approved", "device-unknown", "signature-expired"]);

export interface ListMarkerOpener {
  /** The opened text of reference `id`, when it has been opened. */
  text(id: string): string | undefined;
  /** Opens what `rows` need and isn't kept yet; resolves when every group has answered. Never rejects. */
  open(rows: readonly MarkerRow[]): Promise<void>;
}

/**
 * An opener with its own memory. Rows are grouped by (slug, conversation); each group is one
 * `openGroup` call, `OPEN_CONCURRENCY` at a time. An opened id is kept and never asked for again;
 * an id left out of its group's answer is not asked for again, except a row's `titleId`, after
 * `REASK_MISSING_MS`; an id whose group was refused is not asked for again, unless the refusal
 * was for a browser that isn't approved yet.
 */
export function createListMarkerOpener(openGroup: OpenGroup, now: () => number = Date.now): ListMarkerOpener {
  const opened = new Map<string, string>();
  const missingAt = new Map<string, number>();
  const refused = new Set<string>();
  const asking = new Map<string, Promise<void>>();

  const wanted = (id: string, again: boolean): boolean => {
    if (opened.has(id) || refused.has(id) || asking.has(id)) return false;
    const at = missingAt.get(id);
    return at === undefined || (again && now() - at >= REASK_MISSING_MS);
  };

  const ask = async (slug: string, conversationId: string, ids: readonly string[]): Promise<void> => {
    try {
      const texts = await openGroup(slug, conversationId, ids);
      for (const id of ids) {
        const text = texts.get(id);
        if (text === undefined) missingAt.set(id, now());
        else {
          opened.set(id, text);
          missingAt.delete(id);
        }
      }
    } catch (err) {
      if (err instanceof HttpError && !NOT_APPROVED.has(err.reason)) for (const id of ids) refused.add(id);
    }
  };

  return {
    text: (id) => opened.get(id),
    async open(rows) {
      const waits = new Set<Promise<void>>();
      const groups = new Map<string, { slug: string; conversationId: string; ids: Set<string> }>();
      for (const row of rows) {
        if (!row.slug || !row.conversationId) continue;
        for (const id of row.ids) {
          const inFlight = asking.get(id);
          if (inFlight) waits.add(inFlight);
          if (!wanted(id, id === row.titleId)) continue;
          const key = `${row.slug}\n${row.conversationId}`;
          const group = groups.get(key) ?? { slug: row.slug, conversationId: row.conversationId, ids: new Set<string>() };
          group.ids.add(id);
          groups.set(key, group);
        }
      }
      const queue = [...groups.values()];
      const worker = async (): Promise<void> => {
        for (let group = queue.shift(); group; group = queue.shift()) {
          // Another call may have asked for some of these since the groups were made: wait for its answer.
          const theirs = [...group.ids].flatMap((id) => asking.get(id) ?? []);
          const ids = [...group.ids].filter((id) => !asking.has(id) && !opened.has(id));
          if (ids.length > 0) {
            const done = ask(group.slug, group.conversationId, ids).finally(() => {
              for (const id of ids) asking.delete(id);
            });
            for (const id of ids) asking.set(id, done);
            await done;
          }
          await Promise.all(theirs);
        }
      };
      await Promise.all([...Array.from({ length: Math.min(OPEN_CONCURRENCY, queue.length) }, worker), ...waits]);
    },
  };
}

// ── Run tasks ────────────────────────────────────────────────────────────────

/** A run row, as far as its task is concerned. */
export type TaskRow = {
  /** Whose run it is, when the row says: only the viewer's own runs are asked for. */
  userId?: string | null;
  task?: string | null;
  agentSlug?: string | null;
  conversationId?: string | null;
  /** Set on a row whose `task` is a stand-in (`OPENING_TEXT`, `ENCRYPTED_TASK`), not the run's text. */
  taskSealed?: boolean;
};

/**
 * What a run row's task needs opened; nothing for a plain task, a row that names no conversation,
 * or a row that names a person who isn't the viewer (`isViewer`): only a run's own person can open it.
 */
export function taskMarkerRow(run: TaskRow, isViewer: (userId: string) => boolean = () => true): MarkerRow | undefined {
  const ids = markerIds(run.task);
  if (ids.length === 0 || !run.agentSlug || !run.conversationId) return undefined;
  if (run.userId && !isViewer(run.userId)) return undefined;
  return { slug: run.agentSlug, conversationId: run.conversationId, ids };
}

/**
 * The task to show for a run row and whether it is the real text: a plain task as it is, an
 * opened one filled in, `OPENING_TEXT` while `pending`, else `ENCRYPTED_TASK`.
 */
export function shownTask(task: string, opened: (id: string) => string | undefined, pending: boolean): { task: string; sealed: boolean } {
  const filled = fillMarkers(task, opened);
  if (filled !== undefined) return { task: filled, sealed: false };
  return { task: pending ? OPENING_TEXT : ENCRYPTED_TASK, sealed: true };
}

// ── Conversation titles ──────────────────────────────────────────────────────

/** A conversation list row, as far as its title is concerned. */
export type TitleRow = {
  conversationId: string;
  title: string;
  agentSlug?: string | null;
  /** The agent whose chat endpoint opens the title's reference. */
  titleAgentSlug?: string | null;
  /** The conversation's first user message, sent with a marker title: shown until the title is written. */
  titleFallback?: string | null;
};

/** What a conversation row's title needs opened: its title reference (a private one only) and its fallback's. */
export function titleMarkerRow(row: TitleRow): MarkerRow | undefined {
  if (!hasMarker(row.title)) return undefined;
  const slug = row.titleAgentSlug || row.agentSlug;
  const titleId = privateRefOf(row.title);
  const ids = [...(titleId ? [titleId] : []), ...markerIds(row.titleFallback)];
  if (!slug || ids.length === 0) return undefined;
  return { slug, conversationId: row.conversationId, ids, ...(titleId ? { titleId } : {}) };
}

/**
 * The title to show for a conversation row. A plain title is shown as it is. A marker counts as
 * a title only when it is one private reference: then its opened text, else the first
 * characters of the opened first message, else `OPENING_TEXT` while `pending`, else `NEW_CHAT`.
 */
export function shownTitle(row: TitleRow, opened: (id: string) => string | undefined, pending: boolean): string {
  if (!hasMarker(row.title)) return row.title;
  const titleId = privateRefOf(row.title);
  const title = titleId ? opened(titleId)?.trim() : undefined;
  if (title) return title;
  const fallback = row.titleFallback ? fillMarkers(row.titleFallback, opened)?.trim() : undefined;
  if (fallback) return fallback.slice(0, FALLBACK_TITLE_CHARS);
  return pending ? OPENING_TEXT : NEW_CHAT;
}

// ── User messages in a chat's history ────────────────────────────────────────

/** Shown for a user message whose text this browser couldn't open. */
export const ENCRYPTED_MESSAGE = "Encrypted message";

/**
 * How a user message from history reads: `text` as it is; `not-sent` when it holds nothing (no
 * text and no file: its run never started); `sealed` when it still holds a marker after the
 * history was opened. Only a `text` message can be sent again (regenerate, edit).
 */
export function userMessageState(message: { content: string; attachments?: readonly unknown[] | undefined }): "text" | "not-sent" | "sealed" {
  if (hasMarker(message.content)) return "sealed";
  if (!message.content.trim() && !message.attachments?.length) return "not-sent";
  return "text";
}
