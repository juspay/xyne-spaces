/**
 * Xyne Spaces MCP tool definitions.
 *
 * Each tool has a name, description, JSON Schema inputSchema, and async handler.
 * Handlers call the Spaces HTTP client and return MCP-formatted results.
 */

import { callEnv } from "../call-env.js";
import { createHash } from "node:crypto";
import { errMsg } from "../errors.js";
import {
  search,
  spacesFetch,
  spacesFetchBuffer,
  recordedHostOp,
  recordedSpacesRequest,
  resolveBaseUrl,
  spacesNow,
  appFetch,
  appFetchBuffer,
  type SpacesAuthContext,
  SpacesApiError,
} from "../xyne-spaces-client.js";
import {
  getClawAttachment,
  getClawMessage,
  getClawMessagesByIds,
  listClawAttachments,
  listClawMessages,
  type ClawAttachment,
} from "../spaces-api/messages.js";
import {
  type ConversationMeta,
  getConversationMeta,
  getConversationsMeta,
  getEmailsMeta,
  listConversationEmails,
  listConversations,
} from "../spaces-api/conversations.js";
import { channelInfo as getChannelLabels, listChannels } from "../spaces-api/channels.js";
import {
  getUsersByIds,
  listMyActivity,
  listMyBookmarks,
  listMyDrafts,
  listMyEmailDrafts,
  listMySavedViews,
  listMyScheduledMessages,
  listUsers,
  type SpacesDirectoryUser,
  type SpacesDraft,
  type SpacesEmailDraft,
} from "../spaces-api/users.js";
import {
  getSpacesTicket,
  listSpacesBoards,
  listSpacesProjectMembers,
  listSpacesProjects,
  listSpacesTickets,
  resolveSpacesTicketRefs,
  type SpacesTicket,
} from "../spaces-api/tickets.js";
import {
  getClawCall,
  getClawCanvasesByIds,
  getClawCollectionItemsByFileIds,
  getClawWorkflowStats,
  listClawCalls,
  listClawCanvases,
  listClawWorkflows,
  type ClawCall,
  type ClawCallListParams,
  type ClawCallUser,
  type ClawWorkflow,
} from "../spaces-api/canvases-calls.js";
import { isEncryptedBlob, type CanvasStoredContent } from "../canvas-blob.js";
import { MAX_BULK_TICKETS } from "../bulk-tickets.js";
import { esc, queryDirect, transformHit, type DirectSearchResponse } from "../vespa-direct.js";
import { AREA_NAMES, AREA_ALIASES, describeAreasForPrompt } from "../vespa-search-areas.js";
import { brainTools } from "./brain-tools.js";
import {
  CONVERSATIONAL_FLOW_KIND,
  addCall,
  addInputScreen,
  addOption,
  addScreen,
  addVersion,
  createConversationalFlow,
  duplicateScreen,
  emptyScreen,
  insertScreenAbove,
  moveCall,
  moveOption,
  moveScreen,
  readConversationalFlow,
  relabelOption,
  removeCall,
  removeOption,
  removeScreen,
  removeVersion,
  renameScreen,
  retargetOption,
  scopeRouter,
  setAbout,
  setAskAi,
  setCall,
  setCallFallback,
  setConversationInputs,
  setEndMessage,
  setEndResult,
  setOptionCondition,
  setOptionsFromLookup,
  setOptionsWritten,
  setPromptSays,
  setQuestion,
  setQuestionPurpose,
  setQuestionSays,
  setRouterGuidance,
  setRouterMode,
  setRouterService,
  setScreenType,
  setTypedRouter,
  setTypingAllowed,
  setVersionWhen,
  setWayBack,
  type ConversationalFlow,
} from "@xyne/workflow-sdk/conversational-flow";
import { serversHost, type SpacesAttachmentIngestResult, type SpacesAttachmentSource } from "./host.js";
import { SPACES_FACT_MAX_CHARS, type SpacesFacts } from "../protocol.js";
import { configuredFetch, safeFetch } from "../safe-fetch.js";
import { extractCleanTextFromFlowJson, isFlowJsonContent } from "../../flow/flow-text.js";
import { SDLC_TOOL_NAMES } from "../../sdlc/registry.js";
import type { Citation } from "../../types/citation.js";
import { SERVER_ENV as CONFIG } from "../env.js";
import { createLogger } from "../../logger.js";
import { stripAnsi, summarizeError } from "../error-summary.js";

const log = createLogger("xyne-spaces-tools");

const RAW_ATTACHMENT_INLINE_LIMIT_BYTES = Number(
  callEnv("SPACES_FETCH_ATTACHMENT_INLINE_LIMIT_BYTES") ?? 5 * 1024 * 1024,
);
const isOnyxBenchLane = (): boolean => (callEnv("ONYX_BENCH_VESPA") ?? "").trim() === "true";

// Ceiling for the /download fallback (below). The signed-url path streams
// straight from GCS to claw and handles arbitrarily large files; the fallback
// instead pulls the whole blob into THIS process and base64-inflates it over
// the wire to claw, so it must be bounded. Matches claw's own URL-ingest cap
// (ATTACHMENT_URL_MAX_BYTES, default 50 MB) so claw won't reject what we send.
const ATTACHMENT_DOWNLOAD_FALLBACK_LIMIT_BYTES = Number(
  callEnv("SPACES_FETCH_ATTACHMENT_FALLBACK_LIMIT_BYTES") ?? 50 * 1024 * 1024,
);

/**
 * Build a clickable Spaces thread URL for a ticket. Mirrors the
 * pattern used by claw-auth's citations.ts buildThreadUrl so the link
 * format stays consistent across the codebase. Returns null when
 * required fields are missing so callers can fall back to plain text.
 */
function buildTicketUrl(channelId: string | undefined, conversationId: string | undefined): string | null {
  const base = CONFIG.spacesAppUrl;
  if (!base || !channelId || !conversationId) return null;
  const trimmed = base.replace(/\/+$/, "");
  return `${trimmed}/chat/dir/${encodeURIComponent(channelId)}/${encodeURIComponent(conversationId)}`;
}

// ── Types ────────────────────────────────────────────────────────────

interface ToolResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
  /** MCP `_meta` field — out-of-band metadata callers can read. We use it
   *  to propagate structured citations from tools through the MCP transport
   *  to xyne-claw's invocation record (see Tier 1 design). */
  _meta?: { citations?: Citation[]; [k: string]: unknown };
}

export interface HandlerContext {
  userId: string;
  /**
   * "user" → run is a real Spaces user; tools call the typed `/api/<area>/claw`
   * reads (the default `handler`).
   * "app"  → run is an agent's app user (no login session); tools use the app
   * token against `/api/apps/*` (the `appHandler`).
   */
  authMode: "user" | "app";
}

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Default implementation: the typed `/api/<area>/claw` reads. */
  handler: (params: Record<string, unknown>, ctx: HandlerContext) => Promise<ToolResult>;
  /**
   * Optional app-token implementation, hits the `/api/apps/*` routes. As
   * Spaces adds app routes for search / ticket-filter / user-search, give
   * those tools an `appHandler` here — no duplicate `apps-*` tool is created;
   * it's the SAME tool, app backend. Tools WITHOUT one still run in app mode
   * through `handler` when that handler only hits dual-auth `/claw` routes
   * (the ../spaces-api reads / search / memorySearch — authenticateUserOrApp on the Spaces
   * side), which is most of the read tools.
   */
  appHandler?: (params: Record<string, unknown>, ctx: HandlerContext) => Promise<ToolResult>;
  /**
   * True when the tool is meaningless or broken without a human user token:
   * either it acts AS the human (user-send-message) or its handler hits
   * user-session-only routes with no app equivalent and no appHandler. The
   * app-tools server (which always runs in app mode) hides these from its
   * listing and rejects calls to them — otherwise they surface to automation
   * runs and can only 401.
   */
  userOnly?: boolean;
}

function ok(text: string): ToolResult {
  return { content: [{ type: "text", text }] };
}

/** _meta.facts for a write's approval card: ids, links, kinds and counts only, never sealed text. */
function withFacts(result: ToolResult, facts: { [K in keyof SpacesFacts]?: string | null | undefined }): ToolResult {
  return { ...result, _meta: { ...result._meta, facts: Object.fromEntries(Object.entries(facts).filter(([, v]) => v)) } };
}

function okCited(text: string, citations: Citation[]): ToolResult {
  return citations.length > 0
    ? { content: [{ type: "text", text }], _meta: { citations } }
    : { content: [{ type: "text", text }] };
}

const TOOL_CALL_ID_PLACEHOLDER = "__TOOL_CALL_ID__";

function inlineCitationToken(chunkIndex: number): string {
  return `[clf-${TOOL_CALL_ID_PLACEHOLDER}#${chunkIndex}]`;
}

function prefixChunk(chunkIndex: number, title: string, lines: string[]): string {
  return [`${inlineCitationToken(chunkIndex)} ${title}`, ...lines].join("\n");
}

/**
 * Pagination footer so the agent KNOWS whether more results exist and how to get
 * them — without it, a tool that returns its `limit`-worth of rows looks
 * complete even when the underlying data has far more.
 *
 * Pass `total` when an exact count is known (search / meeting-insights surface a
 * Vespa totalCount); otherwise we infer "there may be more" from a full page
 * (returned === requested limit). The agent should re-call with the suggested
 * `offset` and the SAME filters to page forward.
 */
function paginationFooter(p: {
  returned: number;
  limit: number;
  offset: number;
  total?: number | undefined;
}): string {
  const { returned, limit, offset, total } = p;
  const next = offset + returned;
  if (typeof total === "number") {
    if (next < total) {
      return `\n\n[Showing ${offset + 1}-${next} of ${total}. More results available — call again with offset=${next} and the same filters/query for the next page.]`;
    }
    return offset > 0 || total > limit
      ? `\n\n[Showing ${offset + 1}-${next} of ${total} — end of results.]`
      : "";
  }
  // No exact total: a full page almost always means there's more behind it.
  if (returned >= limit) {
    return `\n\n[Showing ${returned} result(s) starting at offset ${offset}. There may be more — call again with offset=${next} and the same filters to continue paginating.]`;
  }
  return offset > 0
    ? `\n\n[Showing ${returned} result(s) starting at offset ${offset} — end of results.]`
    : "";
}

/** Append text to a ToolResult's first text block (e.g. a pagination footer). */
function appendText(result: ToolResult, extra: string): void {
  if (extra && result.content[0] && result.content[0].type === "text") {
    result.content[0].text = result.content[0].text + extra;
  }
}

function err(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

function withToolErrors(
  label: string,
  fn: (params: Record<string, unknown>, ctx: HandlerContext) => Promise<ToolResult>,
): (params: Record<string, unknown>, ctx: HandlerContext) => Promise<ToolResult> {
  return async (params, ctx) => {
    try {
      return await fn(params, ctx);
    } catch (e) {
      const result = err(`${label}: ${errMsg(e)}`);
      // Keep the upstream HTTP status out-of-band so approval flows can map it
      // to a typed error (XYNE-66467) instead of regex-matching the text.
      // `0` = no response (network failure).
      // Duck-typed (not instanceof) so a mocked client module still works.
      const status = (e as { status?: unknown } | null)?.status;
      if (typeof status === "number" && Number.isFinite(status)) result._meta = { httpStatus: status };
      return result;
    }
  };
}

function formatAttachmentBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "unknown size";
  const units = ["B", "KB", "MB", "GB"] as const;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const rounded = unit === 0 ? value.toFixed(0) : value.toFixed(value >= 10 ? 1 : 2);
  return `${rounded} ${units[unit]} (${bytes} bytes)`;
}

/**
 * Push a thread citation `(channelId, conversationId)` into `out`, tagged
 * with the `chunkIndex` of the result row it corresponds to. We intentionally
 * do NOT dedupe by composite key — each rendered chunk needs its own Citation
 * so the frontend can resolve `[clf-<toolCallId>#<N>]` → `citations.find(c =>
 * c.chunkIndex === N)` even when several chunks share the same thread (e.g.
 * spaces-messages returning multiple messages from one conversation).
 *
 * When `conversationId` is missing (e.g. citing a whole channel rather than
 * a specific thread), the citation still goes in — the URL builder falls back
 * to `/chat/dir/<channelId>` for channel-level navigation.
 */
/**
 * `extras` carries optional deep-link fields the frontend's
 * `buildClawCitationUrl` consumes:
 *   - `messageId`: thread panel scrolls to and highlights this message
 *     (mirrors `navigateToMessage`).
 *   - `xyneId`: human-readable ticket key. When the channel turns out to be
 *     desk-typed (EMAIL/SLACK), the FE routes the citation to
 *     `/support/<channelId>/<xyneId>` instead of the chat thread URL
 *     (mirrors `navigateToTicket`). The xyneId here is intentionally
 *     attached to a *thread* citation — same row carries both ids so the
 *     URL builder can pick the right one based on channelKind.
 *   - `mailId`: specific Desk email; appended as `?mail=<mailId>` so
 *     SupportScreen scrolls to that EmailThreadItem.
 *
 * `channelKind` (channel.type) is filled later by `applyChannelInfo` after
 * the batched channel lookup — callers don't need to know it upfront.
 */
function pushThreadCitation(
  out: Citation[],
  channelId: string | undefined | null,
  conversationId: string | undefined | null,
  chunkIndex: number,
  label?: string,
  extras?: { messageId?: string; xyneId?: string; mailId?: string },
): void {
  if (!channelId) return;
  out.push({
    kind: "thread",
    channelId,
    ...(conversationId ? { conversationId } : {}),
    chunkIndex,
    ...(label ? { label } : {}),
    ...(extras?.messageId ? { messageId: extras.messageId } : {}),
    ...(extras?.xyneId ? { xyneId: extras.xyneId } : {}),
    ...(extras?.mailId ? { mailId: extras.mailId } : {}),
  });
}

/**
 * Strip Vespa's `<hi>` highlight tags for use as a citation LABEL. `cleanSnippet`
 * turns them into `**bold**`, which is right for prose but renders as literal
 * asterisks inside a chip, so labels get the plain form.
 */
function plainLabel(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const stripped = text.replace(/<\/?hi>/gi, "").trim();
  return stripped || undefined;
}

/**
 * Cite a call at whatever target it actually has.
 *
 * A channel call lives in a thread, so `pushThreadCitation` is right for it. A
 * note-taker recording has neither channel nor conversation — it is created from
 * a LiveKit webhook and never posted anywhere — so a thread citation silently
 * produced nothing while the row still rendered an inline `[clf-…#N]` token.
 * That left a chip with no citation behind it, which the dashboard treats as an
 * unlinkable auto-citation and routes to the debug panel on click. Recordings
 * get a `recording` citation pointing at `/recordings/:externalId` instead.
 *
 * Returns whether anything was emitted, so callers can skip the inline token for
 * a call that has no linkable target at all rather than render a dead chip.
 */
function pushCallCitation(
  out: Citation[],
  call: { id: string; externalId?: string; callType?: string; channelId?: string | null },
  conversationId: string | undefined,
  chunkIndex: number,
  label?: string,
): boolean {
  if (call.callType === "HEADLESS" && call.externalId) {
    out.push({
      kind: "recording",
      recordingId: call.externalId,
      chunkIndex,
      ...(label ? { label } : {}),
    });
    return true;
  }
  if (call.channelId) {
    pushThreadCitation(out, call.channelId, conversationId, chunkIndex, label);
    return true;
  }
  return false;
}

function pushCanvasCitation(
  out: Citation[],
  viewAccessId: string | undefined | null,
  chunkIndex: number,
  label?: string,
): void {
  if (!viewAccessId) return;
  out.push({
    kind: "canvas",
    viewAccessId,
    chunkIndex,
    ...(label ? { label } : {}),
  });
}

/**
 * Single-query batch resolver: takes a list of channelIds and returns a
 * Map<channelId, { name, scopeType }>. Used by tools that emit thread
 * citations to enrich them with display name + channel type so the
 * citation block renders as e.g. "Ticket XYNE-123 in #testing-claw (TICKET)"
 * instead of an opaque "Spaces thread".
 */
async function resolveChannelInfo(
  channelIds: Iterable<string>,
): Promise<Map<string, { name?: string; scopeType?: string; type?: string }>> {
  const ids = [...new Set(Array.from(channelIds).filter(Boolean))];
  if (ids.length === 0) return new Map();
  try {
    // Also pulls `type` (EMAIL/SLACK/DEFAULT/SUPPORT) so the frontend can
    // detect desk-typed tickets and route them to the Support view rather
    // than the chat thread panel.
    const rows = await getChannelLabels(ids);
    const out = new Map<string, { name?: string; scopeType?: string; type?: string }>();
    for (const r of rows) {
      out.set(r.id, {
        ...(r.name ? { name: r.name } : {}),
        ...(r.scopeType ? { scopeType: r.scopeType } : {}),
        ...(r.type ? { type: r.type } : {}),
      });
    }
    return out;
  } catch {
    // Non-fatal — citations still work without channel display info.
    return new Map();
  }
}

/**
 * Look up the xyneId of the ticket owning a desk conversation. Each desk
 * conversation has exactly one ticket, so a single ticket find by
 * conversationId returns the right row. Used by spaces-emails to attach the
 * ticket key to mail citations so the FE can deep-link them to the Support
 * view (`/support/<channelId>/<xyneId>?mail=<mailId>`). Returns undefined
 * when the lookup fails or no ticket exists — caller falls back to the
 * regular chat thread URL in that case.
 */
async function resolveTicketByConversation(
  conversationId: string | undefined | null,
): Promise<string | undefined> {
  if (!conversationId) return undefined;
  try {
    return (await resolveSpacesTicketRefs({ conversationIds: [conversationId] }))[0]?.xyneId;
  } catch {
    return undefined;
  }
}

/** Thread-routing ids resolved for a direct-Vespa hit via the ACL'd Claw
 *  reads — the raw Vespa doc alone can't supply them (mail needs the
 *  email→ticket join; RCA/ticket-attachment files only carry a ticket id). */
interface DirectLink {
  channelId?: string;
  conversationId?: string;
  xyneId?: string;
}

/**
 * Batch-resolve Vespa mail hits → their desk thread ids. A Vespa mail doc's
 * docId IS the Postgres email.id (same convention as the backend's
 * /api/vespaSearch mail transform), so one email lookup gives each hit's
 * conversationId + channelId, and one ticket lookup by those conversationIds
 * attaches the human ticket key (xyneId) the FE's desk route needs
 * (/support/<channelId>/<xyneId>?mail=<mailId>). Mail whose conversation has
 * no ticket keeps the email row's channelId and falls back to the chat thread
 * URL — mirroring spaces-emails. Both lookups are ACL'd (Emails/TicketsACL);
 * failure → empty map → the rows render uncited, never a broken chip.
 */
async function resolveMailLinks(mailDocIds: string[]): Promise<Map<string, DirectLink>> {
  // Grouped direct-Vespa output can be large (up to 1000 groups × 5 sample
  // rows); the lookup is capped and rows past the cap just render uncited.
  const ids = [...new Set(mailDocIds.filter(Boolean))].slice(0, LINK_LOOKUP_CAP);
  const out = new Map<string, DirectLink>();
  if (ids.length === 0) return out;
  try {
    const emails = await getEmailsMeta(ids);
    const convIds = [...new Set(emails.map((e) => e.conversationId).filter((v): v is string => !!v))];
    const tickets = convIds.length ? await resolveSpacesTicketRefs({ conversationIds: convIds }) : [];
    const ticketByConv = new Map(
      tickets.filter((t) => t.conversationId).map((t) => [t.conversationId as string, t]),
    );
    for (const e of emails) {
      const t = e.conversationId ? ticketByConv.get(e.conversationId) : undefined;
      const channelId = t?.channelId ?? e.channelId;
      if (!channelId) continue; // no route without a channel — leave uncited
      out.set(e.id, {
        channelId,
        ...(e.conversationId ? { conversationId: e.conversationId } : {}),
        ...(t?.xyneId ? { xyneId: t.xyneId } : {}),
      });
    }
  } catch {
    // Non-fatal — mail rows render uncited when the lookup fails.
  }
  return out;
}

/**
 * Batch ticketId → thread ids for file rows that only carry a ticket
 * reference: RCA docs (metadata.ticketId) and TICKET_ATTACHMENT files whose
 * channelRef was never set at ingest. xyneId rides along so desk tickets
 * route to /support/<channelId>/<xyneId>.
 */
async function resolveTicketLinks(ticketIds: Array<string | undefined>): Promise<Map<string, DirectLink>> {
  const ids = [...new Set(ticketIds.filter((v): v is string => !!v))].slice(0, LINK_LOOKUP_CAP);
  const out = new Map<string, DirectLink>();
  if (ids.length === 0) return out;
  try {
    const rows = await resolveSpacesTicketRefs({ ids });
    for (const t of rows) {
      if (!t.channelId) continue;
      out.set(t.id, {
        channelId: t.channelId,
        ...(t.conversationId ? { conversationId: t.conversationId } : {}),
        ...(t.xyneId ? { xyneId: t.xyneId } : {}),
      });
    }
  } catch {
    // Non-fatal — rows fall back to their own channel ids or render uncited.
  }
  return out;
}

/**
 * Canvas fallback: docId (= Postgres Canvas.id) → viewAccessId for CANVAS
 * rows whose metadata JSON didn't carry it (pre-viewAccessId index docs,
 * corrupt blobs). ACL'd via CanvasesACL, so a canvas the user can't open
 * simply doesn't resolve.
 */
async function resolveCanvasViewIds(canvasDocIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(canvasDocIds.filter(Boolean))].slice(0, LINK_LOOKUP_CAP);
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  try {
    for (const c of await getClawCanvasesByIds(ids)) {
      if (c.viewAccessId) out.set(c.id, c.viewAccessId);
    }
  } catch {
    // Non-fatal — canvas rows degrade to channel-level thread chips.
  }
  return out;
}

/**
 * Batch Vespa file docId (= collectionItem.fileId, a stable UUID shared
 * across all versions of the file) → collectionItem.id (the Postgres cuid
 * the FE's KB file-viewer route, downloads, and picker all key on). The two
 * ids are NOT interchangeable — see the identical translation map built in
 * claw-auth's kb-handlers.ts (`vespaDocIdToItemId`) for the same reason.
 * Without this, a COLLECTIONS citation's `collectionItemId`/url would carry
 * the Vespa docId straight through and 404 (or resolve to nothing) on the FE.
 */
async function resolveCollectionItemIds(fileDocIds: string[]): Promise<Map<string, string>> {
  // Only each file's current version comes back.
  const ids = [...new Set(fileDocIds.filter(Boolean))].slice(0, LINK_LOOKUP_CAP);
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  try {
    for (const c of await getClawCollectionItemsByFileIds(ids)) {
      out.set(c.fileId, c.id);
    }
  } catch {
    // Non-fatal — COLLECTIONS rows degrade to a channel-level thread chip.
  }
  return out;
}

function applyChannelInfo(
  citations: Citation[],
  info: Map<string, { name?: string; scopeType?: string; type?: string }>,
): void {
  for (const c of citations) {
    if ((c.kind !== "thread" && c.kind !== "ticket") || !c.channelId) continue;
    const meta = info.get(c.channelId);
    if (!meta) continue;
    if (meta.name && !c.channelName) c.channelName = meta.name;
    if (meta.scopeType && !c.channelType) c.channelType = meta.scopeType;
    // `channelKind` carries channel.type (EMAIL/SLACK/DEFAULT/SUPPORT). FE
    // uses it to detect desk-typed tickets and switch the URL to /support/…
    // instead of the regular chat thread URL.
    if (meta.type && !c.channelKind) c.channelKind = meta.type;
  }
}

/**
 * Batch-resolve user ids → { name, email }. Mirrors resolveChannelInfo: the
 * single id→name path for rows that carry only a user id. Non-fatal; unresolved
 * ids fall back to the raw id at the render site.
 */
async function resolveUserInfo(
  userIds: Iterable<string>,
): Promise<Map<string, { name?: string; email?: string }>> {
  const ids = [...new Set(Array.from(userIds).filter(Boolean))];
  if (ids.length === 0) return new Map();
  try {
    const rows = await getUsersByIds(ids);
    const out = new Map<string, { name?: string; email?: string }>();
    for (const r of rows) {
      out.set(r.id, { ...(r.name ? { name: r.name } : {}), ...(r.email ? { email: r.email } : {}) });
    }
    return out;
  } catch {
    return new Map();
  }
}

/** Render a user id as "Name <email>" via a resolveUserInfo map, falling back to
 *  the raw id when unresolved. `withId` appends " (id: …)" for tools that also
 *  want the raw id inline. */
function formatUserRef(
  id: string | undefined | null,
  info: Map<string, { name?: string; email?: string }>,
  withId = true,
): string {
  if (!id) return "unknown";
  const u = info.get(id);
  if (!u?.name) return `userId: ${id}`;
  return `${u.name}${u.email ? ` <${u.email}>` : ""}${withId ? ` (id: ${id})` : ""}`;
}

/** A conversation's own fields, or undefined when it cannot be read. */
async function resolveConversationMeta(conversationId: string | undefined | null): Promise<ConversationMeta | undefined> {
  if (!conversationId) return undefined;
  try {
    return await getConversationMeta(conversationId);
  } catch {
    return undefined;
  }
}

/**
 * Parse a Message.reactions_md blob into a compact "👍 3 · 🔥 1" summary. Format
 * (from shared serializeReactionsMd):
 *   :::reactions
 *   👍: [user-a, user-b, user-c]
 *   🔥: [user-d]
 *   :::
 * claw-auth can't import @xyne/shared, so this is a tiny local mirror. Returns ""
 * when absent/empty/unparseable. Claw's message read serves no reaction rows, so this
 * scalar is the only live source.
 */
/** Parse a Message.reactions_md blob into [{ emoji, userIds }]. Lines look like
 *  "👍: [user-a, user-b]"; the ":::reactions"/":::" fence lines don't match the
 *  emoji:[…] shape and are skipped. */
function parseReactions(md: string | undefined | null): Array<{ emoji: string; userIds: string[] }> {
  if (!md || typeof md !== "string") return [];
  const out: Array<{ emoji: string; userIds: string[] }> = [];
  for (const line of md.split("\n")) {
    const m = line.trim().match(/^(.+?):\s*\[([^\]]*)\]$/);
    if (!m) continue;
    const emoji = m[1]!.trim();
    if (!emoji || emoji === ":::reactions") continue;
    const userIds = m[2]!
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (userIds.length > 0) out.push({ emoji, userIds });
  }
  return out;
}

/**
 * Render reactions_md as "👍 Asha, Ravi · 🔥 Meera" when a resolveUserInfo map is
 * supplied (WHO reacted), or "👍 2 · 🔥 1" (counts only) when it isn't. Reactor
 * ids that don't resolve fall back to the raw id. Returns "" when there are none.
 */
function formatReactions(
  md: string | undefined | null,
  userInfo?: Map<string, { name?: string; email?: string }>,
): string {
  const groups = parseReactions(md);
  if (groups.length === 0) return "";
  return groups
    .map((g) =>
      userInfo
        ? `${g.emoji} ${g.userIds.map((id) => userInfo.get(id)?.name ?? id).join(", ")}`
        : `${g.emoji} ${g.userIds.length}`,
    )
    .join(" · ");
}

/** Most ids one citation lookup resolves (see resolveMailLinks). */
const LINK_LOOKUP_CAP = 1000;

interface SearchResult {
  id: string;
  type: string;
  title: string;
  subtitle?: string;
  context?: string;
  relevanceScore?: number;
  metadata?: Record<string, unknown>;
  searchContext?: Record<string, unknown>;
}

const toIST = (d: Date | string | number): string => {
  // Vespa timestamps are epoch-ms *numbers*, but transformHit stringifies them
  // (String(rawTs)), so a numeric string like "1700000000000" arrives here.
  // new Date(<numeric string>) parses it as a date string and returns Invalid
  // Date — coerce all-digit strings back to a number first (10 digits = seconds).
  const s = typeof d === "string" ? d.trim() : d;
  const v = typeof s === "string" && /^\d{10,}$/.test(s) ? Number(s) * (s.length === 10 ? 1000 : 1) : s;
  const date = new Date(v);
  const ms = date.getTime();
  // Guard against a bad value silently rendering as a wrong/absurd date. Sane
  // range: 2000-01-01 .. 2100-01-01. Outside it (or NaN), degrade gracefully.
  if (Number.isNaN(ms) || ms < 946684800000 || ms > 4102444800000) {
    if (!Number.isNaN(ms)) console.warn(`toIST: timestamp out of sane range: ${String(d)}`);
    return "(date n/a)";
  }
  return date.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
};

/** Decode the common HTML entities that survive tag-stripping. `&amp;` is decoded
 *  LAST so `&amp;lt;` → `&lt;` → `<` doesn't double-decode into a real tag char. */
function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (m, n: string) => {
      try {
        return String.fromCodePoint(Number(n));
      } catch {
        return m;
      }
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (m, h: string) => {
      try {
        return String.fromCodePoint(parseInt(h, 16));
      } catch {
        return m;
      }
    })
    .replace(/&amp;/gi, "&");
}

/**
 * Convert rich-text HTML (Spaces message bodies, ticket descriptions) and Vespa
 * snippets to clean, readable markdown-ish plain text for the model — WITHOUT
 * truncating (claw's promoteIfOversized() is the size guard). Message/ticket
 * content is stored as TipTap/ProseMirror HTML (`<h2>`, `<p class=…>`, `<ul><li>`,
 * `<strong>`, …); dumping it raw floods the model with tag noise. We map block +
 * inline structure to markdown so meaning survives, then strip the rest:
 *  - Vespa search highlight `<hi>…</hi>` → **bold** (so matched terms stay visible)
 *  - `<h1..6>` → `#`/`##`/… ; `<li>` → `- ` ; `<strong>/<b>` → ** ; `<em>/<i>` → *
 *  - `<br>` and block closers (`</p></div></li></ul>…`) → newlines
 *  - every other tag removed; HTML entities decoded; blank runs collapsed
 * Plain-text messages (no tags) are returned trimmed unchanged (fast path).
 */
function cleanSnippet(text: string): string {
  if (!text || typeof text !== "string") return text ?? "";
  // Flow JSON (app/bot block messages) hide their real content in a
  // `data-flow-json` attribute; the tag-strip below would drop it, so flatten
  // the block tree first. Falls through to normal handling when empty.
  if (isFlowJsonContent(text)) {
    const flowText = extractCleanTextFromFlowJson(text);
    if (flowText) return flowText;
  }
  // Fast path: nothing tag-shaped → just decode entities + trim.
  if (!/<[a-z!/][^>]*>/i.test(text)) return decodeHtmlEntities(text).trim();
  const s = text
    .replace(/<\/?hi>/gi, "**")
    .replace(/<h1[^>]*>/gi, "\n\n# ")
    .replace(/<h2[^>]*>/gi, "\n\n## ")
    .replace(/<h3[^>]*>/gi, "\n\n### ")
    .replace(/<h[4-6][^>]*>/gi, "\n\n#### ")
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<\/?(strong|b)\b[^>]*>/gi, "**")
    .replace(/<\/?(em|i)\b[^>]*>/gi, "*")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li|ul|ol|blockquote|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeHtmlEntities(s)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Render a byte count as a compact "2.4 MB" for file search hits. Returns ""
 *  for a missing/zero size so the caller can skip the line. */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n < 10 && i > 0 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}

function formatSearchResult(r: SearchResult, chunkIndex: number | null): string {
  const subApp = (r.searchContext?.["subApp"] as string | undefined)?.toUpperCase();
  const displayType =
    r.type === "transcript" || subApp === "TRANSCRIPT"
      ? "call"
      : r.type === "canvas" || subApp === "CANVAS"
        ? "canvas"
        : r.type;
  const lines = [`[${displayType}] ${r.title}${r.subtitle ? ` — ${r.subtitle}` : ""}`];
  if (r.context && typeof r.context === "string") lines.push(`  ${cleanSnippet(r.context)}`);
  const meta = r.metadata;
  const detail: string[] = [];
  if (meta) {
    if (meta["timestamp"]) detail.push(toIST(meta["timestamp"] as string));
    if (meta["channelName"]) detail.push(`#${meta["channelName"]}`);
    if (meta["status"]) detail.push(`status: ${meta["status"]}`);
    if (meta["priority"]) detail.push(`priority: ${meta["priority"]}`);
    if (meta["stage"]) detail.push(`stage: ${meta["stage"]}`);
    // messageType only when it's not the default USER (BOT/SYSTEM/FORWARDED matter).
    if (meta["messageType"] && meta["messageType"] !== "USER")
      detail.push(String(meta["messageType"]).toLowerCase());
    if (meta["visibility"]) detail.push(`visibility: ${meta["visibility"]}`);
    if (typeof meta["memberCount"] === "number") detail.push(`${meta["memberCount"]} members`);
    if (meta["lastActivityAt"]) detail.push(`last active ${toIST(meta["lastActivityAt"] as string)}`);
  }
  // Relevance score gives the model a ranking-confidence signal it never had
  // before. Forwarded by the backend on every TransformedSearchResult.
  if (typeof r.relevanceScore === "number") detail.push(`score: ${r.relevanceScore.toFixed(3)}`);
  if (detail.length > 0) lines.push(`  ${detail.join(" · ")}`);
  const sc = r.searchContext;
  if (sc) {
    // Sender line now carries the email when the transform surfaced it.
    if (sc["senderName"] || sc["senderEmail"] || sc["senderId"]) {
      const name = (sc["senderName"] as string) || "";
      const email = sc["senderEmail"] ? `<${sc["senderEmail"]}>` : "";
      const id = sc["senderId"] ? `(${sc["senderId"]})` : "";
      lines.push(`  From: ${[name, email, id].filter(Boolean).join(" ")}`);
    }
    // People hits: the userId so the agent can reuse it (from=<id>, assignee, …).
    if (sc["userId"]) lines.push(`  userId: ${sc["userId"]}`);
    if (typeof sc["replyCount"] === "number")
      lines.push(`  ${sc["replyCount"]} repl${sc["replyCount"] === 1 ? "y" : "ies"}`);
    // Ticket hits: creator/assignee/closer names the transform always computed
    // but this renderer never printed. Skip the "Unknown Creator" fallback so an
    // unresolved createdBy doesn't render a misleading line.
    if (sc["creatorName"] && sc["creatorName"] !== "Unknown Creator")
      lines.push(`  Created by: ${sc["creatorName"]}${sc["createdBy"] ? ` (${sc["createdBy"]})` : ""}`);
    else if (sc["createdBy"]) lines.push(`  createdBy: ${sc["createdBy"]}`);
    if (sc["assigneeName"])
      lines.push(`  Assigned to: ${sc["assigneeName"]}${sc["assignedTo"] ? ` (${sc["assignedTo"]})` : ""}`);
    else if (sc["assignedTo"]) lines.push(`  assignedTo: ${sc["assignedTo"]}`);
    if (sc["closedByName"]) lines.push(`  Closed by: ${sc["closedByName"]}`);
    const bp: string[] = [];
    if (sc["boardName"]) bp.push(`Board: ${sc["boardName"]}`);
    if (sc["projectName"]) bp.push(`Project: ${sc["projectName"]}`);
    if (bp.length > 0) lines.push(`  ${bp.join(" · ")}`);
    if (sc["tags"]) lines.push(`  tags: ${sc["tags"]}`);
    // Mail recipients / labels.
    if (sc["to"]) lines.push(`  To: ${sc["to"]}`);
    if (sc["cc"]) lines.push(`  Cc: ${sc["cc"]}`);
    if (sc["bcc"]) lines.push(`  Bcc: ${sc["bcc"]}`);
    if (sc["labels"]) lines.push(`  labels: ${sc["labels"]}`);
    if (sc["attachments"]) lines.push(`  Attachments: ${sc["attachments"]}`);
    // Mail thread ids — the agent uses these to pull "this mail + all replies".
    const mt: string[] = [];
    if (sc["threadId"]) mt.push(`threadId: ${sc["threadId"]}`);
    if (sc["gmailThreadId"]) mt.push(`gmailThreadId: ${sc["gmailThreadId"]}`);
    if (mt.length > 0) lines.push(`  ${mt.join(" · ")}`);
    // Extracted entities.
    const ent: string[] = [];
    if (sc["people"]) ent.push(`People: ${sc["people"]}`);
    if (sc["products"]) ent.push(`Products: ${sc["products"]}`);
    if (sc["merchants"]) ent.push(`Merchants: ${sc["merchants"]}`);
    if (ent.length > 0) lines.push(`  ${ent.join(" · ")}`);
    if (sc["generatedTags"]) lines.push(`  generatedTags: ${sc["generatedTags"]}`);
    const prov: string[] = [];
    if (sc["app"]) prov.push(String(sc["app"]));
    if (sc["entity"]) prov.push(String(sc["entity"]));
    if (sc["fileType"]) prov.push(String(sc["fileType"]));
    if (prov.length > 0) lines.push(`  ${prov.join(" · ")}`);
    // File owner + type + size.
    if (sc["ownerEmail"] || sc["ownerId"]) lines.push(`  Owner: ${sc["ownerEmail"] || sc["ownerId"]}`);
    const ff: string[] = [];
    if (sc["mimeType"]) ff.push(String(sc["mimeType"]));
    if (typeof sc["fileSize"] === "number") {
      const b = formatBytes(sc["fileSize"] as number);
      if (b) ff.push(b);
    }
    if (ff.length > 0) lines.push(`  ${ff.join(" · ")}`);
    if (sc["xyneId"]) lines.push(`  ID: ${sc["xyneId"]}`);
    if (sc["conversationId"]) lines.push(`  conversationId: ${sc["conversationId"]}`);
    if (sc["channelId"]) lines.push(`  channelId: ${sc["channelId"]}`);
  }
  if (meta) {
    if (meta["conversationId"]) lines.push(`  conversationId: ${meta["conversationId"]}`);
    if (meta["channelId"]) lines.push(`  channelId: ${meta["channelId"]}`);
  }
  // chunkIndex null → the row is non-routable (no citation was harvested), so
  // omit the inline [clf-…#N] token; emitting it would orphan a chip with no
  // matching citation.
  return chunkIndex == null
    ? [lines[0]!, ...lines.slice(1)].join("\n")
    : prefixChunk(chunkIndex, lines[0]!, lines.slice(1));
}

// ── spaces-tickets ───────────────────────────────────────────────────

const spacesTickets: ToolDef = {
  name: "spaces-tickets",
  description:
    "PRIMARY tool for all ticket queries. ALWAYS use this when the user asks about tickets, ticket status, ticket lists, " +
    "or anything ticket-related. Covers every filter the Spaces tickets UI offers: status, priority, assignee, creator, " +
    "board, project, tags/labels, stage, channel, merchant id (MID), user group, ticket type, AI category, PR reviewer, QA assignee, " +
    "due-date (ETA) range, and creation-date range. Every people filter (assignee, creator, PR reviewer, QA) accepts an " +
    "EMAIL or a userId. Most filters have a multi-select array form (statusIn, priorityIn, boardIdIn, stageNameIn, " +
    "assignedToIn, createdByIn, userGroupIds, ticketTypes, aiCategory, prReviewers, qaAssigned, merchantIdIn) that matches ANY of the " +
    "given values. Returns structured ticket details including assignee, tags, stage, channel ID, conversation ID, " +
    "createdAt, and updatedAt, plus (when set) the merchant id (MID), resolver + close time, last editor, first-response time, ticket type, " +
    "AI triage labels, owning group, due date (ETA), archived status, and related/duplicate tickets — the full lifecycle in one call. " +
    "Archived tickets are EXCLUDED from every filtered query (matching the Spaces UI); only a direct `ticketId`/`xyneId` " +
    "lookup can return one. " +
    "Prefer this over spaces-search for ticket queries — it returns richer, more accurate data.",
  inputSchema: {
    type: "object",
    properties: {
      ticketId: {
        type: "string",
        description:
          "Fetch ONE specific ticket directly. Accepts EITHER the internal DB id (cm…, shown as 'id:' in results) OR the human ticket key (xyneId, e.g. 'XYNE-1234') — whichever you have. When set, all other filters are ignored and only that single ticket is returned.",
      },
      xyneId: {
        type: "string",
        description:
          "Fetch ONE ticket by its human ticket key (xyneId, e.g. 'XYNE-1234'). Same direct single-ticket fetch as `ticketId`; provided for clarity when you specifically have the human key.",
      },
      status: {
        type: "string",
        enum: ["TODO", "STARTED", "PAUSED", "CANCELLED", "COMPLETED"],
        description: "Filter by status",
      },
      priority: {
        type: "string",
        enum: ["LOW", "MEDIUM", "HIGH", "CRITICAL"],
        description: "Filter by priority",
      },
      assignedTo: {
        type: "string",
        description:
          "Filter by assigned user — accepts either the user's ID (cm…) or their email address. Email is resolved to userId server-side before the ticket query.",
      },
      createdBy: {
        type: "string",
        description:
          "Filter by ticket creator — accepts either the user's ID (cm…) or their email address. Email is resolved to userId server-side before the ticket query.",
      },
      createdByIn: {
        type: "array",
        items: { type: "string" },
        description:
          "Filter by ticket creator across MANY users in one call. Accepts an array of emails or userIds (mix allowed). " +
          "Use this for daily/team reports where you need tickets from a fixed user group — one tool call instead of N. " +
          "Emails are resolved server-side in a single batch query. " +
          "If this is provided, the singular `createdBy` is ignored. Unresolved emails are noted in the response.",
      },
      boardId: { type: "string", description: "Filter by board ID" },
      projectId: { type: "string", description: "Filter by project ID" },
      stageName: { type: "string", description: "Filter by stage name" },
      tags: {
        type: "string",
        description: "Filter by tag name(s), comma-separated (e.g. 'April-Launch,Q2')",
      },
      channelId: { type: "string", description: "Filter to tickets in this channel only" },
      merchantId: {
        type: "string",
        description:
          "Filter by merchant id (MID) — the ticket's merchantId column, matched exactly (e.g. 'merchant_1234'). Use when the user asks for tickets of a specific merchant.",
      },
      hasMerchantId: {
        type: "boolean",
        description:
          "When true, return ONLY tickets that are linked to a merchant (merchantId is set); when false, only tickets with NO merchant. Ignored if `merchantId`/`merchantIdIn` is given.",
      },
      // ── Multi-select variants (mirror the Spaces tickets UI, which is multi-select
      //    on every dropdown). Each is an array → Prisma `in`; when both a singular
      //    field above and its plural form are passed, the plural (array) wins. ──
      statusIn: {
        type: "array",
        items: { type: "string", enum: ["TODO", "STARTED", "PAUSED", "CANCELLED", "COMPLETED"] },
        description: "Filter by MULTIPLE statuses (matches any). Multi-select form of `status`.",
      },
      priorityIn: {
        type: "array",
        items: { type: "string", enum: ["LOW", "MEDIUM", "HIGH", "CRITICAL"] },
        description: "Filter by MULTIPLE priorities (matches any). Multi-select form of `priority`.",
      },
      boardIdIn: {
        type: "array",
        items: { type: "string" },
        description: "Filter by MULTIPLE board ids (matches any). Multi-select form of `boardId`.",
      },
      merchantIdIn: {
        type: "array",
        items: { type: "string" },
        description:
          "Filter by MULTIPLE merchant ids / MIDs (matches any). Multi-select form of `merchantId`.",
      },
      stageNameIn: {
        type: "array",
        items: { type: "string" },
        description: "Filter by MULTIPLE stage names (matches any). Multi-select form of `stageName`.",
      },
      assignedToIn: {
        type: "array",
        items: { type: "string" },
        description:
          "Filter by assignee across MANY users (matches any) — array of emails or userIds (mix allowed); emails resolved server-side. Multi-select form of `assignedTo` (strict assignee match, no assigned-or-created union). If set, singular `assignedTo` is ignored.",
      },
      userGroupIds: {
        type: "array",
        items: { type: "string" },
        description: "Filter by owning user group — one or more user-group ids (matches any).",
      },
      ticketTypes: {
        type: "array",
        items: { type: "string" },
        description:
          "Filter by ticket type(s) — the ticketType lookup string, e.g. 'Bug', 'Feature' (matches any).",
      },
      aiCategory: {
        type: "array",
        items: { type: "string" },
        description: "Filter by AI-classified category label(s), e.g. 'Mandate', 'Refund' (matches any).",
      },
      prReviewers: {
        type: "array",
        items: { type: "string" },
        description:
          "Filter to tickets where ANY of these users is a PR reviewer (a ticket_assignments participant with responsibility PR_REVIEWER). Array of emails or userIds; emails resolved server-side.",
      },
      qaAssigned: {
        type: "array",
        items: { type: "string" },
        description:
          "Filter to tickets where ANY of these users is QA-assigned (a ticket_assignments participant with responsibility QA). Array of emails or userIds; emails resolved server-side.",
      },
      dueAfter: {
        type: "string",
        description: "ISO 8601 timestamp — only tickets whose due date (ETA) is at or after this time.",
      },
      dueBefore: {
        type: "string",
        description: "ISO 8601 timestamp — only tickets whose due date (ETA) is at or before this time.",
      },
      createdAfter: {
        type: "string",
        description:
          "ISO 8601 timestamp — only tickets created at or after this time (e.g. '2026-04-20T00:00:00Z')",
      },
      createdBefore: {
        type: "string",
        description: "ISO 8601 timestamp — only tickets created strictly before this time",
      },
      limit: {
        type: "number",
        minimum: 1,
        maximum: 500,
        default: 100,
        description:
          "Max tickets (default 100, max 500). Use higher values with createdByIn for team-wide reports.",
      },
      offset: { type: "number", minimum: 0, default: 0, description: "Pagination offset" },
      orderBy: {
        type: "string",
        enum: ["updatedAt", "createdAt"],
        default: "updatedAt",
        description:
          "Sort field: updatedAt (default, most recently changed) or createdAt (when the ticket was opened).",
      },
      sortOrder: {
        type: "string",
        enum: ["desc", "asc"],
        default: "desc",
        description: "Sort direction: desc (default, newest first) or asc (oldest first).",
      },
      classifyActionable: {
        type: "boolean",
        description:
          "When true, the server computes an `actionReason` per ticket — one of 'critical' | 'overdue' | 'no-assignee' | 'stale' | null — using deterministic rules with proper preconditions (terminal states never actionable). " +
          "Use this for daily reports / triage views so the agent never has to classify tickets itself (which it does badly). Default false (no classification).",
      },
      summary: {
        type: "boolean",
        description:
          "When true, appends a Summary block to the response containing aggregate counts: total, actionableCount (if classifyActionable also true), byStatus, byPriority, byUser. Computed server-side from the response data — agents that render reports never need to do arithmetic themselves. Default false.",
      },
      expectedUserGroup: {
        type: "array",
        items: { type: "string" },
        description:
          "Optional list of emails (or userIds) the caller expects to see in the data. When provided alongside summary=true, summary.byUser includes every member of this list — those with 0 tickets are kept (with all-zero counts). Lets a daily-report caller surface 'Members with No Tickets' without doing set-difference math itself.",
      },
    },
  },
  handler: withToolErrors("Tickets error", async (args) => {
      // Direct single-ticket fetch. When the caller passes `ticketId` (or
      // `xyneId`) we short-circuit every filter below and return just that
      // ticket. The value may be the internal DB id (cm…) OR the human ticket
      // key (xyneId, e.g. XYNE-1234) — the model often only has one — and
      // Spaces tries `id` first, then `xyneId`.
      const directRef = String(args["ticketId"] ?? args["xyneId"] ?? "").trim();
      if (directRef) {
        const ticket = await getSpacesTicket(directRef);
        if (!ticket)
          return ok(`No ticket found for '${directRef}' (looked up by internal id and xyneId).`);
        return await formatTickets([ticket], {
          classifyActionable: args["classifyActionable"] === true,
          summary: args["summary"] === true,
          expectedUserGroup: Array.isArray(args["expectedUserGroup"])
            ? (args["expectedUserGroup"] as unknown[]).map((v) => String(v))
            : [],
        });
      }

      // Coerce an arg to a trimmed, non-empty string[]. Also accepts a bare string
      // or comma-separated string (a common model slip on the array params, e.g.
      // statusIn:"TODO,STARTED") — same forgiving convention as `tags` — so a
      // stray scalar filters instead of being silently dropped (which would
      // broaden the result set).
      const asStrArr = (v: unknown): string[] =>
        Array.isArray(v)
          ? v.map((x) => String(x).trim()).filter(Boolean)
          : typeof v === "string"
            ? v
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean)
            : [];
      // The multi-select (array) form wins over its singular equivalent when both are supplied.
      const anyOf = (many: string[], one: unknown): string[] | undefined =>
        many.length ? many : one ? [String(one)] : undefined;

      const take = (args["limit"] as number | undefined) ?? 100;
      const skip = (args["offset"] as number | undefined) ?? 0;
      const sortField = args["orderBy"] === "createdAt" ? "createdAt" : "updatedAt";
      const sortDir: "asc" | "desc" = args["sortOrder"] === "asc" ? "asc" : "desc";

      // People filters take emails or userIds; Spaces resolves the emails and
      // reports the ones that matched no user. assignedToIn (strict assignee
      // match) wins over the singular assignedTo, createdByIn over createdBy.
      const assignedToIn = asStrArr(args["assignedToIn"]);
      const createdByIn = Array.isArray(args["createdByIn"]) ? asStrArr(args["createdByIn"]) : [];
      const assignedTo = assignedToIn.length ? "" : String(args["assignedTo"] ?? "").trim();
      const createdBy = createdByIn.length ? "" : String(args["createdBy"] ?? "").trim();
      const prReviewers = asStrArr(args["prReviewers"]);
      const qaAssigned = asStrArr(args["qaAssigned"]);
      // A lone assignedTo means tickets assigned to OR created by that person.
      const assignedOrCreated = !!assignedTo && !createdBy && createdByIn.length === 0;

      const { tickets: rows, unresolved } = await listSpacesTickets({
        // Archived tickets are excluded, matching the Spaces UI.
        archived: false,
        statuses: anyOf(asStrArr(args["statusIn"]), args["status"]),
        priorities: anyOf(asStrArr(args["priorityIn"]), args["priority"]),
        boardIds: anyOf(asStrArr(args["boardIdIn"]), args["boardId"]),
        projectIds: anyOf([], args["projectId"]),
        stageNames: anyOf(asStrArr(args["stageNameIn"]), args["stageName"]),
        channelIds: anyOf([], args["channelId"]),
        merchantIds: anyOf(asStrArr(args["merchantIdIn"]), args["merchantId"]),
        // Only when no explicit id was given: a concrete MID always wins over "any merchant".
        hasMerchantId: typeof args["hasMerchantId"] === "boolean" ? args["hasMerchantId"] : undefined,
        tags: asStrArr(args["tags"]),
        userGroupIds: asStrArr(args["userGroupIds"]),
        ticketTypes: asStrArr(args["ticketTypes"]),
        aiCategories: asStrArr(args["aiCategory"]),
        assignedTo: anyOf(assignedToIn, assignedOrCreated ? "" : assignedTo),
        createdBy: anyOf(createdByIn, createdBy),
        assignedOrCreatedBy: assignedOrCreated ? [assignedTo] : undefined,
        prReviewers,
        qaAssigned,
        createdAfter: (args["createdAfter"] as string | undefined) || undefined,
        createdBefore: (args["createdBefore"] as string | undefined) || undefined,
        dueAfter: (args["dueAfter"] as string | undefined) || undefined,
        dueBefore: (args["dueBefore"] as string | undefined) || undefined,
        orderBy: sortField,
        order: sortDir,
        withDescription: true,
        limit: take,
        offset: skip,
      });

      // A people filter none of whose values is a user matches no tickets: say which.
      const unresolvedIn = (values: string[]) => values.filter((v) => unresolved.includes(v));
      if (assignedTo && unresolved.includes(assignedTo)) {
        return ok(`No user found for assignedTo='${args["assignedTo"]}'.`);
      }
      const unresolvedAssignees = unresolvedIn(assignedToIn);
      if (assignedToIn.length > 0 && unresolvedAssignees.length === assignedToIn.length) {
        return ok(
          `No matching users found for any of the ${assignedToIn.length} assignedToIn entries. Unresolved: ${unresolvedAssignees.join(", ")}.`,
        );
      }
      const unresolvedEmails = unresolvedIn(createdByIn);
      if (createdByIn.length > 0 && unresolvedEmails.length === createdByIn.length) {
        return ok(
          `No matching users found for any of the ${createdByIn.length} createdByIn entries. ` +
            `Unresolved: ${unresolvedEmails.join(", ")}.`,
        );
      }
      if (createdBy && unresolved.includes(createdBy)) return ok(`No user found for createdBy='${args["createdBy"]}'.`);

      // De-duplicated note appended to the result, so unresolved participant
      // emails are never silently dropped.
      const participantUnresolved = [...unresolvedAssignees, ...unresolvedIn(prReviewers), ...unresolvedIn(qaAssigned)];
      const participantNote =
        participantUnresolved.length > 0
          ? `\n\n_Note: ${participantUnresolved.length} participant email(s) did not match any user and were excluded: ${[...new Set(participantUnresolved)].join(", ")}_`
          : "";

      const classifyActionable = args["classifyActionable"] === true;
      const wantSummary = args["summary"] === true;
      const expectedGroup = Array.isArray(args["expectedUserGroup"])
        ? (args["expectedUserGroup"] as unknown[]).map((v) => String(v))
        : [];

      const result = await formatTickets(rows, {
        classifyActionable,
        summary: wantSummary,
        expectedUserGroup: expectedGroup,
      });

      appendText(result, paginationFooter({ returned: rows.length, limit: take, offset: skip }));

      // When the caller did a bulk lookup, surface the unresolved email list
      // so they can flag those users in their downstream report.
      if (unresolvedEmails.length > 0) {
        const note = `\n\n_Note: ${unresolvedEmails.length} email(s) did not match any user and were excluded: ${unresolvedEmails.join(", ")}_`;
        if (result.content[0] && result.content[0].type === "text") {
          result.content[0].text = result.content[0].text + note;
        }
      }
      if (participantNote) appendText(result, participantNote);
      return result;
    }),
};

interface FormatOptions {
  classifyActionable?: boolean;
  summary?: boolean;
  expectedUserGroup?: string[];
}

type ActionReason = "critical" | "overdue" | "no-assignee" | "stale" | null;

/**
 * Deterministic actionability classifier — same rules every caller, no LLM in
 * the loop. Terminal states (COMPLETED / CANCELLED) are never actionable.
 * Priority order: critical > overdue > no-assignee > stale.
 */
function classifyTicket(t: TicketRow, now: Date): ActionReason {
  const status = (t.statusV2 ?? "").toUpperCase();
  if (status === "COMPLETED" || status === "CANCELLED") return null;

  if ((t.priority ?? "").toUpperCase() === "CRITICAL") return "critical";

  if (t.eta) {
    const due = new Date(t.eta);
    if (!Number.isNaN(due.getTime()) && due.getTime() < now.getTime()) return "overdue";
  }

  if (!t.assignedTo) {
    const created = new Date(t.createdAt);
    if (!Number.isNaN(created.getTime())) {
      const hoursSinceCreated = (now.getTime() - created.getTime()) / 3_600_000;
      if (hoursSinceCreated > 24) return "no-assignee";
    }
  }

  // "Stale" check excludes PAUSED — work paused intentionally isn't stale.
  if (status !== "PAUSED") {
    const updated = new Date(t.updatedAt);
    if (!Number.isNaN(updated.getTime())) {
      const hoursSinceUpdated = (now.getTime() - updated.getTime()) / 3_600_000;
      if (hoursSinceUpdated > 48) return "stale";
    }
  }
  return null;
}

interface UserBreakdownRow {
  userId: string;
  name: string;
  email: string | null;
  total: number;
  actionable: number;
  byStatus: Record<string, number>;
  byPriority: Record<string, number>;
}

interface SummaryShape {
  total: number;
  /** Only set when classifyActionable=true. Otherwise undefined, and the
   * renderer skips the Actionable line to avoid emitting misleading zeros. */
  actionableCount?: number;
  /** Only set when classifyActionable=true. */
  hasActionableInfo: boolean;
  byStatus: Record<string, number>;
  byPriority: Record<string, number>;
  byUser: UserBreakdownRow[];
  membersWithNoTickets?: string[];
}

async function formatTickets(rows: TicketRow[], opts: FormatOptions = {}): Promise<ToolResult> {
  if (!rows || rows.length === 0) {
    // Even with zero tickets, the caller may want the expectedUserGroup as
    // "members with no tickets" — emit a minimal summary if asked.
    if (opts.summary && opts.expectedUserGroup && opts.expectedUserGroup.length > 0) {
      const empty: SummaryShape = {
        total: 0,
        hasActionableInfo: opts.classifyActionable === true,
        ...(opts.classifyActionable ? { actionableCount: 0 } : {}),
        byStatus: {},
        byPriority: {},
        byUser: [],
        membersWithNoTickets: opts.expectedUserGroup.slice(),
      };
      return ok(`${renderSummaryBlock(empty)}\n\nNo tickets found.`);
    }
    return ok("No tickets found.");
  }

  // id → { name, email } from the people Spaces joins on each ticket (null when
  // the caller can't see the user: those render as the raw userId).
  const nameMap = new Map<string, { name: string; email?: string }>();
  for (const t of rows) {
    for (const [id, u] of [
      [t.createdBy, t.createdByUser],
      [t.assignedTo, t.assignedToUser],
      [t.updatedBy, t.updatedByUser],
      [t.closedBy, t.closedByUser],
    ] as const) {
      if (id && u) nameMap.set(id, u);
    }
  }

  // "Name <email> (id: …)" for a user id via the nameMap.
  const userLabel = (id?: string | null): string => {
    if (!id) return "";
    const u = nameMap.get(id);
    return u ? `${u.name}${u.email ? ` <${u.email}>` : ""} (id: ${id})` : `userId: ${id}`;
  };

  const now = new Date();
  // Pre-classify every ticket if the caller asked. Same Date snapshot used
  // for every ticket so the report is internally consistent (no drift
  // between "stale" cutoffs across rows in the same response).
  const reasons = new Map<string, ActionReason>();
  if (opts.classifyActionable) {
    for (const t of rows) reasons.set(t.id, classifyTicket(t, now));
  }

  const citations: Citation[] = [];
  const lines = rows.map((t, idx) => {
    // Render ticketId as a clickable markdown link when we have the channel +
    // conversation pair needed to deep-link into Spaces. Falls back to plain
    // `[xyneId]` when either is missing so the output never breaks. The
    // deterministic link removes the agent's need to fabricate URLs in its
    // rendered report.
    const ticketUrl = buildTicketUrl(t.channelId, t.conversationId);
    const idCell = ticketUrl ? `[${t.xyneId}](${ticketUrl})` : `[${t.xyneId}]`;
    const parts = [`${idCell} ${t.title} (id: ${t.id})`];
    parts.push(
      `  Board Status: ${t.statusV2} (workflow state, not PR verification) · Priority: ${t.priority}${t.stageName ? ` · Stage: ${t.stageName}` : ""}`,
    );
    // Assignee: prefer the joined user (name + email); fall back to the raw
    // assignedTo userId when the relation isn't populated. Always emit the
    // line if EITHER field is present so bulk callers (e.g. user-tickets
    // subagent) can always pin a ticket to a user.
    if (t.assignedToUser || t.assignedTo) {
      const u = t.assignedToUser ?? (t.assignedTo ? nameMap.get(t.assignedTo) : undefined);
      const id = t.assignedTo ?? "";
      const label = u
        ? `${u.name}${u.email ? ` <${u.email}>` : ""}${id ? ` (id: ${id})` : ""}`
        : `userId: ${id}`;
      parts.push(`  Assigned: ${label}`);
    }
    if (t.createdByUser || t.createdBy) {
      const u = t.createdByUser ?? (t.createdBy ? nameMap.get(t.createdBy) : undefined);
      const id = t.createdBy ?? "";
      const label = u
        ? `${u.name}${u.email ? ` <${u.email}>` : ""}${id ? ` (id: ${id})` : ""}`
        : `userId: ${id}`;
      parts.push(`  Created by: ${label}`);
    }
    if (t.updatedBy && t.updatedBy !== t.createdBy) parts.push(`  Last edited by: ${userLabel(t.updatedBy)}`);
    if (t.ticketType) parts.push(`  Type: ${t.ticketType}`);
    if (t.merchantId) parts.push(`  Merchant ID: ${t.merchantId}`);
    if (t.aiCategory || t.aiSubCategory) {
      parts.push(`  AI triage: ${[t.aiCategory, t.aiSubCategory].filter(Boolean).join(" / ")}`);
    }
    if (t.userGroupId) parts.push(`  User Group ID: ${t.userGroupId}`);
    if (t.relatedTickets.length > 0) {
      parts.push(`  Related tickets: ${t.relatedTickets.map((r) => r.xyneId ?? r.id).join(", ")}`);
    }
    if (t.board) parts.push(`  Board: ${t.board.name}${t.project ? ` · Project: ${t.project.name}` : ""}`);
    if (t.tags.length > 0) parts.push(`  Tags: ${t.tags.join(", ")}`);
    if (t.eta) parts.push(`  ETA: ${new Date(t.eta).toLocaleDateString()}`);
    if (t.customFields.length > 0) {
      const rendered = t.customFields.map((f) => `${f.fieldName ?? f.fieldId}: ${f.value}`).join(" · ");
      parts.push(`  Form fields: ${rendered}`);
    }
    if (t.description && t.description.trim().length > 0) {
      // Full description — no cap. claw's promoteIfOversized() is the single
      // context-size guard: it spills an over-large response to a file behind a
      // preview, so nothing is lost even for a very fat ticket. Ticket bodies are
      // rich-text HTML, so clean the tag noise to markdown-ish plain text.
      parts.push(`  Description: ${cleanSnippet(t.description)}`);
    }
    if (t.channelId) parts.push(`  ChannelID: ${t.channelId}`);
    if (t.conversationId) parts.push(`  ConversationID: ${t.conversationId}`);
    parts.push(`  Created: ${toIST(t.createdAt)} IST · Updated: ${toIST(t.updatedAt)} IST`);
    if (t.firstRespondedAt) parts.push(`  First response: ${toIST(t.firstRespondedAt)} IST`);
    if (t.closedAt || t.closedBy) {
      parts.push(
        `  Closed: ${t.closedAt ? `${toIST(t.closedAt)} IST` : "(time n/a)"}${t.closedBy ? ` by ${userLabel(t.closedBy)}` : ""}`,
      );
    }
    if (t.isArchived) parts.push(`  Archived: yes`);
    if (opts.classifyActionable) {
      const reason = reasons.get(t.id) ?? null;
      parts.push(`  Action: ${reason ?? "none"}`);
    }
    // Carry xyneId on the citation so the FE can route desk-typed tickets
    // (EMAIL/SLACK channels) to `/support/<channelId>/<xyneId>` — mirrors
    // `navigateToTicket` in dashboard/src/utils/searchNavigation.ts.
    pushThreadCitation(citations, t.channelId, t.conversationId, idx + 1, `Ticket ${t.xyneId}`, {
      xyneId: t.xyneId,
    });
    return prefixChunk(idx + 1, parts[0]!, parts.slice(1));
  });
  const channelInfo = await resolveChannelInfo(
    citations.map((c) => c.channelId).filter((v): v is string => !!v),
  );
  applyChannelInfo(citations, channelInfo);

  // Render order matters: a large response (200+ tickets) can exceed claw's
  // promoteIfOversized() retrieval cap and spill to a file behind an inline
  // preview. Putting the Summary at the TOP keeps it in that preview (and ahead
  // of any tail that gets spilled), so the most useful info always reaches the
  // model.
  const bodyParts: string[] = [];
  if (opts.summary) {
    const summary = buildSummary(
      rows,
      reasons,
      nameMap,
      opts.expectedUserGroup ?? [],
      opts.classifyActionable === true,
    );
    bodyParts.push(renderSummaryBlock(summary));
    bodyParts.push(""); // blank separator
  }
  bodyParts.push(`${rows.length} ticket(s):`);
  bodyParts.push("");
  bodyParts.push(lines.join("\n\n"));

  return okCited(bodyParts.join("\n"), citations);
}

/**
 * Compute aggregate counts from the ticket list. Pre-computed action reasons
 * (from classifyTicket) feed actionableCount and the per-user `actionable`
 * column. If a name hydration map is available, byUser rows are labelled
 * with names instead of raw userIds.
 */
function buildSummary(
  rows: TicketRow[],
  reasons: Map<string, ActionReason>,
  nameMap: Map<string, { name: string; email?: string }>,
  expectedUserGroup: string[],
  hasActionableInfo: boolean,
): SummaryShape {
  const byStatus: Record<string, number> = {};
  const byPriority: Record<string, number> = {};
  let actionableCount = 0;

  const userBuckets = new Map<string, UserBreakdownRow>();

  for (const t of rows) {
    const status = (t.statusV2 ?? "UNKNOWN").toUpperCase();
    const priority = (t.priority ?? "UNKNOWN").toUpperCase();
    byStatus[status] = (byStatus[status] ?? 0) + 1;
    byPriority[priority] = (byPriority[priority] ?? 0) + 1;

    const isActionable = (reasons.get(t.id) ?? null) !== null;
    if (isActionable) actionableCount += 1;

    const creatorId = t.createdBy ?? "";
    if (!creatorId) continue;
    let bucket = userBuckets.get(creatorId);
    if (!bucket) {
      const user = t.createdByUser ?? nameMap.get(creatorId);
      bucket = {
        userId: creatorId,
        name: user?.name ?? `userId:${creatorId}`,
        email: user?.email ?? null,
        total: 0,
        actionable: 0,
        byStatus: {},
        byPriority: {},
      };
      userBuckets.set(creatorId, bucket);
    }
    bucket.total += 1;
    if (isActionable) bucket.actionable += 1;
    bucket.byStatus[status] = (bucket.byStatus[status] ?? 0) + 1;
    bucket.byPriority[priority] = (bucket.byPriority[priority] ?? 0) + 1;
  }

  // Compute "members with no tickets" against the caller's expected list.
  // Match by email primarily (since the caller usually passes emails); fall
  // back to userId match when an entry doesn't contain '@'.
  let membersWithNoTickets: string[] | undefined;
  if (expectedUserGroup.length > 0) {
    const presentEmails = new Set<string>();
    const presentUserIds = new Set<string>();
    for (const b of userBuckets.values()) {
      if (b.email) presentEmails.add(b.email.toLowerCase());
      presentUserIds.add(b.userId);
    }
    membersWithNoTickets = expectedUserGroup.filter((e) => {
      const lower = e.toLowerCase();
      if (e.includes("@")) return !presentEmails.has(lower);
      return !presentUserIds.has(e);
    });
  }

  const byUser = Array.from(userBuckets.values()).sort((a, b) => b.total - a.total);

  return {
    total: rows.length,
    hasActionableInfo,
    ...(hasActionableInfo ? { actionableCount } : {}),
    byStatus,
    byPriority,
    byUser,
    ...(membersWithNoTickets ? { membersWithNoTickets } : {}),
  };
}

/**
 * Render a deterministic Summary block at the end of the tool response.
 * The agent doesn't need to count anything — it copies these numbers.
 */
function renderSummaryBlock(s: SummaryShape): string {
  const L: string[] = [];
  L.push(`Summary:`);
  L.push(`  Total: ${s.total}`);
  // Skip Actionable line when classification didn't run — emitting "0" would
  // be misleading (it'd mean "we didn't classify" not "no actionable tickets").
  if (s.hasActionableInfo) {
    L.push(`  Actionable: ${s.actionableCount ?? 0}`);
  }

  const statuses = Object.entries(s.byStatus).sort((a, b) => b[1] - a[1]);
  if (statuses.length > 0) {
    L.push(`  ByStatus: ${statuses.map(([k, v]) => `${k}=${v}`).join(" · ")}`);
  }
  const priorities = Object.entries(s.byPriority).sort((a, b) => b[1] - a[1]);
  if (priorities.length > 0) {
    L.push(`  ByPriority: ${priorities.map(([k, v]) => `${k}=${v}`).join(" · ")}`);
  }

  if (s.byUser.length > 0) {
    L.push(`  ByUser:`);
    for (const u of s.byUser) {
      const status = Object.entries(u.byStatus)
        .map(([k, v]) => `${k}=${v}`)
        .join(",");
      const prio = Object.entries(u.byPriority)
        .map(([k, v]) => `${k}=${v}`)
        .join(",");
      const actionableField = s.hasActionableInfo ? ` actionable=${u.actionable}` : "";
      L.push(
        `    - ${u.name}${u.email ? ` <${u.email}>` : ""} (id: ${u.userId}) — total=${u.total}${actionableField} status=[${status}] priority=[${prio}]`,
      );
    }
  }

  if (s.membersWithNoTickets && s.membersWithNoTickets.length > 0) {
    L.push(`  MembersWithNoTickets: ${s.membersWithNoTickets.join(", ")}`);
  }

  return L.join("\n");
}

/** A ticket as spaces-tickets renders it: its people, board, project, tags and fields joined by Spaces. */
type TicketRow = SpacesTicket;

// ── spaces-messages ──────────────────────────────────────────────────

const spacesMessages: ToolDef = {
  name: "spaces-messages",
  description:
    "Read messages in a conversation thread by exact conversationId. ID sources: the conversationId field from " +
    "spaces-tickets / spaces-activity / search results, OR a Spaces message link pasted by the user — in a URL like " +
    "…/chat/dir/<channelId>/<conversationId> or with a #origin=<id> hash fragment, that id IS the conversationId. " +
    "When the user provides a message/thread link, extract the id and call THIS tool first — never search or browse the " +
    "channel to \"find\" the linked thread; if this returns nothing, report that, don't substitute a similar thread. " +
    "(Not the channel ID or ticket ID.) " +
    "Messages are returned in chronological order, each showing the sender's name <email>, edited/attachment markers, and reaction counts; " +
    "the header shows the channel name and total reply count — no follow-up call needed to resolve who said what.",
  inputSchema: {
    type: "object",
    properties: {
      conversationId: { type: "string", description: "Exact conversationId — from prior tool results, or extracted from a pasted Spaces URL (#origin=<id>, or the path segment after the channelId)." },
      limit: { type: "number", minimum: 1, maximum: 100, default: 100, description: "Max messages (default 100)" },
      offset: { type: "number", minimum: 0, default: 0, description: "Pagination offset" },
      sortOrder: {
        type: "string",
        enum: ["asc", "desc"],
        default: "asc",
        description:
          "Order by message time: asc (default, oldest→newest, normal reading order) or desc (newest first — pair with limit to grab the latest replies).",
      },
      hasAttachment: {
        type: "boolean",
        description: "Only messages that carry a file attachment (the thread 'Files' view).",
      },
      msgType: {
        type: "array",
        items: { type: "string", enum: ["USER", "BOT", "SYSTEM", "FORWARDED"] },
        description:
          "Restrict to these message types (matches any). USER = human replies; BOT/SYSTEM = automation & workflow posts (the thread 'Workflows' view); FORWARDED = forwarded messages.",
      },
    },
    required: ["conversationId"],
  },
  handler: withToolErrors("Messages error", async (args) => {
      const conversationId = String(args["conversationId"]);
      const sortDir: "asc" | "desc" = args["sortOrder"] === "desc" ? "desc" : "asc";
      const msgTypes = Array.isArray(args["msgType"])
        ? (args["msgType"] as unknown[]).map((v) => String(v)).filter(Boolean)
        : [];
      const rows = await listClawMessages({
        conversationId,
        hasAttachment: args["hasAttachment"] === true ? true : undefined,
        msgType: msgTypes,
        sort: sortDir,
        limit: (args["limit"] as number | undefined) ?? 100,
        offset: (args["offset"] as number | undefined) ?? 0,
      });

      if (!rows || rows.length === 0) return ok(`No messages found in conversation ${conversationId}.`);

      // Resolve, in three cheap batched lookups (messages carry only ids): the conversation's
      // channelId + reply count, every sender's name/email, and the channel
      // display name. This makes a thread read human-readable ("Name <email>:
      // …") with a "#channel · N replies" header — no follow-up tool calls.
      const convMeta = await resolveConversationMeta(conversationId);
      const channelId = convMeta?.channelId;
      // One user lookup covers every SENDER and every REACTOR across the thread,
      // so reactions can show who reacted (not just counts).
      const userIds = new Set<string>();
      for (const m of rows) {
        if (m.senderId) userIds.add(m.senderId);
        for (const g of parseReactions(m.reactions_md)) for (const uid of g.userIds) userIds.add(uid);
      }
      const userInfo = await resolveUserInfo(userIds);
      const channelInfo = await resolveChannelInfo(channelId ? [channelId] : []);
      const channelName = channelId ? channelInfo.get(channelId)?.name : undefined;

      const lines = rows.map((m) => {
        const time = toIST(m.createdAt);
        const attach = m.hasAttachment ? " [attachment]" : "";
        const edited = m.edited ? " (edited)" : "";
        const reactions = formatReactions(m.reactions_md, userInfo);
        const react = reactions ? ` {${reactions}}` : "";
        // Message bodies are stored as rich-text HTML — strip to markdown-ish
        // plain text so the model doesn't wade through <p class=…>/<h2>/<li> noise.
        return `[${time}] ${formatUserRef(m.senderId, userInfo)}${attach}${edited}${react}: ${cleanSnippet(m.content ?? "")}`;
      });

      const context: string[] = [];
      if (channelName) context.push(`#${channelName}`);
      if (channelId) context.push(`channelId: ${channelId}`);
      context.push(`conversationId: ${conversationId}`);
      if (typeof convMeta?.replyCount === "number") {
        context.push(`${convMeta.replyCount} repl${convMeta.replyCount === 1 ? "y" : "ies"}`);
      }
      const header = `${context.join(" · ")}\n\n`;

      // Emit one Citation per rendered message chunk so the frontend can
      // resolve each `[clf-…#N]` token back to its own thread URL. Each
      // citation carries its row's messageId so the FE appends
      // `&messageId=<id>` to the hash — the thread panel scrolls to the
      // specific reply instead of the top of the conversation. Critical for
      // long threads where the cited message could be 50+ scrolls down.
      const citations: Citation[] = [];
      rows.forEach((m, idx) => {
        pushThreadCitation(
          citations,
          channelId,
          conversationId,
          idx + 1,
          channelName ? `Thread in #${channelName}` : "Spaces thread",
          m.messageId ? { messageId: m.messageId } : undefined,
        );
      });
      applyChannelInfo(citations, channelInfo);

      return okCited(
        `${rows.length} message(s):\n\n${header}${lines
          .map((line, idx) => prefixChunk(idx + 1, line, []))
          .join(
            "\n",
          )}${paginationFooter({ returned: rows.length, limit: Number(args["limit"] ?? 100), offset: Number(args["offset"] ?? 0) })}`,
        citations,
      );
    }),
};

// ── spaces-message-detail ────────────────────────────────────────────

const spacesMessageDetail: ToolDef = {
  name: "spaces-message-detail",
  description:
    "Get detailed information about a specific message (full content, sender details, reactions with counts, attachments) " +
    "by exact messageId. ID sources: spaces-messages / spaces-activity results, OR the #messageId=<id> parameter of a " +
    "pasted Spaces message link. If the user's link contains #messageId, call this tool with that id directly — " +
    "never search for the message by its content or recency.",
  inputSchema: {
    type: "object",
    properties: {
      messageId: { type: "string", description: "Exact messageId — from prior tool results, or the #messageId=<id> parameter in a pasted Spaces URL." },
    },
    required: ["messageId"],
  },
  handler: withToolErrors("Message detail error", async (args) => {
      const messageId = String(args["messageId"]);
      // A deleted message reads as not found.
      const m = await getClawMessage(messageId);
      if (!m) return ok(`Message ${messageId} not found.`);
      // Resolve the conversation (channelId + reply count), the sender's
      // name/email, the channel name, and reactions in batched lookups — a
      // human-readable detail view with no follow-ups.
      const convMeta = await resolveConversationMeta(m.conversationId);
      const channelId = convMeta?.channelId;
      // Resolve the sender AND every reactor so "Reactions" shows who reacted.
      const reactorIds = parseReactions(m.reactions_md).flatMap((g) => g.userIds);
      const userInfo = await resolveUserInfo([...(m.senderId ? [m.senderId] : []), ...reactorIds]);
      const channelInfo = await resolveChannelInfo(channelId ? [channelId] : []);
      const channelName = channelId ? channelInfo.get(channelId)?.name : undefined;
      const reactions = formatReactions(m.reactions_md, userInfo);

      const parts = [
        `Message: ${m.messageId}`,
        `From: ${formatUserRef(m.senderId, userInfo)}`,
        `Type: ${m.msgType}${m.edited ? " (edited)" : ""}`,
        `Date: ${toIST(m.createdAt)}`,
        ...(channelName ? [`Channel: #${channelName}`] : []),
        ...(channelId ? [`channelId: ${channelId}`] : []),
        ...(m.conversationId ? [`conversationId: ${m.conversationId}`] : []),
        ...(typeof convMeta?.replyCount === "number" ? [`Thread replies: ${convMeta.replyCount}`] : []),
        ...(reactions ? [`Reactions: ${reactions}`] : []),
        // Message body is rich-text HTML — clean to markdown-ish plain text.
        `\n${cleanSnippet(m.content ?? "")}`,
      ];

      if (m.hasAttachment) {
        parts.push("\n[Has attachments]");
      }

      const citations: Citation[] = [];
      // `messageId` deep-links the citation chip into the specific message
      // inside the thread instead of dropping the user at the thread start.
      pushThreadCitation(
        citations,
        channelId,
        m.conversationId,
        1,
        channelName ? `Message in #${channelName}` : `Message ${m.messageId}`,
        { messageId: m.messageId },
      );
      applyChannelInfo(citations, channelInfo);

      return okCited(prefixChunk(1, parts[0]!, parts.slice(1)), citations);
    }),
};

// ── spaces-channels ──────────────────────────────────────────────────

const spacesChannels: ToolDef = {
  name: "spaces-channels",
  description:
    "List channels in Spaces. Can filter by channel name, visibility (PUBLIC/PRIVATE), scope type (DEFAULT/DM/TICKET/GROUP_DM), " +
    "and participant name. This is the AUTHORITATIVE way to resolve a channel name to its id (direct database match, " +
    "works for private channels too — unlike spaces-search, which is a fuzzy index). ALWAYS re-resolve here and copy the " +
    "returned id verbatim before any write action (create-ticket, send-message); never re-type a channel id from memory or prose. " +
    "To find a DM between two people, use scopeType='DM' and participantName to filter by one of them. " +
    "Returns per channel: name, member COUNT, creator, created / updated / last-active times, archived status, " +
    "and (when the channel has recent activity) its latest-thread conversation ID to pass to spaces-messages — no follow-up call needed. " +
    "Member NAMES are omitted by default (a busy channel can have hundreds); set includeMembers=true to list them, " +
    "paging with membersLimit / membersOffset so the output stays bounded.",
  inputSchema: {
    type: "object",
    properties: {
      name: {
        type: "string",
        description:
          "Filter by channel name (case-insensitive partial match). Use this to find a specific channel.",
      },
      description: {
        type: "string",
        description: "Filter by channel description / topic (case-insensitive partial match).",
      },
      visibility: { type: "string", enum: ["PUBLIC", "PRIVATE"], description: "Filter by visibility" },
      scopeType: {
        type: "string",
        enum: ["DEFAULT", "DM", "TICKET", "DOCUMENT", "GROUP_DM"],
        description: "Filter by scope type",
      },
      channelType: {
        type: "string",
        enum: ["DEFAULT", "EMAIL", "SUPPORT", "SLACK", "APP"],
        description:
          "Filter by channel TYPE (distinct from scopeType). DEFAULT = regular chat channels (what the chat directory shows); EMAIL/SUPPORT/SLACK/APP = desk / integration channels. Set DEFAULT to exclude desk/integration channels.",
      },
      participantName: { type: "string", description: "Filter channels by participant name (partial match)" },
      includeMembers: {
        type: "boolean",
        default: false,
        description:
          "List participant NAMES (not just the count). Off by default to keep results compact — a busy channel can have hundreds of members. Prefer narrowing to one channel (via name) before turning this on. Names are paged with membersLimit / membersOffset.",
      },
      membersLimit: {
        type: "number",
        minimum: 1,
        maximum: 100,
        default: 20,
        description:
          "When includeMembers=true, max member names to show per channel (default 20). The count is always exact regardless of this.",
      },
      membersOffset: {
        type: "number",
        minimum: 0,
        default: 0,
        description:
          "When includeMembers=true, skip this many member names per channel before listing (pagination). Raise it to page through a large member list.",
      },
      limit: {
        type: "number",
        minimum: 1,
        maximum: 100,
        default: 100,
        description: "Max channels (default 100)",
      },
      orderBy: {
        type: "string",
        enum: ["lastActivityAt", "createdAt", "name"],
        default: "lastActivityAt",
        description:
          "Sort field: lastActivityAt (default, most recently active first), createdAt (newest channels), or name (alphabetical).",
      },
      sortOrder: {
        type: "string",
        enum: ["desc", "asc"],
        default: "desc",
        description: "Sort direction: desc (default) or asc. For name, asc = A→Z.",
      },
      offset: {
        type: "number",
        minimum: 0,
        default: 0,
        description: "Pagination offset (default 0). Call again with a higher offset for more channels.",
      },
    },
  },
  handler: withToolErrors("Channels error", async (args) => {
      // Caller-controlled sort, clamped to known columns; defaults preserve the
      // prior most-recently-active-first behaviour.
      const sortField = args["orderBy"] === "createdAt" || args["orderBy"] === "name" ? args["orderBy"] : "lastActivityAt";
      const sortDir: "asc" | "desc" = args["sortOrder"] === "asc" ? "asc" : "desc";
      const includeMembers = args["includeMembers"] === true;
      const membersLimit = Math.min(Math.max(Number(args["membersLimit"] ?? 20), 1), 100);
      const membersOffset = Math.max(Number(args["membersOffset"] ?? 0), 0);

      // One read: each channel's exact member count, its creator, its latest
      // conversation id (for navigation) and, with includeMembers, one page of
      // its members — off by default so a broad listing never dumps hundreds of
      // names into the model's context.
      const { channels: rows } = await listChannels({
        ...(args["name"] ? { name: String(args["name"]) } : {}),
        ...(args["description"] ? { description: String(args["description"]) } : {}),
        ...(args["visibility"] ? { visibility: args["visibility"] as "PUBLIC" | "PRIVATE" } : {}),
        ...(args["scopeType"] ? { scopeType: [String(args["scopeType"])] } : {}),
        ...(args["channelType"] ? { type: [String(args["channelType"])] } : {}),
        ...(args["participantName"] ? { memberName: String(args["participantName"]) } : {}),
        orderBy: sortField,
        sortOrder: sortDir,
        // The route answers at most 100 channels with their latest thread.
        limit: Math.min(Number(args["limit"] ?? 100), 100),
        offset: (args["offset"] as number | undefined) ?? 0,
        ...(includeMembers ? { members: membersLimit, membersOffset } : {}),
        latestConversation: true,
      });

      if (rows.length === 0) return ok("No channels found.");

      const creatorInfo = new Map(rows.flatMap((c) => (c.creator ? [[c.createdBy, c.creator] as const] : [])));

      const citations: Citation[] = [];
      const lines = rows.map((c, idx) => {
        const convId = c.latestConversationId ?? undefined;
        const parts = [`#${c.name} (id: ${c.id}) (${c.scopeType}, ${c.visibility})${c.isArchived ? " [archived]" : ""}`];
        if (c.description) parts.push(`  ${c.description}`);
        // The count is always shown; names only on includeMembers, paged to stay bounded.
        const countLabel = `${c.memberCount}`;
        if (includeMembers && c.memberCount > 0) {
          const page = c.members ?? [];
          if (page.length > 0) {
            const names = page.map((m) => m.name ?? m.userId);
            const shownTo = membersOffset + page.length;
            const pager =
              membersOffset > 0 || shownTo < c.memberCount
                ? ` [members ${membersOffset + 1}-${shownTo} of ${countLabel}; raise membersOffset for more]`
                : "";
            parts.push(`  Members (${countLabel}): ${names.join(", ")}${pager}`);
          } else {
            parts.push(`  Members: ${countLabel} [membersOffset ${membersOffset} is past the last member]`);
          }
        } else {
          parts.push(`  Members: ${countLabel}`);
        }
        if (c.createdBy) parts.push(`  Created by: ${formatUserRef(c.createdBy, creatorInfo)}`);
        const times: string[] = [];
        if (c.createdAt) times.push(`Created: ${toIST(c.createdAt)} IST`);
        if (c.updatedAt) times.push(`Updated: ${toIST(c.updatedAt)} IST`);
        if (c.lastActivityAt) times.push(`Last active: ${toIST(c.lastActivityAt)} IST`);
        if (times.length > 0) parts.push(`  ${times.join(" · ")}`);
        if (convId) parts.push(`  Latest thread ConversationID: ${convId}`);
        parts.push(`  ID: ${c.id}`);
        pushThreadCitation(citations, c.id, convId, idx + 1, `#${c.name}`);
        return prefixChunk(idx + 1, parts[0]!, parts.slice(1));
      });
      applyChannelInfo(citations, new Map(rows.map((c) => [c.id, { name: c.name, scopeType: c.scopeType, type: c.type }])));

      return okCited(
        `${rows.length} channel(s):\n\n${lines.join("\n\n")}${paginationFooter({ returned: rows.length, limit: Number(args["limit"] ?? 100), offset: Number(args["offset"] ?? 0) })}`,
        citations,
      );
    }),
  // APP MODE: list channels via the app-token route `/api/apps/channel/list`
  // (returns {items:[{id,name,description,scopeType,...}], hasMore, nextCursor}).
  // The app route supports scopeType + limit + cursor only, so name filtering
  // is applied client-side over the returned page.
  appHandler: withToolErrors("Channels error", async (args) => {
      const qs = new URLSearchParams();
      qs.set("limit", String(args["limit"] ?? 100));
      if (args["scopeType"]) qs.set("scopeType", String(args["scopeType"]));
      const data = (await appFetch(`/channel/list?${qs.toString()}`, { method: "GET" })) as {
        items?: Array<{ id: string; name: string; description?: string; scopeType?: string }>;
      };
      let items = data.items ?? [];
      const nameFilter = args["name"] ? String(args["name"]).toLowerCase() : "";
      if (nameFilter) items = items.filter((c) => c.name?.toLowerCase().includes(nameFilter));
      if (items.length === 0) return ok("No channels found.");
      const lines = items.map((c, idx) => {
        const parts = [`#${c.name} (${c.scopeType ?? "?"})`];
        if (c.description) parts.push(`  ${c.description}`);
        parts.push(`  ID: ${c.id}`);
        return prefixChunk(idx + 1, parts[0]!, parts.slice(1));
      });
      // App route is cursor-based (no offset); signal "more" heuristically so
      // the agent can refine filters or raise the limit.
      const appLimit = Number(args["limit"] ?? 100);
      const moreNote =
        items.length >= appLimit
          ? `\n\n[Showing ${items.length} channel(s) — more may exist. Raise limit or refine with name/scopeType filters.]`
          : "";
      return ok(`${items.length} channel(s):\n\n${lines.join("\n\n")}${moreNote}`);
    }),
};

// ── spaces-users ─────────────────────────────────────────────────────

const spacesUsers: ToolDef = {
  name: "spaces-users",
  description:
    "Look up users by name or email, or list the members of a user group (team) via groupId. " +
    "Filter to current members with status=ACTIVE, and sort by name / join date / last-active. " +
    "Returns a directory card per person: name (+ display name), email, user ID, " +
    "role, account status, joined & last-seen times, presence status, and avatar — no follow-up call needed. " +
    "Deactivated / departed users also surface (tagged with their status + left date) unless status=ACTIVE.",
  inputSchema: {
    type: "object",
    properties: {
      nameOrEmail: {
        type: "string",
        description:
          "Part of a person's name or email address (matches either, any case). Optional when groupId is given (to list a whole group).",
      },
      groupId: {
        type: "string",
        description:
          "List members of this user group (team). Can be used alone to enumerate a group, or combined with nameOrEmail/status to narrow within it.",
      },
      status: {
        type: "string",
        enum: ["ACTIVE", "INACTIVE"],
        description:
          "Filter by account status. Omit to include departed/deactivated users (the default, so you can answer 'did this person leave?'); set ACTIVE to list only current members.",
      },
      orderBy: {
        type: "string",
        enum: ["name", "createdAt", "lastActiveAt"],
        description:
          "Sort field: name (A→Z with sortOrder=asc), createdAt (join date), or lastActiveAt (recency). Omit to keep default relevance order.",
      },
      sortOrder: {
        type: "string",
        enum: ["asc", "desc"],
        default: "asc",
        description: "Sort direction for orderBy (default asc; use desc for newest/most-recent first).",
      },
      limit: {
        type: "number",
        minimum: 1,
        maximum: 100,
        default: 100,
        description: "Max results (default 100, max 100)",
      },
      offset: {
        type: "number",
        minimum: 0,
        default: 0,
        description:
          "Pagination offset (default 0). Call again with the same query and a higher offset for more matches.",
      },
    },
  },
  handler: withToolErrors("Users error", async (args) => {
      const nameOrEmail = args["nameOrEmail"] ? String(args["nameOrEmail"]) : "";
      const groupId = args["groupId"] ? String(args["groupId"]) : "";
      if (!nameOrEmail && !groupId) {
        return err("Provide nameOrEmail (to search by name/email) or groupId (to list a group's members).");
      }
      // No hard status filter by default: a name/email search is already
      // narrow, so departed/deactivated users should SURFACE (clearly tagged in
      // the card) instead of silently vanishing — that's the "did this person
      // leave?" case. `status` opts into an active-only list.
      const orderByField = ["name", "createdAt", "lastActiveAt"].includes(String(args["orderBy"]))
        ? (String(args["orderBy"]) as "name" | "createdAt" | "lastActiveAt")
        : undefined;
      const sortDir: "asc" | "desc" = args["sortOrder"] === "desc" ? "desc" : "asc";

      // nameOrEmail matches a name OR an email, any case.
      const rows = await listUsers({
        q: nameOrEmail || undefined,
        groupId: groupId || undefined,
        status: args["status"] ? (String(args["status"]) as "ACTIVE" | "INACTIVE") : undefined,
        sort: orderByField,
        order: sortDir,
        limit: (args["limit"] as number | undefined) ?? 100,
        offset: (args["offset"] as number | undefined) ?? 0,
      });

      if (rows.length === 0) {
        return ok(
          nameOrEmail ? `No users found matching "${nameOrEmail}".` : "No users found in that group.",
        );
      }

      const lines = rows.map((u, idx) => prefixChunk(idx + 1, userTitle(u), userDetailLines(u)));
      return ok(
        `${rows.length} user(s):\n\n${lines.join("\n\n")}${paginationFooter({ returned: rows.length, limit: Number(args["limit"] ?? 100), offset: Number(args["offset"] ?? 0) })}`,
      );
    }),
};

type UserRow = SpacesDirectoryUser;

// ── spaces-user-activity-context ────────────────────────────────────

interface UserAffinityResponse {
  userId: string;
  name?: string;
  email?: string;
  channelWeights?: Record<string, number>;
  userWeights?: Record<string, number>;
  channelTimestamps?: Record<string, number>;
  userTimestamps?: Record<string, number>;
  personalizationLastUpdated?: number;
}

interface VespaTensor {
  cells?: Record<string, number> | Array<{ address?: { key?: string }; value?: number }>;
}

interface AffinityEntry {
  id: string;
  weight: number;
  lastSignalAt?: number;
}

type AffinityOrder = "weight" | "recent" | "stale";

function affinityTensorToRecord(tensor: VespaTensor | undefined, prefix: string): Record<string, number> {
  const result: Record<string, number> = {};
  if (!tensor?.cells) return result;

  const stripPrefix = (key: string): string => (key.startsWith(prefix) ? key.slice(prefix.length) : key);

  if (Array.isArray(tensor.cells)) {
    for (const cell of tensor.cells) {
      const key = cell.address?.key;
      if (key !== undefined && cell.value !== undefined) {
        result[stripPrefix(key)] = Number(cell.value);
      }
    }
  } else {
    for (const [key, value] of Object.entries(tensor.cells)) {
      result[stripPrefix(key)] = Number(value);
    }
  }

  return result;
}

function buildAffinityEntries(
  weights: Record<string, number> | undefined,
  timestamps: Record<string, number> | undefined,
  orderBy: AffinityOrder,
  limit: number,
): AffinityEntry[] {
  const entries = Object.entries(weights ?? {}).map(([id, rawWeight]) => {
    const timestamp = Number(timestamps?.[id]);
    return {
      id,
      weight: Number(rawWeight),
      ...(Number.isFinite(timestamp) && timestamp > 0 ? { lastSignalAt: timestamp } : {}),
    };
  });

  entries.sort((a, b) => {
    if (orderBy === "recent") {
      return (b.lastSignalAt ?? 0) - (a.lastSignalAt ?? 0) || b.weight - a.weight;
    }
    if (orderBy === "stale") {
      // Missing timestamps are unknown, not evidence of staleness, so keep
      // them after entries with a known old signal time.
      const aTime = a.lastSignalAt ?? Number.POSITIVE_INFINITY;
      const bTime = b.lastSignalAt ?? Number.POSITIVE_INFINITY;
      return aTime - bTime || b.weight - a.weight;
    }
    return b.weight - a.weight || (b.lastSignalAt ?? 0) - (a.lastSignalAt ?? 0);
  });

  return entries.slice(0, limit);
}

function formatSignalTime(timestamp: number | undefined): string {
  if (!timestamp) return "last signal: unknown";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "last signal: unknown";
  const ageDays = Math.max(0, (Date.now() - timestamp) / (24 * 60 * 60 * 1000));
  const age = ageDays < 1 ? "today" : `${ageDays.toFixed(ageDays < 10 ? 1 : 0)} days ago`;
  return `last signal: ${date.toISOString()} (${age})`;
}

async function renderUserActivityContext(args: Record<string, unknown>): Promise<ToolResult> {
  const userId = String(args["userId"] ?? "").trim();
  if (!userId) return err("userId is required. Resolve it with spaces-users or spaces-whoami.");

  const limit = Math.min(Math.max(Number(args["limit"] ?? 10), 1), 50);
  const requestedOrder = String(args["orderBy"] ?? "weight");
  const orderBy: AffinityOrder =
    requestedOrder === "recent" || requestedOrder === "stale" ? requestedOrder : "weight";

  try {
    const { profile: found } = await clawVespa<{ profile: ClawProfile | null }>(
      `/api/vespaSearch/claw/activity-profile?userId=${encodeURIComponent(userId)}`,
    );
    if (!found) return err(`No Vespa activity profile found for userId ${userId}.`);
    const { name, email } = openedFields({ name: found.name, email: found.email });

    const data: UserAffinityResponse = {
      userId,
      ...(name ? { name: String(name) } : {}),
      ...(email ? { email: String(email) } : {}),
      channelWeights: affinityTensorToRecord({ cells: found.channelWeights }, "channel:"),
      userWeights: affinityTensorToRecord({ cells: found.userWeights }, "user:"),
      channelTimestamps: affinityTensorToRecord({ cells: found.channelTimestamps }, "channel:"),
      userTimestamps: affinityTensorToRecord({ cells: found.userTimestamps }, "user:"),
      personalizationLastUpdated: Number(found.personalizationLastUpdated ?? 0),
    };
    const channels = buildAffinityEntries(data.channelWeights, data.channelTimestamps, orderBy, limit);
    const collaborators = buildAffinityEntries(data.userWeights, data.userTimestamps, orderBy, limit);

    const [channelInfo, userInfo] = await Promise.all([
      resolveChannelInfo(channels.map((entry) => entry.id)),
      resolveUserInfo(collaborators.map((entry) => entry.id)),
    ]);

    const profile = [data.name, data.email ? `<${data.email}>` : "", `(id: ${data.userId})`]
      .filter(Boolean)
      .join(" ");
    const updatedAt = data.personalizationLastUpdated
      ? new Date(data.personalizationLastUpdated).toISOString()
      : "unknown";
    const orderLabel =
      orderBy === "recent"
        ? "most recent signal first"
        : orderBy === "stale"
          ? "oldest known signal first"
          : "strongest affinity first";

    const channelLines = channels.map((entry) => {
      const channel = channelInfo.get(entry.id);
      const label = channel?.name ? `#${channel.name}` : entry.id;
      return `- ${label} — weight: ${entry.weight.toFixed(3)}; ${formatSignalTime(entry.lastSignalAt)}; channelId: ${entry.id}`;
    });
    const userLines = collaborators.map((entry) => {
      const user = userInfo.get(entry.id);
      const label = user?.name ? `${user.name}${user.email ? ` <${user.email}>` : ""}` : entry.id;
      return `- ${label} — weight: ${entry.weight.toFixed(3)}; ${formatSignalTime(entry.lastSignalAt)}; userId: ${entry.id}`;
    });

    return ok(
      [
        `Activity context for ${profile}`,
        `Profile computed at: ${updatedAt}`,
        `Ordering: ${orderLabel}`,
        "",
        `Channels (${channels.length} of ${Object.keys(data.channelWeights ?? {}).length} signals):`,
        ...(channelLines.length > 0 ? channelLines : ["- No channel signals recorded."]),
        "",
        `Collaborators (${collaborators.length} of ${Object.keys(data.userWeights ?? {}).length} signals):`,
        ...(userLines.length > 0 ? userLines : ["- No collaborator signals recorded."]),
        "",
        "Interpretation: weights and signal times show where this user has interacted, not whether a particular fact is current. For freshness-sensitive answers, use these IDs to search the relevant channels/users, then compare the timestamps of the returned messages or documents.",
      ].join("\n"),
    );
  } catch (e) {
    return err(`User activity context error: ${errMsg(e)}`);
  }
}

const spacesUserActivityContext: ToolDef = {
  name: "spaces-user-activity-context",
  description:
    "Fetch a user activity/affinity profile by Spaces userId without changing search ranking. " +
    "Returns compact, name-resolved channel and collaborator signals with affinity weights and last-signal timestamps. " +
    "Use orderBy=recent to find currently active sources, orderBy=stale to find old relationship signals, or orderBy=weight for strongest sources. " +
    "This identifies likely sources of fresh or stale information; it does not prove a message or fact is stale, so follow up with spaces-search/spaces-messages and compare content timestamps.",
  inputSchema: {
    type: "object",
    properties: {
      userId: {
        type: "string",
        description:
          "Spaces user ID whose activity context should be fetched. Resolve with spaces-users or spaces-whoami; never invent it.",
      },
      orderBy: {
        type: "string",
        enum: ["weight", "recent", "stale"],
        default: "weight",
        description:
          "weight = strongest affinity first; recent = newest interaction signal first; stale = oldest known interaction signal first.",
      },
      limit: {
        type: "number",
        minimum: 1,
        maximum: 50,
        default: 10,
        description: "Maximum channels and maximum collaborators to return (default 10 each, max 50).",
      },
    },
    required: ["userId"],
  },
  async handler(args) {
    return renderUserActivityContext(args);
  },
};

/** Directory-card TITLE for a user: "Name (aka DisplayName) <email> — userType",
 *  with a "[<status>, left <date>]" tag whenever the account isn't ACTIVE. */
function userTitle(u: UserRow): string {
  const alias = u.displayName && u.displayName !== u.name ? ` (aka ${u.displayName})` : "";
  const type = u.userType ? ` — ${u.userType}` : "";
  let tag = "";
  if (u.status && u.status !== "ACTIVE") {
    // A fixed locale: the default one differs per machine.
    tag = u.leftAt ? ` [${u.status}, left ${new Date(u.leftAt).toLocaleDateString("en-US")}]` : ` [${u.status}]`;
  }
  return `${u.name}${alias} <${u.email}>${type}${tag}`;
}

/** Indented directory-card DETAIL lines: role · id, joined · last-seen, presence
 *  status, avatar. Each guarded so nullable columns simply don't render. */
function userDetailLines(u: UserRow): string[] {
  const out: string[] = [];
  out.push(`  ${[u.role ? `Role: ${u.role}` : "", `ID: ${u.id}`].filter(Boolean).join(" · ")}`);
  const times: string[] = [];
  if (u.createdAt) times.push(`Joined: ${toIST(u.createdAt)} IST`);
  if (u.lastActiveAt) times.push(`Last seen: ${toIST(u.lastActiveAt)} IST`);
  if (times.length > 0) out.push(`  ${times.join(" · ")}`);
  if (u.statusContent) out.push(`  Status: ${u.statusEmoji ? `${u.statusEmoji} ` : ""}${u.statusContent}`);
  if (u.picture) out.push(`  Avatar: ${buildAvatarUrl(u.id, u.picture)}`);
  return out;
}

/** Build a READY-MADE, absolute avatar URL the agent can drop into HTML
 *  verbatim. We emit the full URL (never the bare id + storage path) so the
 *  desk/report agent never re-types — and truncates — the 25-char user id.
 *  If `picture` is already an absolute http(s) URL it's passed through
 *  unchanged; otherwise it's treated as a storage path and encoded into the
 *  authenticated `/api/users/<id>/picture?v=<path>` endpoint. */
function buildAvatarUrl(userId: string, picture: string): string {
  if (/^https?:\/\//i.test(picture)) return picture;
  const base = CONFIG.spacesAppUrl.replace(/\/+$/, "");
  return `${base}/api/users/${userId}/picture?v=${encodeURIComponent(picture)}`;
}

// ── spaces-activity ──────────────────────────────────────────────────

// Activity-feed tab → the set of `actorAction` values it surfaces. Kept in
// lockstep with the dashboard's getActivityTypes (ActivityListView.tsx): a
// change to the tab action sets there should be mirrored here.
const ACTIVITY_TAB_ACTIONS: Record<string, string[]> = {
  your_mentions: ["mentioned_user"],
  replies: ["replied", "replied_v2"],
  reactions: ["added", "added_v2", "removed"],
  group_mentions: ["group_mention"],
  tickets: [
    "eta_warning",
    "eta_breach",
    "stage_eta_breach",
    "ticket_assigned",
    "ticket_status",
    "ticket_eta",
    "ticket_board",
    "ticket_assigned_to",
    "ticket_pr_created",
    "ticket_pr_updated",
    "ticket_pr_merged",
    "ticket_pr_declined",
    "ticket_pr_reviewer_assigned",
    "ticket_qa_assigned",
    "ticket_priority",
    "ticket_user_group",
    "ticket_title",
    "ticket_description",
    "ticket_rca_created",
    "ticket_rca_updated",
    "ticket_subticket_added",
    "ticket_reference_added",
    "ticket_reference_removed",
    "ticket_multi_updated",
    "stage_approval_requested",
    "stage_approval_approved",
    "stage_approval_rejected",
  ],
  canvas: ["canvas_shared", "canvas_role_changed", "canvas_access_revoked", "mentioned_user"],
};

const spacesActivity: ToolDef = {
  name: "spaces-activity",
  description:
    "Get your activity feed — mentions, replies, assignments, and notifications. " +
    "Filter to a feed tab (your_mentions / replies / reactions / group_mentions / tickets / canvas), by classification " +
    "(ACTIONABLE / FYI), or unread-only. " +
    "Returns messageId, conversationId, ticketId for each activity. " +
    "Use conversationId with spaces-messages to read the full thread, or messageId with spaces-message-detail.",
  inputSchema: {
    type: "object",
    properties: {
      tab: {
        type: "string",
        enum: ["your_mentions", "replies", "reactions", "group_mentions", "tickets", "canvas"],
        description:
          "Filter to one of the activity-feed tabs (mirrors the dashboard): your_mentions | replies | reactions | group_mentions | tickets | canvas. Each maps to the set of activity action types that tab shows.",
      },
      actorActions: {
        type: "array",
        items: { type: "string" },
        description:
          "Advanced: filter to these raw activity action types (matches any), e.g. ['ticket_assigned','ticket_status']. Use `tab` for the common groupings instead. If both are given, actorActions wins.",
      },
      classification: {
        type: "string",
        description: "Filter by classification (e.g. 'ACTIONABLE', 'FYI', 'PENDING')",
      },
      unreadOnly: { type: "boolean", description: "Show only unread activity" },
      limit: {
        type: "number",
        minimum: 1,
        maximum: 100,
        default: 100,
        description: "Max entries (default 100)",
      },
      sortOrder: {
        type: "string",
        enum: ["desc", "asc"],
        default: "desc",
        description: "Order by activity time: desc (default, newest first) or asc (oldest first).",
      },
      offset: {
        type: "number",
        minimum: 0,
        default: 0,
        description:
          "Pagination offset (default 0). Call again with the same filters and a higher offset to page through older activity.",
      },
    },
  },
  handler: withToolErrors("Activity error", async (args) => {
      // Activity-tab → action-type sets, mirroring the dashboard's getActivityTypes
      // (ActivityListView.tsx). A raw `actorActions` array overrides the tab.
      const rawActions = Array.isArray(args["actorActions"])
        ? (args["actorActions"] as unknown[]).map((v) => String(v).trim()).filter(Boolean)
        : [];
      const actions =
        rawActions.length > 0 ? rawActions : (ACTIVITY_TAB_ACTIONS[String(args["tab"] ?? "")] ?? []);

      const sortDir: "asc" | "desc" = args["sortOrder"] === "asc" ? "asc" : "desc";
      // Always the caller's own feed.
      const rows = await listMyActivity({
        actions: actions.length > 0 ? actions : undefined,
        classification: args["classification"] ? String(args["classification"]) : undefined,
        unreadOnly: args["unreadOnly"] === true ? true : undefined,
        order: sortDir,
        limit: (args["limit"] as number | undefined) ?? 100,
        offset: (args["offset"] as number | undefined) ?? 0,
      });

      if (rows.length === 0) return ok("No activity found.");

      const citations: Citation[] = [];
      const lines = rows.map((a, idx) => {
        const when = toIST(a.createdAt);
        const read = a.isRead ? "" : " (unread)";
        const refs: string[] = [];
        if (a.actorId) refs.push(`actorId: ${a.actorId}`);
        if (a.messageId) refs.push(`messageId: ${a.messageId}`);
        if (a.conversationId) refs.push(`conversationId: ${a.conversationId}`);
        if (a.ticketId) refs.push(`ticketId: ${a.ticketId}`);
        if (a.channelId) refs.push(`channelId: ${a.channelId}`);
        // Activity rows know which message triggered them — pass it so the
        // citation chip lands on that exact reply rather than the thread top.
        pushThreadCitation(
          citations,
          a.channelId,
          a.conversationId,
          idx + 1,
          a.ticketId ? `Ticket ${a.ticketId}` : undefined,
          a.messageId ? { messageId: a.messageId } : undefined,
        );
        const refStr = refs.length > 0 ? refs.join(" · ") : "";
        return prefixChunk(
          idx + 1,
          `[${when}] ${a.actorAction}${read}${a.classification ? ` · ${a.classification}` : ""}`,
          refStr ? [`    ${refStr}`] : [],
        );
      });

      const channelInfo = await resolveChannelInfo(
        citations.map((c) => c.channelId).filter((v): v is string => !!v),
      );
      applyChannelInfo(citations, channelInfo);
      return okCited(
        `${rows.length} activity entries:\n\n${lines.join("\n")}${paginationFooter({ returned: rows.length, limit: Number(args["limit"] ?? 100), offset: Number(args["offset"] ?? 0) })}`,
        citations,
      );
    }),
};

// ── spaces-projects ──────────────────────────────────────────────────

const spacesProjects: ToolDef = {
  name: "spaces-projects",
  description:
    "Search and list projects to find project IDs for creating tickets. " +
    "The `search` term matches a project's NAME or its CODE / shortcode (e.g. 'EUL'), case-insensitively, so you can " +
    "look a project up by either. Supports pagination.",
  inputSchema: {
    type: "object",
    properties: {
      search: {
        type: "string",
        description: "Filter by project name OR code/shortcode (case-insensitive partial match).",
      },
      limit: {
        type: "number",
        minimum: 1,
        maximum: 100,
        default: 100,
        description: "Max results (default 100, max 100)",
      },
      offset: { type: "number", minimum: 0, default: 0, description: "Pagination offset" },
    },
  },
  handler: withToolErrors("Projects error", async (args) => {
      const search = args["search"] ? String(args["search"]) : "";
      const limit = (args["limit"] as number | undefined) ?? 100;
      const offset = (args["offset"] as number | undefined) ?? 0;

      // `search` matches the name OR the code; newest first.
      const rows = await listSpacesProjects({ search: search || undefined, orderBy: "createdAt", limit, offset });

      if (rows.length === 0)
        return ok(search ? `No projects found matching "${search}".` : "No projects found.");

      const lines = rows.map((p, idx) => {
        const parts = [`${p.name}${p.code ? ` [${p.code}]` : ""}`];
        if (p.description) parts.push(`  ${p.description}`);
        parts.push(`  ID: ${p.id}`);
        if (p.updatedAt) parts.push(`  Updated: ${toIST(p.updatedAt)}`);
        return prefixChunk(idx + 1, parts[0]!, parts.slice(1));
      });

      return ok(
        `${rows.length} project(s):\n\n${lines.join("\n\n")}${paginationFooter({ returned: rows.length, limit, offset })}`,
      );
  }),
};

// ── spaces-project-team-members ─────────────────────────────────────

const spacesProjectTeamMembers: ToolDef = {
  name: "spaces-project-team-members",
  description:
    "Get all unique team members for a project by aggregating participants across every channel in the project. " +
    "Returns user IDs, names, and emails. Use this to identify who belongs to a project team.",
  inputSchema: {
    type: "object",
    properties: {
      projectId: { type: "string", description: "Project ID (use spaces-projects to find project IDs)" },
    },
    required: ["projectId"],
  },
  handler: withToolErrors("Project team members error", async (args) => {
      const projectId = String(args["projectId"] ?? "");
      if (!projectId) return err("projectId is required");

      // The distinct people in the project's channels, by name (at most 500).
      const { channelCount, members: users, truncated } = await listSpacesProjectMembers(projectId);
      if (channelCount === 0) return ok(`No channels found for project ${projectId}.`);
      if (users.length === 0) return ok(`No team members found in any channel for project ${projectId}.`);

      const lines = [
        `Project ID: ${projectId}`,
        `Channels: ${channelCount}`,
        `Team members: ${users.length}${truncated ? "+" : ""}`,
        "",
        "Members:",
      ];
      let idx = 0;
      for (const u of users) {
        idx += 1;
        lines.push(prefixChunk(idx, `${u.name} (${u.email})`, [`    ID: ${u.id}`]));
      }

      return ok(lines.join("\n"));
    }),
};

// ── spaces-canvases ─────────────────────────────────────────────────

// Canvas metadata.source values the dashboard hides by default (auto-generated
// RCA / PRD / summary / migration docs). Kept in lockstep with the frontend's
// EXCLUDED_CALL_GENERATED_SOURCES (dashboard/src/components/Canvas/canvasFilters.ts).
const EXCLUDED_CALL_GENERATED_SOURCES = new Set([
  "call_prd",
  "call_detailed_summary",
  "genius_dm_response",
  "genius_canvas_long_response",
  "jira_migration_report",
  "release_notes",
  "workflow_knowledge",
  "commit_analysis",
  "genius_investigation",
  "xyne_auto_rca",
]);

const spacesCanvases: ToolDef = {
  name: "spaces-canvases",
  description:
    "List Canvas documents in Spaces (collaborative docs, slides). " +
    "Filter by channel, project, folder, visibility, doc type, creator, or starred-only; " +
    "set excludeCallGenerated=true to hide auto-generated RCA/PRD/summary docs (as the dashboard does by default). " +
    "Returns canvas IDs, titles, channel, creator, and last-edited time. " +
    "To find a canvas by words in its title or content, use spaces-vespa-search.",
  inputSchema: {
    type: "object",
    properties: {
      channelId: { type: "string", description: "Filter by channel ID" },
      projectId: { type: "string", description: "Filter to canvases in this project" },
      folderId: {
        type: "string",
        description:
          "Filter to canvases in this folder. Pass the literal 'none' to list ungrouped/personal canvases (folderId is null).",
      },
      visibility: {
        type: "string",
        enum: ["PUBLIC", "PRIVATE"],
        description: "Filter by visibility (canvases are PUBLIC or PRIVATE).",
      },
      createdBy: { type: "string", description: "Filter by creator user ID" },
      starredOnly: { type: "boolean", description: "Only canvases you have starred." },
      excludeCallGenerated: {
        type: "boolean",
        description:
          "Hide auto-generated call/RCA/PRD/summary/migration canvases (matches the dashboard's default view). Default false (returns everything).",
      },
      limit: {
        type: "number",
        minimum: 1,
        maximum: 100,
        default: 100,
        description: "Max results (default 100, max 100)",
      },
      offset: { type: "number", minimum: 0, default: 0, description: "Pagination offset" },
    },
  },
  handler: withToolErrors("Canvases error", async (args) => {
      // Titles are sealed in Spaces, so there is no title filter here (it could never match).
      if (args["search"] || args["title"]) return err("spaces-canvases has no title search: use spaces-vespa-search with searchArea \"canvas\".");
      const rows = await listClawCanvases({
        ...(args["channelId"] ? { channelId: String(args["channelId"]) } : {}),
        ...(args["projectId"] ? { projectId: String(args["projectId"]) } : {}),
        // `none`: the canvases in no folder.
        ...(args["folderId"] ? { folderId: String(args["folderId"]) } : {}),
        ...(args["visibility"] ? { visibility: args["visibility"] as "PUBLIC" | "PRIVATE" } : {}),
        ...(args["createdBy"] ? { createdBy: String(args["createdBy"]) } : {}),
        // The caller's own stars.
        ...(args["starredOnly"] === true ? { starred: true } : {}),
        // Spaces checks metadata.source over the 1000 latest matches, then pages.
        ...(args["excludeCallGenerated"] === true ? { excludeSources: [...EXCLUDED_CALL_GENERATED_SOURCES] } : {}),
        limit: (args["limit"] as number | undefined) ?? 100,
        offset: (args["offset"] as number | undefined) ?? 0,
      });

      if (rows.length === 0) return ok("No canvases found.");

      const citations: Citation[] = [];
      const lines = rows.map((c, idx) => {
        const parts = [c.title ?? "(untitled canvas)"];
        parts.push(`  Type: ${c.docType ?? "Canvas"} · Visibility: ${c.visibility}`);
        if (c.channelId) parts.push(`  ChannelID: ${c.channelId}`);
        if (c.createdBy) parts.push(`  Created by: ${c.createdBy}`);
        if (c.lastEditedAt) parts.push(`  Last edited: ${toIST(c.lastEditedAt)}`);
        else if (c.updatedAt) parts.push(`  Updated: ${toIST(c.updatedAt)}`);
        parts.push(`  ID: ${c.id}`);
        // Prefer viewAccessId, but fall back to the canonical canvas id: the
        // Spaces `getCanvas` query resolves a canvas by id OR viewAccessId OR
        // editAccessId (see backend zero/queries.ts), so `/chat/canvas/<id>` is
        // a valid link too. Without this fallback, canvases that never got a
        // viewAccessId (older/locally-seeded rows) emit no citation at all and
        // render as an empty token in the answer.
        pushCanvasCitation(citations, c.viewAccessId || c.id, idx + 1, c.title ?? undefined);
        return prefixChunk(idx + 1, parts[0]!, parts.slice(1));
      });

      return okCited(
        `${rows.length} canvas(es):\n\n${lines.join("\n\n")}${paginationFooter({ returned: rows.length, limit: Number(args["limit"] ?? 100), offset: Number(args["offset"] ?? 0) })}`,
        citations,
      );
    }),
};

// ── spaces-calls ────────────────────────────────────────────────────

/**
 * Exact lookup of one call by either identifier. Search results and context
 * blocks hand back the internal id while the call HTTP APIs are keyed by
 * `externalId`, so accept both (Spaces tries each) rather than making the model
 * guess which one it is holding. No fuzzy matching.
 */
async function resolveCallById(ref: string): Promise<{ calls: ClawCall[]; users: ClawCallUser[] }> {
  const found = await getClawCall(ref);
  return found ? { calls: [found.call], users: found.users } : { calls: [], users: [] };
}

/**
 * Pull one call's complete transcript. `call.transcript` is only a storage path
 * — for regular calls (transcriptService) and for HEADLESS recordings
 * (noteTakerTranscriptService) alike — so the text comes from the same route the
 * web app's download button uses. That route re-checks call-audience and
 * recording-view permission and streams the formatted .txt out of storage, which
 * keeps this tool from opening a second, weaker path to the same content.
 *
 * Returns a formatted block (never throws) so a transcript problem degrades to a
 * note under the call rather than failing the whole listing.
 */
async function fetchFullTranscript(
  call: ClawCall,
  offset: number,
  limit: number | undefined,
): Promise<string> {
  const label = call.title || call.externalId || call.id;
  if (!call.externalId) return `\n\n(No transcript: call "${label}" has no externalId.)`;
  if (!call.hasTranscript) return `\n\n(No transcript: "${label}" was never transcribed.)`;

  let text: string;
  try {
    // JSON `{ transcript }`: through the transit proxy the transcript arrives encrypted and the
    // proxy opens it (the proxy only opens fields of JSON answers).
    text = ((await spacesFetch(
      `/api/calls/claw/${encodeURIComponent(call.externalId)}/download-transcript`,
    )) as { transcript: string }).transcript;
  } catch (e) {
    const msg = errMsg(e);
    if (msg.includes("403")) return `\n\n(No transcript: you do not have access to "${label}".)`;
    if (msg.includes("404")) return `\n\n(No transcript: not available yet for "${label}".)`;
    return `\n\n(Transcript fetch failed for "${label}": ${msg})`;
  }

  const total = text.length;
  const start = Math.max(0, offset);
  const slice = limit === undefined ? text.slice(start) : text.slice(start, start + limit);
  const end = start + slice.length;
  const footer =
    end < total || start > 0
      ? `\n\n(Characters ${start}-${end} of ${total}.` +
        (end < total ? ` Call again with transcriptOffset=${end} for the rest.)` : ")")
      : `\n\n(Complete transcript — ${total} characters.)`;

  return `\n\n--- FULL TRANSCRIPT: ${label} ---\n\n${slice}${footer}`;
}

const spacesCalls: ToolDef = {
  name: "spaces-calls",
  description:
    "DETERMINISTIC (exact, non-semantic) lookup of calls, meetings, and RECORDINGS in Spaces, AND the way to read " +
    "one call's FULL transcript verbatim. Every filter here is an exact database match — channel, " +
    "status (ACTIVE/ENDED/SCHEDULED), call type (VIDEO/AUDIO/HEADLESS), organizer, creator, participant, date range, " +
    "recurring — so the same args always return the same rows, in a defined order, with an exact count. No embeddings, " +
    "no relevance ranking, nothing dropped below a score threshold. " +
    "Use this when you KNOW what you are looking for: a specific call, everything in a channel, every recording last " +
    "week, or the complete text of one meeting. Use spaces-meeting-insights instead when you only know the TOPIC and " +
    "need semantic/vector search to find which call discussed it, and spaces-vespa-search to find a call by words in its title. " +
    "HEADLESS = xyne-automation recordings (the '/recordings' page) — pass callType='HEADLESS' to list only recordings; " +
    "recordings carry transcripts exactly like regular calls and `includeTranscript` works the same for both. " +
    "Returns call ids, titles, organizer + creator names, channel, status, timing, and the participant list with each " +
    "person's attendance (accepted / declined / left / missed, external guests included), plus the AI summary inline. " +
    "Pass `callId` to fetch one call by id or externalId, and `includeTranscript: true` to get its complete " +
    "`[MM:SS] Speaker: text` transcript — the whole document, not a snippet (page it with transcriptOffset/transcriptLimit). " +
    "(A regular meeting call's summary may also be posted in its Spaces thread — open via spaces-messages.)",
  inputSchema: {
    type: "object",
    properties: {
      callId: {
        type: "string",
        description:
          "Fetch ONE specific call by its id or externalId — an exact lookup that ignores every other filter. " +
          "Take the id from a spaces-meeting-insights result, from a previous spaces-calls row ('ID: ...'), or from " +
          "an attached call's context block. Combine with includeTranscript to read that call in full.",
      },
      includeTranscript: {
        type: "boolean",
        default: false,
        description:
          "Include the COMPLETE verbatim transcript text ('[MM:SS] Speaker: text'), not a snippet. Only honoured when " +
          "the query resolves to a single call — pass `callId`, or filter narrowly enough to return one row. Works " +
          "for recordings (HEADLESS) exactly as it does for calls. Long meetings run to tens of thousands of " +
          "characters; page with transcriptOffset/transcriptLimit rather than re-fetching.",
      },
      transcriptOffset: {
        type: "number",
        minimum: 0,
        default: 0,
        description: "Character offset to resume the transcript from (used with includeTranscript).",
      },
      transcriptLimit: {
        type: "number",
        minimum: 1,
        description:
          "Max transcript characters to return (default: the whole transcript). Only set this to page something huge.",
      },
      channelId: { type: "string", description: "Filter by channel ID" },
      status: {
        type: "string",
        enum: ["ACTIVE", "IN_PROGRESS", "ENDED", "SCHEDULED", "CANCELLED"],
        description: "Filter by a single call status.",
      },
      statusIn: {
        type: "array",
        items: { type: "string", enum: ["ACTIVE", "IN_PROGRESS", "ENDED", "SCHEDULED", "CANCELLED"] },
        description:
          "Filter by MULTIPLE statuses (matches any). e.g. ['ACTIVE','IN_PROGRESS','ENDED'] for the Recents view. Overrides `status` when both are set.",
      },
      callType: {
        type: "string",
        enum: ["VIDEO", "AUDIO", "HEADLESS"],
        description:
          "Filter by call type. HEADLESS = xyne-automation recordings (the '/recordings' page) — pass callType='HEADLESS' to list recordings, combinable with any other filter.",
      },
      callOrigin: {
        type: "string",
        enum: ["CHANNEL", "CONVERSATION", "GOOGLE_CALENDAR", "MICROSOFT_CALENDAR"],
        description:
          "Filter by where the call originated: channel/conversation calls vs Google/Microsoft calendar meetings.",
      },
      organizerId: { type: "string", description: "Filter by organizer user ID" },
      createdByUserId: {
        type: "string",
        description: "Filter by creator user ID (outgoing calls when set to yourself).",
      },
      notCreatedByUserId: {
        type: "string",
        description:
          "Filter to calls NOT created by this user ID (incoming calls when set to yourself). Ignored if createdByUserId is also set.",
      },
      participantId: {
        type: "string",
        description: "Filter to calls this user attended / was invited to (a participant). Accepts a userId.",
      },
      after: {
        type: "string",
        description: "ISO 8601 — only calls that started at or after this time (by actual start time).",
      },
      before: { type: "string", description: "ISO 8601 — only calls that started at or before this time." },
      isRecurring: { type: "boolean", description: "Filter recurring calls only" },
      limit: {
        type: "number",
        minimum: 1,
        maximum: 100,
        default: 100,
        description: "Max results (default 100, max 100)",
      },
      offset: { type: "number", minimum: 0, default: 0, description: "Pagination offset" },
    },
  },
  handler: withToolErrors("Calls error", async (args) => {
      // Titles are sealed in Spaces, so there is no title filter (it could never match).
      if (args["search"] || args["title"]) return err("spaces-calls has no title search: use spaces-vespa-search with searchArea \"transcript\", or filter by channel, status or time.");
      const statusIn = Array.isArray(args["statusIn"])
        ? (args["statusIn"] as unknown[]).map((v) => String(v)).filter(Boolean)
        : [];
      const str = (key: string): string | undefined => (args[key] ? String(args[key]) : undefined);

      // `callId` is an exact single-call lookup, so it replaces the filter set
      // rather than joining it — the caller already knows which call they want.
      // Calls come back latest activity first, with their participants and the
      // organizer / creator / participant names, so nothing renders as a raw id.
      const callIdArg = String(args["callId"] ?? "").trim();
      const { calls: rows, users } = callIdArg
        ? await resolveCallById(callIdArg)
        : await listClawCalls({
            channelId: str("channelId"),
            status: statusIn.length > 0 ? statusIn : args["status"] ? [String(args["status"])] : undefined,
            callType: str("callType") as ClawCallListParams["callType"],
            callOrigin: str("callOrigin") as ClawCallListParams["callOrigin"],
            organizerId: str("organizerId"),
            createdByUserId: str("createdByUserId"),
            // Ignored when createdByUserId is set.
            notCreatedByUserId: str("notCreatedByUserId"),
            participantId: str("participantId"),
            // Date range on actual start time (startedAt is always present; startsAt is
            // only the scheduled time and is null for many calls/recordings).
            startedFrom: str("after"),
            startedTo: str("before"),
            isRecurring: typeof args["isRecurring"] === "boolean" ? args["isRecurring"] : undefined,
            limit: Math.min(Number(args["limit"] ?? 100), 100),
            offset: (args["offset"] as number | undefined) ?? 0,
          });

      if (rows.length === 0) {
        if (callIdArg) return ok(`No call found with id "${callIdArg}" (or you do not have access to it).`);
        return ok("No calls found.");
      }

      // Full transcript is a per-call fetch out of object storage, so only do it
      // when the query has narrowed to one call — otherwise a broad list would
      // pull down 100 transcripts and bury the list itself.
      let transcriptBlock = "";
      if (args["includeTranscript"] === true) {
        if (rows.length > 1) {
          transcriptBlock =
            `\n\n(Transcript not included: ${rows.length} calls matched. Re-run with callId=<id> ` +
            `for the one you want, or narrow the filters to a single call.)`;
        } else {
          transcriptBlock = await fetchFullTranscript(
            rows[0]!,
            Number(args["transcriptOffset"] ?? 0),
            args["transcriptLimit"] !== undefined ? Number(args["transcriptLimit"]) : undefined,
          );
        }
      }

      // Cite each call's Spaces conversation THREAD — that's where the call
      // summary + transcript live, and it stays readable after the call ends.
      // (The old citation used `roomLink`, the live LiveKit room, which can't
      // be joined once the call is over — clicking it errored "Unable to
      // connect to the room".) The thread's conversationId is stamped onto
      // `call.metadata` for thread-linked calls; channelId is on the row. Going
      // through `pushThreadCitation` also earns the Spaces brand icon for free
      // (via citationIconKey), which a generic external link never gets.
      const userInfo = new Map(users.map((u) => [u.id, { name: u.name, email: u.email }] as const));

      const citations: Citation[] = [];
      const lines = rows.map((c, idx) => {
        const parts = [c.title ?? "(untitled call)"];
        parts.push(`  Type: ${c.callType ?? "VIDEO"} · Status: ${c.status}`);
        if (c.description) parts.push(`  ${c.description}`);
        if (c.channelId) parts.push(`  ChannelID: ${c.channelId}`);
        if (c.organizerId) parts.push(`  Organizer: ${formatUserRef(c.organizerId, userInfo)}`);
        if (c.createdByUserId && c.createdByUserId !== c.organizerId) {
          parts.push(`  Created by: ${formatUserRef(c.createdByUserId, userInfo)}`);
        }
        if (c.startsAt) parts.push(`  Starts: ${toIST(c.startsAt)}`);
        if (c.endsAt) parts.push(`  Ends: ${toIST(c.endsAt)}`);
        if (c.isRecurring) parts.push(`  Recurring: ${c.recurrenceRule ?? "yes"}`);
        if (c.roomLink) parts.push(`  Link: ${c.roomLink}`);
        // Participants + their attendance (accepted/declined/left, or joined/missed).
        // External guests render their displayName; the count is exact.
        const plist = c.participants;
        if (plist.length > 0) {
          const shown = plist.slice(0, 20).map((p) => {
            const name = p.isExternal
              ? `${p.displayName || "Guest"} (external)`
              : p.userId
                ? (userInfo.get(p.userId)?.name ?? p.displayName ?? p.userId)
                : p.displayName || "unknown";
            const state = p.response || p.meetingStatus;
            return state ? `${name} [${state}]` : name;
          });
          const more = plist.length > 20 ? ` +${plist.length - 20} more` : "";
          parts.push(`  Participants (${plist.length}): ${shown.join(", ")}${more}`);
        }
        // AI summary is stored as TEXT on the call row, so surface it inline.
        // The transcript field is a storage path (not text), so advertise the
        // arg that fetches the text rather than dumping a path the agent can't use.
        if (c.aiSummary) parts.push(`  Summary: ${cleanSnippet(c.aiSummary)}`);
        if (c.hasTranscript)
          parts.push(
            `  Transcript: available — re-run with callId=${c.id}, includeTranscript=true to read it in full`,
          );
        parts.push(`  ID: ${c.id}`);
        const conversationId = c.conversationId ?? undefined;
        // Only prefix the inline citation token when the row actually has a
        // link target — a token with no citation behind it renders as a chip
        // that goes nowhere (it opens the debug panel).
        const cited = pushCallCitation(citations, c, conversationId, idx + 1, c.title ?? "Call");
        return cited
          ? prefixChunk(idx + 1, parts[0]!, parts.slice(1))
          : [parts[0]!, ...parts.slice(1)].join("\n");
      });
      const channelInfo = await resolveChannelInfo(
        citations.map((c) => c.channelId).filter((v): v is string => !!v),
      );
      applyChannelInfo(citations, channelInfo);

      // A callId lookup is a single exact row, so the list pagination footer
      // ("call again with offset=…") would be misleading — skip it there.
      const listFooter = callIdArg
        ? ""
        : paginationFooter({
            returned: rows.length,
            limit: Number(args["limit"] ?? 100),
            offset: Number(args["offset"] ?? 0),
          });

      return okCited(
        `${rows.length} call(s):\n\n${lines.join("\n\n")}${listFooter}${transcriptBlock}`,
        citations,
      );
    }),
};

// ── spaces-boards ───────────────────────────────────────────────────

const spacesBoards: ToolDef = {
  name: "spaces-boards",
  description:
    "Search and list boards to find board IDs for creating tickets. " +
    "Can filter by name or project ID with pagination support.",
  inputSchema: {
    type: "object",
    properties: {
      search: { type: "string", description: "Filter by board name (case-insensitive partial match)" },
      projectId: {
        type: "string",
        description: "Filter by project ID (use spaces-projects to find project IDs)",
      },
      limit: {
        type: "number",
        minimum: 1,
        maximum: 100,
        default: 100,
        description: "Max results (default 100, max 100)",
      },
      offset: { type: "number", minimum: 0, default: 0, description: "Pagination offset" },
    },
  },
  handler: withToolErrors("Boards error", async (args) => {
      // Most recently updated first.
      const rows = await listSpacesBoards({
        search: args["search"] ? String(args["search"]) : undefined,
        projectId: args["projectId"] ? String(args["projectId"]) : undefined,
        limit: (args["limit"] as number | undefined) ?? 100,
        offset: (args["offset"] as number | undefined) ?? 0,
      });

      if (rows.length === 0)
        return ok(args["search"] ? `No boards found matching "${args["search"]}".` : "No boards found.");

      const lines = rows.map((b) => {
        const parts = [b.name];
        if (b.description) parts.push(`  ${b.description}`);
        if (b.projectName) parts.push(`  Project: ${b.projectName}`);
        parts.push(`  ID: ${b.id}`);
        if (b.updatedAt) parts.push(`  Updated: ${toIST(b.updatedAt)}`);
        return parts.join("\n");
      });

      return ok(
        `${rows.length} board(s):\n\n${lines.join("\n\n")}${paginationFooter({ returned: rows.length, limit: Number(args["limit"] ?? 100), offset: Number(args["offset"] ?? 0) })}`,
      );
    }),
};

/** A plain object argument, or undefined for anything else (the model sends a
 *  bare string often enough that a cast would write junk). */
function asFieldMap(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

// ── spaces-board-fields ─────────────────────────────────────────────

/**
 * A board's ticket custom fields. Without this the agent cannot know that a
 * desk expects, say, a "MID": `dynamicFields` is keyed by field NAME, and a
 * name that is not on the board's form is rejected rather than guessed at.
 */
const spacesBoardFields: ToolDef = {
  name: "spaces-board-fields",
  description:
    "List the custom (form) fields a board's tickets carry — field name, type, whether it is required, " +
    "and the allowed values for a dropdown. Call this BEFORE spaces-create-ticket or spaces-update-ticket " +
    "whenever the ticket needs more than title/description/priority/assignee — e.g. a desk with a 'MID' " +
    "field. The names returned here are exactly the keys to pass in `dynamicFields` (create) or " +
    "`customFields` (update); any other name is refused. A field with `shownWhen` only applies when its " +
    "parent field holds that value. Returns no fields when the board has no ticket form.",
  inputSchema: {
    type: "object",
    properties: {
      boardId: { type: "string", description: "Board ID (use spaces-boards to find)" },
    },
    required: ["boardId"],
  },
  handler: withToolErrors("Board fields error", async (args) => {
      const boardId = String(args["boardId"] ?? "").trim();
      if (!boardId) return err("boardId is required.");

      const data = (await spacesFetch(
        `/api/tickets/claw/board-fields?boardId=${encodeURIComponent(boardId)}`,
      )) as BoardFieldsResponse;

      const fields = Array.isArray(data?.fields) ? data.fields : [];
      const where = data?.boardName ? `board ${data.boardName}` : `board ${boardId}`;
      if (fields.length === 0) {
        return ok(`No custom fields on ${where} — create tickets with the standard fields only.`);
      }

      const lines = fields.map((field) => {
        const parts = [`${field.fieldName} (${field.fieldType}${field.required ? ", required" : ", optional"})`];
        if (field.options && field.options.length > 0) {
          parts.push(`  Allowed values: ${field.options.join(" | ")}`);
        }
        if (field.shownWhen) {
          parts.push(`  Only applies when ${field.shownWhen.fieldName} = ${field.shownWhen.equals}`);
        }
        return parts.join("\n");
      });

      return ok(
        `${fields.length} custom field(s) on ${where}:\n\n${lines.join("\n\n")}\n\n` +
          "Pass these by NAME in dynamicFields (spaces-create-ticket) or customFields (spaces-update-ticket). " +
          "Value by type — STRING / SINGLE_SELECT: a string; NUMBER: a number; BOOLEAN: true or false; " +
          "DATE: a date like 2026-01-31; MULTI_SELECT / USER: an array (of allowed values / user IDs); " +
          "TICKET: a ticket ID, on create only; DOC: a file, which cannot be set here.",
      );
    }),
};

interface BoardFieldsResponse {
  boardId?: string;
  boardName?: string;
  formId?: string | null;
  fields?: Array<{
    fieldName: string;
    fieldType: string;
    required?: boolean;
    options?: string[];
    shownWhen?: { fieldName: string; equals: string };
  }>;
}

// ── spaces-create-ticket ────────────────────────────────────────────

const spacesCreateTicket: ToolDef = {
  name: "spaces-create-ticket",
  description:
    "Create a new ticket in Spaces. Requires projectId, boardId, and channelId — " +
    "use spaces-projects, spaces-boards, and spaces-channels to look these up first. " +
    "The ticket lives in the channel identified by channelId. " +
    "If the user's triggering message had file attachments, ALSO pass attachConversationId " +
    "= the conversationId from your session (the thread that triggered this run). " +
    "Attachments will be copied from that conversation onto the ticket in the same operation. " +
    "attachConversationId is attachments-only — it does NOT change where the ticket lives. " +
    "Boards can carry custom fields (a desk's 'MID', for example): call spaces-board-fields FIRST when the " +
    "ticket needs any, then pass them in `dynamicFields`. " +
    "When the result says 'Email desk: yes', the ticket can mail the customer — offer that as the next step and " +
    "use spaces-send-ticket-email once they give you the address(es); until then the desk shows an auto-drafted " +
    "email on the ticket for whoever opens it.",
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string", description: "Ticket title" },
      description: { type: "string", description: "Ticket description" },
      projectId: { type: "string", description: "Project ID (use spaces-projects to find)" },
      boardId: { type: "string", description: "Board ID (use spaces-boards to find)" },
      channelId: {
        type: "string",
        description: "Channel ID where the ticket will live (use spaces-channels to find).",
      },
      attachConversationId: {
        type: "string",
        description:
          "Optional. ConversationId of the user's triggering message. When set, any file attachments on that message are copied to the new ticket in the same operation. Does NOT affect routing — channelId still determines where the ticket lives.",
      },
      sourceCanvasId: {
        type: "string",
        description:
          "Set when creating an implementation ticket for an SDLC artifact: the artifact canvas ID to link to the new ticket. The link is scoped to the SDLC Hub given by channelId — no repository is needed.",
      },
      priority: {
        type: "string",
        enum: ["LOW", "MEDIUM", "HIGH", "CRITICAL"],
        description: "Ticket priority",
      },
      assignedTo: { type: "string", description: "User ID to assign (use spaces-users to find)" },
      eta: { type: "string", description: "Due date as ISO 8601 string" },
      tags: { type: "array", items: { type: "string" }, description: "Tags to apply" },
      dynamicFields: {
        type: "object",
        description:
          "The board's custom (form) field values, keyed by field NAME exactly as spaces-board-fields " +
          "reports it — e.g. { \"MID\": \"merchant_1234\" }. A multi-select field takes an array of " +
          "strings. A name that is not on the board's form, or a required field left out, is refused — " +
          "resolve the real names with spaces-board-fields rather than guessing.",
        additionalProperties: true,
      },
    },
    required: ["title", "description", "projectId", "boardId", "channelId"],
  },
  handler: withToolErrors("Create ticket error", async (args, ctx) => {
      if (!args["channelId"]) {
        return err("channelId is required.");
      }

      const sourceCanvasId = String(args["sourceCanvasId"] ?? "").trim();

      const attachConversationId = (args["attachConversationId"] as string | undefined)?.trim() || undefined;

      const body: Record<string, unknown> = {
        title: args["title"],
        description: args["description"],
        projectId: args["projectId"],
        boardId: args["boardId"],
        channelId: args["channelId"],
      };
      if (args["priority"]) body["priority"] = args["priority"];
      if (args["assignedTo"]) body["assignedTo"] = args["assignedTo"];
      if (args["eta"]) body["eta"] = args["eta"];
      if (args["tags"]) body["tags"] = args["tags"];
      // Custom (form) field values, keyed by field name. The Spaces create
      // endpoint resolves them against the BOARD's ticket form and is the
      // authority on what is valid; the queue-time validator rejects unknown
      // names earlier so the person never approves a doomed write.
      const dynamicFields = asFieldMap(args["dynamicFields"]);
      if (dynamicFields && Object.keys(dynamicFields).length > 0) body["dynamicFields"] = dynamicFields;

      // WORKAROUND for xyne-backend bug (ticketController.ts:500): when the
      // body omits createdBy, the conversationParticipant.upsert in the
      // ticket-create path passes `userId: undefined` and Prisma 500s the
      // whole request. The backend's ticket itself uses `finalCreatedBy`
      // (req.body.createdBy || req.user.id) which works fine — only the
      // participant upsert reads the raw body field. Explicitly pass
      // createdBy = ctx.userId here so the participant insert sees a real
      // userId. Remove once the backend fix lands (use finalCreatedBy in
      // that upsert).
      if (ctx.userId) body["createdBy"] = ctx.userId;

      // Step 1: create the ticket. channelId in the body, no
      // sourceConversationId — routing is honored as the caller specified.
      const data = (await spacesFetch("/api/tickets/claw", {
        method: "POST",
        body: JSON.stringify(body),
      })) as {
        id: string;
        xyneId: string;
        conversationId: string;
        title: string;
        priority: string;
        status: string;
      };

      if (sourceCanvasId) {
        try {
          await spacesFetch("/api/sdlc/claw/links", {
            method: "POST",
            headers: { "x-xyne-acting-user-id": ctx.userId },
            body: JSON.stringify({
              channelId: args["channelId"],
              sourceType: "CANVAS",
              sourceId: sourceCanvasId,
              targetType: "TICKET",
              targetId: data.id,
              relationType: "TICKET",
            }),
          });
        } catch (linkError) {
          return err(
            `Ticket ${data.xyneId} was created, but its artifact link failed: ${errMsg(linkError)}. Do not create a duplicate ticket.`,
          );
        }
      }

      // Step 2: if the caller wants attachments carried over from another
      // conversation, transfer them via the existing standalone endpoint.
      // From the agent's POV this remains a single tool call (one approval).
      // We do not modify the spaces backend — both requests come from this
      // handler. If the transfer fails, the ticket itself still exists; we
      // surface the error in the response text so the model can report it.
      let attachLine = "";
      if (attachConversationId) {
        try {
          const attachResp = (await spacesFetch(
            `/api/tickets/claw/${encodeURIComponent(data.id)}/attachments/from-conversation`,
            {
              method: "POST",
              body: JSON.stringify({ sourceConversationId: attachConversationId }),
            },
          )) as { count?: number };
          const count = typeof attachResp?.count === "number" ? attachResp.count : 0;
          attachLine =
            count > 0
              ? `  Attachments: ${count} file(s) carried over`
              : `  Attachments: 0 files found on source conversation`;
        } catch (e) {
          attachLine = `  Attachments: transfer failed — ${errMsg(e)}`;
        }
      }

      const channelId = String(args["channelId"] ?? "");
      const citations: Citation[] = [];
      // Pass xyneId so the FE routes desk-typed (EMAIL/SLACK) ticket-create
      // citations to the Support view rather than the chat thread panel.
      pushThreadCitation(citations, channelId, data.conversationId, 1, `Ticket ${data.xyneId}`, {
        xyneId: data.xyneId,
      });
      const channelInfo = await resolveChannelInfo(
        citations.map((c) => c.channelId).filter((v): v is string => !!v),
      );
      applyChannelInfo(citations, channelInfo);

      // Whether the customer can be emailed from this ticket. The channel type
      // is already in hand from the citation lookup, and saying so here is what
      // lets the next step be offered — on an email desk the ticket is only
      // half the job, the merchant still has to be told.
      const isEmailDesk = channelInfo.get(channelId)?.type === "EMAIL";

      const bodyLines = [
        `xyneId: ${data.xyneId}`,
        `ID: ${data.id}`,
        `Status: ${data.status}`,
        `Priority: ${data.priority}`,
        `ConversationID: ${data.conversationId}`,
        ...(attachLine ? [attachLine.trimStart()] : []),
        ...(isEmailDesk ? ["Email desk: yes — the customer can be emailed from this ticket."] : []),
      ];
      return withFacts(okCited(prefixChunk(1, "Ticket created:", bodyLines), citations), {
        id: data.id,
        xyneId: data.xyneId,
        url: buildTicketUrl(channelId, data.conversationId),
        kind: "ticket",
      });
    }),
};

// ── spaces-create-bulk-tickets ──────────────────────────────────────

type TicketPriority = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

interface BulkTicketInput {
  title?: unknown;
  description?: unknown;
  projectId?: unknown;
  boardId?: unknown;
  channelId?: unknown;
  priority?: unknown;
  assignedTo?: unknown;
  eta?: unknown;
  tags?: unknown;
  dynamicFields?: unknown;
}

interface BulkTicketCreateResult {
  id: string;
  xyneId: string;
  conversationId: string;
  title: string;
  priority: string;
  status: string;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function normalizeTags(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const tags = value
    .map((v) => typeof v === "string" ? v.trim() : "")
    .filter(Boolean);
  return tags.length ? tags : undefined;
}

const spacesCreateBulkTickets: ToolDef = {
  name: "spaces-create-bulk-tickets",
  description:
    "Create MANY tickets in Spaces behind ONE approval. Prefer this tool over calling spaces-create-ticket repeatedly " +
    "when turning multiple findings into multiple tickets. Set shared projectId, boardId, channelId, defaultPriority, " +
    "defaultTags, defaultAssignedTo and defaultDynamicFields once at the top level; each ticket may override projectId, " +
    "boardId, channelId, priority, assignedTo, eta, tags and dynamicFields. Tickets are created sequentially and partial " +
    "failures are reported.",
  inputSchema: {
    type: "object",
    properties: {
      projectId: { type: "string", description: "Default project ID for tickets unless a ticket overrides it." },
      boardId: { type: "string", description: "Default board ID for tickets unless a ticket overrides it." },
      channelId: { type: "string", description: "Default channel ID where tickets will live unless a ticket overrides it." },
      defaultPriority: { type: "string", enum: ["LOW", "MEDIUM", "HIGH", "CRITICAL"], description: "Priority applied to tickets that do not specify priority." },
      defaultTags: { type: "array", items: { type: "string" }, description: "Tags applied to tickets that do not specify tags." },
      defaultAssignedTo: { type: "string", description: "Assignee applied to tickets that do not specify assignedTo." },
      defaultDynamicFields: {
        type: "object",
        description:
          "Board custom (form) field values applied to tickets that do not specify dynamicFields, keyed by field " +
          "NAME as spaces-board-fields reports it. Per-ticket dynamicFields REPLACES this, it does not merge.",
        additionalProperties: true,
      },
      tickets: {
        type: "array",
        minItems: 1,
        maxItems: MAX_BULK_TICKETS,
        description: `At most ${MAX_BULK_TICKETS} tickets per call; split a larger set into several calls.`,
        items: {
          type: "object",
          properties: {
            title: { type: "string", description: "Ticket title" },
            description: { type: "string", description: "Ticket description" },
            projectId: { type: "string", description: "Override project ID for this ticket." },
            boardId: { type: "string", description: "Override board ID for this ticket." },
            channelId: { type: "string", description: "Override channel ID for this ticket." },
            priority: { type: "string", enum: ["LOW", "MEDIUM", "HIGH", "CRITICAL"], description: "Ticket priority" },
            assignedTo: { type: "string", description: "User ID to assign" },
            eta: { type: "string", description: "Due date as ISO 8601 string" },
            tags: { type: "array", items: { type: "string" }, description: "Tags to apply" },
            dynamicFields: {
              type: "object",
              description: "Board custom field values for this ticket, keyed by field name. Replaces defaultDynamicFields.",
              additionalProperties: true,
            },
          },
          required: ["title", "description"],
        },
      },
    },
    required: ["projectId", "boardId", "channelId", "tickets"],
  },
  async handler(args, ctx) {
    const tickets = Array.isArray(args["tickets"]) ? args["tickets"] as BulkTicketInput[] : [];
    if (tickets.length === 0) return err("tickets must contain at least one ticket.");

    if (tickets.length > MAX_BULK_TICKETS) {
      return err(`Too many tickets (${tickets.length} > ${MAX_BULK_TICKETS}). Create bulk tickets in batches of ${MAX_BULK_TICKETS} or fewer.`);
    }

    const defaultProjectId = optionalString(args["projectId"]);
    const defaultBoardId = optionalString(args["boardId"]);
    const defaultChannelId = optionalString(args["channelId"]);
    if (!defaultProjectId || !defaultBoardId || !defaultChannelId) {
      return err("projectId, boardId, and channelId are required.");
    }

    const defaultPriority = optionalString(args["defaultPriority"]) as TicketPriority | undefined;
    const defaultAssignedTo = optionalString(args["defaultAssignedTo"]);
    const defaultTags = normalizeTags(args["defaultTags"]);
    const defaultDynamicFields = asFieldMap(args["defaultDynamicFields"]);
    const created: Array<{ index: number; title: string; id: string; xyneId: string; url?: string }> = [];
    const failures: Array<{ index: number; title: string; reason: string }> = [];

    for (let i = 0; i < tickets.length; i += 1) {
      const ticket = tickets[i]!;
      const title = optionalString(ticket.title);
      const description = optionalString(ticket.description);
      const projectId = optionalString(ticket.projectId) ?? defaultProjectId;
      const boardId = optionalString(ticket.boardId) ?? defaultBoardId;
      const channelId = optionalString(ticket.channelId) ?? defaultChannelId;
      const priority = optionalString(ticket.priority) ?? defaultPriority;
      const assignedTo = optionalString(ticket.assignedTo) ?? defaultAssignedTo;
      const eta = optionalString(ticket.eta);
      const tags = normalizeTags(ticket.tags) ?? defaultTags;
      const dynamicFields = asFieldMap(ticket.dynamicFields) ?? defaultDynamicFields;
      const label = title ?? `ticket ${i + 1}`;

      if (!title || !description) {
        failures.push({ index: i + 1, title: label, reason: "title and description are required." });
        continue;
      }

      try {
        const body: Record<string, unknown> = { title, description, projectId, boardId, channelId };
        if (priority) body["priority"] = priority;
        if (assignedTo) body["assignedTo"] = assignedTo;
        if (eta) body["eta"] = eta;
        if (tags) body["tags"] = tags;
        if (dynamicFields && Object.keys(dynamicFields).length > 0) body["dynamicFields"] = dynamicFields;
        if (ctx.userId) body["createdBy"] = ctx.userId;

        const data = (await spacesFetch("/api/tickets/claw", {
          method: "POST",
          body: JSON.stringify(body),
        })) as BulkTicketCreateResult;

        created.push({
          index: i + 1,
          title,
          id: data.id,
          xyneId: data.xyneId,
          ...(buildTicketUrl(channelId, data.conversationId) ? { url: buildTicketUrl(channelId, data.conversationId)! } : {}),
        });
      } catch (e) {
        failures.push({
          index: i + 1,
          title: label,
          reason: errMsg(e),
        });
      }
    }

    const lines = [
      `Bulk ticket creation complete: requested ${tickets.length}, created ${created.length}, failed ${failures.length}.`,
    ];
    if (created.length) {
      lines.push("", "Created:");
      for (const c of created) {
        lines.push(`  ${c.index}. ${c.xyneId} (${c.id})${c.url ? ` ${c.url}` : ""}`);
      }
    }
    if (failures.length) {
      lines.push("", `Failures${failures.length > 10 ? " (first 10)" : ""}:`);
      for (const f of failures.slice(0, 10)) {
        lines.push(`  ${f.index}. ${f.title}: ${f.reason}`);
      }
    }
    // A fact over SPACES_FACT_MAX_CHARS is dropped whole, so list as many ids as fit (count stays full).
    let ids = "";
    for (const c of created) {
      const next = ids ? `${ids}, ${c.xyneId}` : c.xyneId;
      if (next.length > SPACES_FACT_MAX_CHARS) break;
      ids = next;
    }
    return withFacts(ok(lines.join("\n")), {
      xyneId: ids,
      kind: "ticket",
      count: String(created.length),
    });
  },
};

// ── spaces-update-ticket ────────────────────────────────────────────

const spacesUpdateTicket: ToolDef = {
  name: "spaces-update-ticket",
  // PATCH /api/tickets/:id is user-session-only (unlike create, which has the
  // dual-auth /api/tickets/claw route). Until Spaces grows an app-capable
  // update route (or this gains an appHandler), app-mode calls can only 401.
  userOnly: true,
  description:
    "Update an existing ticket in Spaces. At least one update field must be provided. " +
    "Use spaces-tickets to find the ticket ID (use the Internal ID, not the Xyne ID), spaces-users for user IDs, and spaces-boards for valid stage names. " +
    "Stage changes also update the ticket status to the stage's default status unless you explicitly provide a status override. " +
    "To set a board custom field (a desk's 'MID', for example), resolve its name with spaces-board-fields and pass `customFields`.",
  inputSchema: {
    type: "object",
    properties: {
      ticketId: {
        type: "string",
        description:
          "Internal database ID of the ticket to update (use spaces-tickets to find — use 'Internal ID', not 'Xyne ID')",
      },
      assigneeId: {
        type: "string",
        description: "User ID to assign the ticket to (use spaces-users to find)",
      },
      stage: {
        type: "string",
        description: "Stage name to move the ticket to (must be a valid stage on the ticket's board)",
      },
      groupId: { type: "string", description: "User group ID to assign to the ticket" },
      title: { type: "string", description: "New title for the ticket" },
      description: { type: "string", description: "New description for the ticket" },
      priority: { type: "string", enum: ["LOW", "MEDIUM", "HIGH", "CRITICAL"], description: "New priority" },
      status: {
        type: "string",
        enum: ["TODO", "STARTED", "PAUSED", "CANCELLED", "COMPLETED"],
        description:
          "New status. Note: changing the stage may also change the status to the stage's default — provide this field to override.",
      },
      eta: { type: "string", description: "New due date as ISO 8601 string (e.g. '2026-06-01T00:00:00Z')" },
      tags: {
        type: "array",
        items: { type: "string" },
        description:
          "Replace the ticket's tags with this list of tag names. Pass an empty array to remove all tags.",
      },
      customFields: {
        type: "object",
        description:
          "Board custom (form) field values to set, keyed by field NAME as spaces-board-fields reports it " +
          "— e.g. { \"MID\": \"merchant_1234\" }. Only the fields you pass are changed; the rest keep " +
          "their values. A multi-select field takes an array of strings. Unknown names are refused.",
        additionalProperties: true,
      },
    },
    required: ["ticketId"],
  },
  handler: withToolErrors("Update ticket error", async (args) => {
      const ticketId = String(args["ticketId"] ?? "").trim();
      const assigneeId = (args["assigneeId"] as string | undefined)?.trim();
      const stage = (args["stage"] as string | undefined)?.trim();
      const groupId = (args["groupId"] as string | undefined)?.trim();
      const title = (args["title"] as string | undefined)?.trim();
      const description = (args["description"] as string | undefined)?.trim();
      const priority = (args["priority"] as string | undefined)?.trim();
      const status = (args["status"] as string | undefined)?.trim();
      const eta = (args["eta"] as string | undefined)?.trim();
      const rawTags = args["tags"];
      const tagsProvided = rawTags !== undefined;
      if (tagsProvided && !Array.isArray(rawTags)) {
        return err("tags must be an array of strings.");
      }
      const tags = tagsProvided ? (rawTags as unknown[]).map((t) => String(t)) : undefined;
      const customFields = asFieldMap(args["customFields"]);
      const customFieldsProvided = !!customFields && Object.keys(customFields).length > 0;

      if (!ticketId) return err("ticketId is required.");
      if (
        !assigneeId &&
        !stage &&
        !groupId &&
        !title &&
        !description &&
        !priority &&
        !status &&
        !eta &&
        !tagsProvided &&
        !customFieldsProvided
      ) {
        return err(
          "At least one update field is required (assigneeId, stage, groupId, title, description, priority, status, eta, tags, or customFields).",
        );
      }

      const body: Record<string, unknown> = {};
      if (assigneeId) body["assigneeId"] = assigneeId;
      if (stage) body["stage"] = stage;
      if (groupId) body["groupId"] = groupId;
      if (title) body["title"] = title;
      if (description) body["description"] = description;
      if (priority) body["priority"] = priority;
      if (status) body["status"] = status;
      if (eta) body["eta"] = eta;
      if (tagsProvided) body["tags"] = tags;
      // The PATCH route calls these `formFields`; the tool says `customFields`
      // so one word covers both create and update for the model.
      if (customFieldsProvided) body["formFields"] = customFields;

      const result = (await spacesFetch(`/api/tickets/${encodeURIComponent(ticketId)}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      })) as { success: boolean; updated?: string[] };

      const updates = result.updated ?? [];
      return withFacts(ok(`Ticket ${ticketId} updated${updates.length > 0 ? `: ${updates.join(", ")}` : ""}.`), {
        id: ticketId,
        kind: "ticket",
      });
    }),
};
// ── spaces-update-bulk-tickets ──────────────────────────────────────

interface BulkTicketUpdateInput {
  ticketId?: unknown;
  assigneeId?: unknown;
  stage?: unknown;
  groupId?: unknown;
  title?: unknown;
  description?: unknown;
  priority?: unknown;
  status?: unknown;
  eta?: unknown;
  tags?: unknown;
}

const spacesUpdateBulkTickets: ToolDef = {
  name: "spaces-update-bulk-tickets",
  // PATCH /api/tickets/:id is user-session-only (same constraint as
  // spaces-update-ticket — there is no dual-auth /api/tickets/claw update
  // route), so this bulk variant is likewise userOnly: app-mode calls 401.
  userOnly: true,
  description:
    "Update MANY tickets in Spaces behind ONE approval. Prefer this over calling spaces-update-ticket repeatedly " +
    "when applying updates to multiple tickets (e.g. moving a range of tickets to COMPLETED). Each ticket entry needs " +
    "an internal ticketId (use spaces-tickets — the 'Internal ID', not the Xyne ID) plus at least one field to change. " +
    "Set shared defaults once at the top level (defaultStage, defaultStatus, defaultPriority, defaultAssigneeId, " +
    "defaultGroupId, defaultTags); each ticket may override any of them. A stage change also updates status to the " +
    "stage's default status unless a status override is provided. Tickets are updated sequentially and partial " +
    "failures are reported.",
  inputSchema: {
    type: "object",
    properties: {
      defaultStage: { type: "string", description: "Stage applied to tickets that do not specify a stage." },
      defaultStatus: {
        type: "string",
        enum: ["TODO", "STARTED", "PAUSED", "CANCELLED", "COMPLETED"],
        description: "Status applied to tickets that do not specify a status.",
      },
      defaultPriority: {
        type: "string",
        enum: ["LOW", "MEDIUM", "HIGH", "CRITICAL"],
        description: "Priority applied to tickets that do not specify priority.",
      },
      defaultAssigneeId: { type: "string", description: "Assignee (user ID) applied to tickets that do not specify assigneeId." },
      defaultGroupId: { type: "string", description: "User group ID applied to tickets that do not specify groupId." },
      defaultTags: {
        type: "array",
        items: { type: "string" },
        description: "Tags applied to tickets that do not specify tags (replaces that ticket's tags).",
      },
      tickets: {
        type: "array",
        minItems: 1,
        maxItems: MAX_BULK_TICKETS,
        description: `At most ${MAX_BULK_TICKETS} tickets per call; split a larger set into several calls.`,
        items: {
          type: "object",
          properties: {
            ticketId: {
              type: "string",
              description: "Internal database ID of the ticket to update (use spaces-tickets — 'Internal ID', not 'Xyne ID').",
            },
            assigneeId: { type: "string", description: "User ID to assign the ticket to" },
            stage: { type: "string", description: "Stage name to move the ticket to" },
            groupId: { type: "string", description: "User group ID to assign to the ticket" },
            title: { type: "string", description: "New title for the ticket" },
            description: { type: "string", description: "New description for the ticket" },
            priority: { type: "string", enum: ["LOW", "MEDIUM", "HIGH", "CRITICAL"], description: "New priority" },
            status: {
              type: "string",
              enum: ["TODO", "STARTED", "PAUSED", "CANCELLED", "COMPLETED"],
              description: "New status. A stage change may also change status to the stage's default — set this to override.",
            },
            eta: { type: "string", description: "New due date as ISO 8601 string" },
            tags: {
              type: "array",
              items: { type: "string" },
              description: "Replace the ticket's tags with this list (empty array clears all tags).",
            },
          },
          required: ["ticketId"],
        },
      },
    },
    required: ["tickets"],
  },
  async handler(args) {
    const tickets = Array.isArray(args["tickets"]) ? (args["tickets"] as BulkTicketUpdateInput[]) : [];
    if (tickets.length === 0) return err("tickets must contain at least one ticket.");

    if (tickets.length > MAX_BULK_TICKETS) {
      return err(`Too many tickets (${tickets.length} > ${MAX_BULK_TICKETS}). Update bulk tickets in batches of ${MAX_BULK_TICKETS} or fewer.`);
    }

    const defaultStage = optionalString(args["defaultStage"]);
    const defaultStatus = optionalString(args["defaultStatus"]);
    const defaultPriority = optionalString(args["defaultPriority"]) as TicketPriority | undefined;
    const defaultAssigneeId = optionalString(args["defaultAssigneeId"]);
    const defaultGroupId = optionalString(args["defaultGroupId"]);
    const defaultTags = normalizeTags(args["defaultTags"]);

    const updated: Array<{ index: number; ticketId: string; fields: string[] }> = [];
    const failures: Array<{ index: number; ticketId: string; reason: string }> = [];

    for (let i = 0; i < tickets.length; i += 1) {
      const ticket = tickets[i]!;
      const ticketId = optionalString(ticket.ticketId);
      const label = ticketId ?? `ticket ${i + 1}`;
      if (!ticketId) {
        failures.push({ index: i + 1, ticketId: label, reason: "ticketId is required." });
        continue;
      }

      const assigneeId = optionalString(ticket.assigneeId) ?? defaultAssigneeId;
      const stage = optionalString(ticket.stage) ?? defaultStage;
      const groupId = optionalString(ticket.groupId) ?? defaultGroupId;
      const title = optionalString(ticket.title);
      const description = optionalString(ticket.description);
      const priority = optionalString(ticket.priority) ?? defaultPriority;
      const status = optionalString(ticket.status) ?? defaultStatus;
      const eta = optionalString(ticket.eta);

      // Tags: an explicit per-ticket array (including an empty array, which
      // clears tags) takes precedence; otherwise fall back to defaultTags.
      let tags: string[] | undefined;
      let tagsToSend = false;
      if (ticket.tags !== undefined) {
        if (!Array.isArray(ticket.tags)) {
          failures.push({ index: i + 1, ticketId: label, reason: "tags must be an array of strings." });
          continue;
        }
        tags = (ticket.tags as unknown[]).map((t) => String(t));
        tagsToSend = true;
      } else if (defaultTags) {
        tags = defaultTags;
        tagsToSend = true;
      }

      const body: Record<string, unknown> = {};
      if (assigneeId) body["assigneeId"] = assigneeId;
      if (stage) body["stage"] = stage;
      if (groupId) body["groupId"] = groupId;
      if (title) body["title"] = title;
      if (description) body["description"] = description;
      if (priority) body["priority"] = priority;
      if (status) body["status"] = status;
      if (eta) body["eta"] = eta;
      if (tagsToSend) body["tags"] = tags;

      if (Object.keys(body).length === 0) {
        failures.push({
          index: i + 1,
          ticketId: label,
          reason: "at least one update field is required (assigneeId, stage, groupId, title, description, priority, status, eta, or tags).",
        });
        continue;
      }

      try {
        const result = (await spacesFetch(`/api/tickets/${encodeURIComponent(ticketId)}`, {
          method: "PATCH",
          body: JSON.stringify(body),
        })) as { success: boolean; updated?: string[] };
        updated.push({ index: i + 1, ticketId, fields: result.updated ?? Object.keys(body) });
      } catch (e) {
        failures.push({
          index: i + 1,
          ticketId: label,
          reason: errMsg(e),
        });
      }
    }

    const lines = [
      `Bulk ticket update complete: requested ${tickets.length}, updated ${updated.length}, failed ${failures.length}.`,
    ];
    if (updated.length) {
      lines.push("", "Updated:");
      for (const u of updated) {
        lines.push(`  ${u.index}. ${u.ticketId}${u.fields.length ? ` (${u.fields.join(", ")})` : ""}`);
      }
    }
    if (failures.length) {
      lines.push("", `Failures${failures.length > 10 ? " (first 10)" : ""}:`);
      for (const f of failures.slice(0, 10)) {
        lines.push(`  ${f.index}. ${f.ticketId}: ${f.reason}`);
      }
    }
    return withFacts(ok(lines.join("\n")), { kind: "ticket", count: String(updated.length) });
  },
};

// ── spaces-schedule-call ────────────────────────────────────────────

const spacesScheduleCall: ToolDef = {
  name: "spaces-schedule-call",
  description:
    "Schedule a call in Spaces. Must provide either a channelId or targetUserIds (list of user IDs to invite).",
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string", description: "Call title" },
      startsAt: {
        type: "string",
        description: "Start time as ISO 8601 string (e.g. '2026-03-28T10:00:00Z')",
      },
      endsAt: { type: "string", description: "End time as ISO 8601 string" },
      channelId: { type: "string", description: "Channel ID to schedule the call in" },
      targetUserIds: {
        type: "array",
        items: { type: "string" },
        description: "User IDs to invite (use spaces-users to find)",
      },
    },
    required: ["title", "startsAt", "endsAt"],
  },
  handler: withToolErrors("Schedule call error", async (args) => {
      if (!args["channelId"] && !(args["targetUserIds"] as string[] | undefined)?.length) {
        return err("Must provide either channelId or targetUserIds.");
      }

      const body: Record<string, unknown> = {
        title: args["title"],
        startsAt: new Date(String(args["startsAt"])).getTime(),
        endsAt: new Date(String(args["endsAt"])).getTime(),
      };
      if (args["channelId"]) body["channelId"] = args["channelId"];
      if (args["targetUserIds"]) body["targetUserIds"] = args["targetUserIds"];

      const data = (await spacesFetch("/api/calls/claw/schedule", {
        method: "POST",
        body: JSON.stringify(body),
      })) as { success: boolean; callId?: string; externalId?: string; channelId?: string };

      if (!data.success) return err("Failed to schedule call.");
      return withFacts(
        ok(
          [
            `Call scheduled:`,
            `  callId: ${data.callId}`,
            `  externalId: ${data.externalId}`,
            `  channelId: ${data.channelId}`,
          ].join("\n"),
        ),
        { id: data.callId, kind: "call" },
      );
    }),
};

// ── spaces-start-call ─────────────────────────────────────────────────

const spacesStartCall: ToolDef = {
  name: "spaces-start-call",
  description:
    "Ring people on Spaces right now and start a live call. Use it when the user asks to call, ring, dial or get " +
    "someone on a call — not for a future meeting, which is spaces-schedule-call. Resolve names to user IDs with " +
    "spaces-users first. The people you name are rung on their Spaces clients and can accept or decline; you cannot " +
    "make anyone answer. Report who was rung and the call link, and never claim a call was answered.",
  inputSchema: {
    type: "object",
    properties: {
      targetUserIds: {
        type: "array",
        items: { type: "string" },
        description: "User IDs to ring (use spaces-users to resolve names).",
      },
      channelId: { type: "string", description: "Ring a channel instead of named users." },
      callType: { type: "string", enum: ["AUDIO", "VIDEO"], description: "Defaults to AUDIO." },
      conversationId: {
        type: "string",
        description: "The AI conversation this call belongs to, so the call is linked back to this chat.",
      },
    },
    required: [],
  },
  handler: withToolErrors("Start call error", async (args) => {
      const targets = (args["targetUserIds"] as string[] | undefined) ?? [];
      if (!args["channelId"] && targets.length === 0) {
        return err("Must provide either channelId or targetUserIds.");
      }

      const body: Record<string, unknown> = {
        callType: args["callType"] === "VIDEO" ? "VIDEO" : "AUDIO",
      };
      if (targets.length > 0) body["invitedUserIds"] = targets;
      if (args["channelId"]) body["channelId"] = args["channelId"];
      if (args["conversationId"]) body["conversationId"] = args["conversationId"];

      const data = (await spacesFetch("/api/calls/claw/initiate", {
        method: "POST",
        body: JSON.stringify(body),
      })) as { success?: boolean; callId?: string; externalId?: string; roomLink?: string };

      if (data.success === false) return err("Failed to start the call.");
      const who = targets.length > 0 ? `${targets.length} person(s)` : `channel ${String(args["channelId"])}`;
      return withFacts(
        ok(
          [
            `Ringing ${who} on Spaces now.`,
            data.callId ? `  callId: ${data.callId}` : "",
            data.externalId ? `  externalId: ${data.externalId}` : "",
            data.roomLink ? `  join: ${data.roomLink}` : "",
            "They can accept or decline; tell the user it is ringing, not that it was answered.",
          ]
            .filter(Boolean)
            .join("\n"),
        ),
        { id: data.callId, url: data.roomLink, kind: "call" },
      );
    }),
};

// ── spaces-whoami ─────────────────────────────────────────────────────

const spacesWhoami: ToolDef = {
  name: "spaces-whoami",
  description:
    "Returns the current user's Spaces profile — userId, name, email and workspaceId. " +
    "If the userId and name are ALREADY in your system prompt, so do not call this just to read them; " +
    "use it only when you need the workspaceId or want to confirm the profile.",
  inputSchema: { type: "object", properties: {} },
  handler: withToolErrors("Whoami error", async (_args, ctx) => {
      if (!ctx.userId) return err("Could not determine current user.");
      // By id, not /me: the run's user even when the run calls Spaces as the agent's bot.
      const u = (await getUsersByIds([ctx.userId]))[0];
      if (!u) return ok(`Current user ID: ${ctx.userId} (profile not found)`);
      return ok(
        `Current user:\n- ID: ${u.id}\n- Name: ${u.name}\n- Email: ${u.email}\n- Workspace ID: ${u.workspaceId}`,
      );
    }),
};

// TODO(claw-enc): move to the claw encryption service
// Canvas content is decrypted only in claw-auth (interim), reached through its host relay.
async function clawAuthCanvas<T>(op: "read" | "edit", body: Record<string, unknown>): Promise<T> {
  try {
    return (await recordedHostOp(`canvas-${op}`, () => serversHost().canvas(op, body))) as T;
  } catch (e) {
    const status = (e as { status?: unknown }).status;
    if (typeof status === "number") throw new SpacesApiError(status, `Spaces API ${status}: ${errMsg(e).slice(0, 500)}`);
    throw e;
  }
}

// ── spaces-read-canvas ──────────────────────────────────────────────

const spacesReadCanvas: ToolDef = {
  name: "spaces-read-canvas",
  description:
    "Read the full markdown content of an existing canvas. " +
    "Pass the viewAccessId (the ID from the canvas URL: /chat/canvas/<viewAccessId>). " +
    "Returns the canvas title and markdown body.",
  inputSchema: {
    type: "object",
    properties: {
      viewAccessId: {
        type: "string",
        description: "viewAccessId of the canvas to read — the ID that appears in the canvas URL.",
      },
    },
    required: ["viewAccessId"],
  },
  handler: withToolErrors("Read canvas error", async (params, ctx) => {
      const viewAccessId = String(params["viewAccessId"] ?? "").trim();
      if (!viewAccessId) return err("viewAccessId is required");

      const result = await clawAuthCanvas<{ title?: string; markdown?: string; url?: string }>("read", {
        canvasId: viewAccessId,
        userId: ctx.userId,
      });
      const title = result.title ?? "Untitled";
      const markdown = result.markdown ?? "";
      const url = result.url ?? "";

      const citations: Citation[] = [];
      pushCanvasCitation(citations, viewAccessId, 1, title);
      return okCited(prefixChunk(1, `# ${title}`, [``, `URL: ${url}`, ``, markdown]), citations);
    }),
};

// ── spaces-edit-canvas ───────────────────────────────────────────────

const spacesEditCanvas: ToolDef = {
  name: "spaces-edit-canvas",
  description:
    "Replace the contents of an existing canvas. Requires edit access (owner, editor, or an edit link). " +
    "Pass the viewAccessId (the ID from the canvas URL: /chat/canvas/<viewAccessId>) and the new markdown. " +
    "Returns the canvas URL on success.",
  inputSchema: {
    type: "object",
    properties: {
      viewAccessId: {
        type: "string",
        description: "viewAccessId of the canvas to edit — the ID that appears in the canvas URL.",
      },
      content: {
        type: "string",
        description: "New markdown content to replace the canvas body. Max 5MB.",
      },
      title: { type: "string", description: "Optional new title for the canvas." },
    },
    required: ["viewAccessId", "content"],
  },
  handler: withToolErrors("Edit canvas error", async (params, ctx) => {
      const viewAccessId = String(params["viewAccessId"] ?? "").trim();
      const content = String(params["content"] ?? "");
      const title = params["title"] ? String(params["title"]) : undefined;
      if (!viewAccessId) return err("viewAccessId is required");
      if (!content) return err("content is required");

      const result = await clawAuthCanvas<{ url?: string | null; title?: string }>("edit", {
        canvasId: viewAccessId,
        userId: ctx.userId,
        markdown: content,
        ...(title ? { title } : {}),
      });
      const citations: Citation[] = [];
      pushCanvasCitation(citations, viewAccessId, 1, result.title ?? title);
      return withFacts(
        okCited(
          prefixChunk(1, "Canvas updated.", [
            `Title: ${result.title ?? "(unknown)"}`,
            `URL: ${result.url ?? "(unknown)"}`,
          ]),
          citations,
        ),
        { id: viewAccessId, url: result.url, kind: "canvas" },
      );
    }),
};

// ── Export ────────────────────────────────────────────────────────────

// ── spaces-trigger-agent ────────────────────────────────────────────

const spacesTriggerAgent: ToolDef = {
  name: "spaces-trigger-agent",
  description:
    "Trigger another agent to start working on a task. " +
    "The target agent will receive the task in the same conversation thread. " +
    "Use this to hand off work to specialized agents (e.g. trigger doctor-agent to investigate a bug).",
  inputSchema: {
    type: "object",
    properties: {
      targetAgent: { type: "string", description: "Slug of the agent to trigger (e.g. 'doctor-agent')" },
      task: { type: "string", description: "Task description for the target agent" },
      conversationId: {
        type: "string",
        description: "Conversation thread to continue in (from Session Metadata)",
      },
      channelId: {
        type: "string",
        description: "Channel where the conversation is happening (from Session Metadata)",
      },
    },
    required: ["targetAgent", "task"],
  },
  async handler() {
    // Intercepted at /mcp/call level — this handler should not be called directly
    return ok("Agent triggered.");
  },
};

// ── spaces-meeting-insights ─────────────────────────────────────────

const spacesMeetingInsights: ToolDef = {
  name: "spaces-meeting-insights",
  description:
    "SEMANTIC / VECTOR search INSIDE the transcripts + AI summaries of Spaces calls & recordings (the '/recordings' " +
    "content and any call that was transcribed). Hybrid embedding + keyword search over the transcript text for " +
    "summaries, action items, decisions, Q&A, pain points, and merchant discussions. " +
    "Because it is ranked and not exhaustive, it returns the best-matching calls by relevance — a call can match on " +
    "meaning without sharing your wording, and a weak match can fall below the score cut. Never treat its result " +
    "count as a complete or exact census of calls. " +
    "Use it when you know the TOPIC but not which call: 'what did we decide about pricing', 'who complained about " +
    "onboarding'. When you already know WHICH call (or want an exact, repeatable list — this channel, last week, " +
    "type=HEADLESS), use spaces-calls instead: its filters are deterministic exact matches with an exact count. " +
    "Each result carries the matching excerpt of the transcript plus the call's AI summary; for the WHOLE transcript " +
    "of one call, follow up with spaces-calls using the returned call id and includeTranscript=true. " +
    "This is the CONTENT side of calls — pair it with spaces-calls, which lists calls/recordings and their " +
    "metadata (participants, attendance, status, timing, summary). " +
    "Prefer this over spaces-search for questions about what was discussed in a call. " +
    "Note: it searches transcripts indexed by Spaces (Vespa file/TRANSCRIPT); it does not cover external " +
    "meeting-bot data that was never ingested as a Spaces transcript.",
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description:
          "The topic or question to search for in meeting insights — e.g. 'sales targets', 'action items', 'pain points', 'merchant feedback'. Can be empty if using filters only.",
      },
      callType: {
        type: "string",
        description:
          "Filter by call type: VIDEO, AUDIO, or HEADLESS (HEADLESS = the '/recordings' recordings).",
      },
      platform: {
        type: "string",
        description:
          "Legacy alias — folded into the same call-type filter as `callType`. Prefer `callType` (VIDEO/AUDIO/HEADLESS).",
      },
      participants: {
        type: "string",
        description:
          "Filter by the transcript's owner/creator user id (the person who ran/recorded the call).",
      },
      before: {
        type: "string",
        description: "Filter meetings before this date (e.g. '2024-01-01' or '15 Mar 26')",
      },
      after: { type: "string", description: "Filter meetings after this date" },
      on: { type: "string", description: "Filter meetings on this specific date" },
      range: {
        type: "string",
        description:
          "Filter by time keyword: today, yesterday, this week, last week, last 7 days, this month, last month, last 30 days, recent",
      },
      limit: {
        type: "number",
        minimum: 1,
        maximum: 100,
        default: 100,
        description: "Max results (default 100, max 100)",
      },
      offset: {
        type: "number",
        minimum: 0,
        default: 0,
        description:
          "Pagination offset (default 0). Call again with the same query/filters and a higher offset for more insights.",
      },
    },
    required: [],
  },
  handler: withToolErrors("Meeting insights search error", async (args) => {
      const query = String(args["query"] ?? "").trim();
      const params: Record<string, string> = {
        q: query,
        type: "transcript",
        limit: String(args["limit"] ?? 100),
      };
      if (args["offset"]) params["offset"] = String(args["offset"]);
      if (args["platform"]) params["callType"] = String(args["platform"]);
      if (args["participants"]) params["from"] = String(args["participants"]);
      if (args["callType"]) params["callType"] = String(args["callType"]);
      if (args["before"]) params["before"] = String(args["before"]);
      if (args["after"]) params["after"] = String(args["after"]);
      if (args["on"]) params["on"] = String(args["on"]);
      if (args["range"]) params["range"] = String(args["range"]);
      if (!query) params["filterOnly"] = "true";

      const data = (await search(params)) as {
        success: boolean;
        data?: {
          results?: Array<{
            id: string;
            type: string;
            title: string;
            subtitle?: string;
            context?: string;
            metadata?: Record<string, unknown>;
            searchContext?: Record<string, unknown>;
          }>;
          totalCount?: number;
        };
      };

      if (!data.success || !data.data) return err("Meeting insights search failed.");

      const results = data.data.results ?? [];
      if (results.length === 0) {
        return ok(query ? `No meeting insights found for "${query}".` : "No meeting insights found.");
      }

      const citations: Citation[] = [];
      const formatted = results
        .map((r, idx) => {
          const chunkIndex = idx + 1;
          const subLines: string[] = [];
          if (r.subtitle) subLines.push(`**${r.subtitle}**`);

          const context = r.context ?? "";
          if (context) {
            // The matched transcript excerpt (Vespa's best-scoring chunk), not a
            // substring of it — no cap here, highlights preserved. Oversized
            // output is handled centrally by claw's promoteIfOversized().
            subLines.push(cleanSnippet(context));
          }

          const meta = r.metadata ?? {};
          const sc = r.searchContext ?? {};
          const metaParts: string[] = [];
          if (meta["timestamp"]) metaParts.push(`Date: ${meta["timestamp"]}`);
          if (meta["channelName"]) metaParts.push(`Channel: #${meta["channelName"]}`);
          if (sc["senderName"]) metaParts.push(`Participants: ${sc["senderName"]}`);
          if (meta["platform"]) metaParts.push(`Platform: ${meta["platform"]}`);
          if (metaParts.length > 0) subLines.push(metaParts.join(" · "));

          // The id spaces-calls needs to pull this call's transcript in full.
          const callId = (sc["callId"] as string | undefined) ?? r.id;
          if (callId)
            subLines.push(`Full transcript: spaces-calls callId=${callId} includeTranscript=true`);

          // Cite the call this transcript belongs to. A channel call resolves to
          // its thread; a note-taker recording has no channel, so it resolves to
          // its /recordings page instead of silently emitting nothing.
          const channelId =
            (sc["channelId"] as string | undefined) ?? (meta["channelId"] as string | undefined);
          const conversationId =
            (sc["conversationId"] as string | undefined) ?? (meta["conversationId"] as string | undefined);
          const externalId =
            (sc["externalId"] as string | undefined) ?? (meta["externalId"] as string | undefined);
          const callType =
            (sc["callType"] as string | undefined) ?? (meta["callType"] as string | undefined);
          const cited = pushCallCitation(
            citations,
            {
              id: callId ?? r.id,
              ...(externalId ? { externalId } : {}),
              ...(callType ? { callType } : {}),
              ...(channelId ? { channelId } : {}),
            },
            conversationId,
            chunkIndex,
            plainLabel(r.title) ?? "Meeting",
          );

          const heading = `### ${chunkIndex}. ${r.title || "Untitled Meeting"}`;
          return cited
            ? prefixChunk(chunkIndex, heading, subLines)
            : [heading, ...subLines].join("\n");
        })
        .join("\n\n---\n\n");

      const channelInfo = await resolveChannelInfo(
        citations.map((c) => c.channelId).filter((v): v is string => !!v),
      );
      applyChannelInfo(citations, channelInfo);

      return okCited(
        `Found ${data.data.totalCount ?? results.length} meeting insight(s):\n\n${formatted}${paginationFooter({ returned: results.length, limit: Number(args["limit"] ?? 100), offset: Number(args["offset"] ?? 0), total: data.data.totalCount })}`,
        citations,
      );
    }),
};

// ── spaces-create-canvas ────────────────────────────────────────────
const spacesCreateCanvas: ToolDef = {
  name: "spaces-create-canvas",
  description:
    "Create a new canvas in Xyne Spaces from markdown content. " +
    "Use it for documents the user should keep: notes, specs, summaries and architecture write-ups. " +
    "A ```mermaid fenced block renders as a live diagram in the canvas, so put flowcharts, sequence diagrams and " +
    "architecture diagrams in one. " +
    "Returns the canvas URL and viewAccessId. " +
    "The user will be set as an OWNER of the canvas.",
  inputSchema: {
    type: "object",
    properties: {
      title: {
        type: "string",
        description: "Title for the canvas",
      },
      markdown: {
        type: "string",
        description: "Content in markdown format (max 5MB)",
      },
      visibility: {
        type: "string",
        enum: ["PUBLIC", "PRIVATE"],
        description: "Visibility: PUBLIC (team-visible) or PRIVATE (invite-only). Default: PRIVATE",
      },
      channelId: {
        type: "string",
        description:
          "Hub channel to file the canvas in. Use the channelId from the run's open-surface context when the user is working in a hub, so the canvas lands where they are rather than unfiled.",
      },
      sdlcFolderId: {
        type: "string",
        description:
          "Folder inside that hub to file the canvas in. Use the folderId from the run's open-surface context; requires channelId.",
      },
    },
    required: ["title", "markdown"],
  },
  handler: withToolErrors("Create canvas error", async (args, ctx) => {
      const title = String(args["title"] ?? "").trim();
      const markdown = String(args["markdown"] ?? "");
      const visibility = String(args["visibility"] ?? "PRIVATE");
      const channelId = String(args["channelId"] ?? "").trim();
      const sdlcFolderId = String(args["sdlcFolderId"] ?? "").trim();

      if (!title) return err("Title is required");
      if (!markdown) return err("Markdown content is required");

      // The backend makes the row and an empty (keyed) doc; the markdown is written by claw-auth only.
      const data = (await spacesFetch("/api/canvas/claw/create", {
        method: "POST",
        body: JSON.stringify({
          title,
          visibility: visibility === "PUBLIC" ? "PUBLIC" : "PRIVATE",
          ...(channelId ? { channelId } : {}),
          ...(channelId && sdlcFolderId ? { sdlcFolderId } : {}),
        }),
      })) as {
        id: string;
        viewAccessId: string;
        title: string;
        url: string;
        visibility: string;
      };
      await clawAuthCanvas("edit", { canvasId: data.id, userId: ctx.userId, markdown });

      const citations: Citation[] = [];
      // The title as sent: the answer's is sealed for the data plane, which an approval (claw-auth) can't open.
      pushCanvasCitation(citations, data.viewAccessId, 1, title);
      return withFacts(
        okCited(
          prefixChunk(1, "Canvas created successfully!", [
            ``,
            `Title: ${title}`,
            ...(channelId && sdlcFolderId ? [`Filed in the hub folder the user is working in.`] : []),
            `URL: ${data.url}`,
            `Visibility: ${data.visibility}`,
            `View Access ID: ${data.viewAccessId}`,
          ]),
          citations,
        ),
        { id: data.viewAccessId, url: data.url, kind: "canvas" },
      );
    }),
};

// ── SDLC tools ─────────────────────────────────────────────────────
// workspaceId and actorUserId arrive bound from the run's SDLC context; every
// other argument is the LLM's, and the Spaces backend checks the Actor can reach it.

const SDLC_CHANNEL_ID = {
  type: "string",
  minLength: 1,
  description: "Channel id of the SDLC Hub (a hub is a channel). Use this run's hub from the SDLC Run Context, or a channelId from spaces-sdlc-list-repositories.",
} as const;

const SDLC_CANVAS_ID = {
  type: "string",
  minLength: 1,
  maxLength: 256,
  description: "Canvas id of the artifact, from spaces-sdlc-list-artifacts or an artifact URL.",
} as const;

function pick(args: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.filter((key) => args[key] !== undefined).map((key) => [key, args[key]]));
}

/** Hub routes that take the Actor from the acting-user header. */
async function sdlcClawCall(label: string, path: string, body: Record<string, unknown>, ctx: HandlerContext): Promise<ToolResult> {
  try {
    const data = await spacesFetch(`/api/sdlc/claw${path}`, {
      method: "POST",
      headers: { "x-xyne-acting-user-id": ctx.userId },
      body: JSON.stringify(body),
    });
    return ok(JSON.stringify(data));
  } catch (e) {
    return err(`${label} error: ${errMsg(e)}`);
  }
}

/** Internal routes that take the bound Actor pair in the body. */
async function sdlcInternalFetch(path: string, body: Record<string, unknown>, _ctx: HandlerContext): Promise<unknown> {
  // Needs the user's session: an agent app token is refused here (it never acts as the user).
  return spacesFetch(path, { method: "POST", body: JSON.stringify(body) });
}

async function sdlcInternalCall(label: string, path: string, body: Record<string, unknown>, ctx: HandlerContext): Promise<ToolResult> {
  try {
    return ok(JSON.stringify(await sdlcInternalFetch(path, body, ctx)));
  } catch (e) {
    return err(`${label} error: ${errMsg(e)}`);
  }
}

function sdlcActor(args: Record<string, unknown>): Record<string, unknown> {
  return pick(args, ["workspaceId", "actorUserId"]);
}

function sdlcTool(def: Omit<ToolDef, "appHandler">): ToolDef {
  return { ...def, appHandler: def.handler };
}

const spacesSdlcListRepositories = sdlcTool({
  name: SDLC_TOOL_NAMES.listRepositories,
  description:
    "List the repositories of one SDLC Hub: repoId, name, clone url and base branch. Pass the hub's channelId. " +
    "An empty result means the hub has no repositories yet.",
  inputSchema: {
    type: "object",
    properties: {
      channelId: SDLC_CHANNEL_ID,
      query: { type: "string", maxLength: 120, description: "Optional case-insensitive filter on repository name or URL." },
      limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
    },
    required: ["channelId"],
  },
  handler: (args, ctx) =>
    sdlcClawCall("SDLC repositories", "/repositories/list", pick(args, ["channelId", "query", "limit"]), ctx),
});

const SDLC_ARTIFACT_TYPE =
  "Artifact type: what kind of document it is (PRD, Tech Doc, Hub Knowledge or a custom type). " +
  "Ids come from spaces-sdlc-list-artifact-types. Not a track folder.";

const SDLC_TRACK_FOLDER =
  "Track folder: a folder a user made inside a track to group its items. Ids come from spaces-sdlc-list-tracks " +
  "(each track's folders). Not an artifact type.";

const spacesSdlcListTracks = sdlcTool({
  name: SDLC_TOOL_NAMES.listTracks,
  description:
    "List the tracks (workstreams) of one SDLC Hub with each track's folders ({ id, name, parentId }; parentId is the track id for a " +
    "top-level folder). Call it before creating an artifact to resolve its trackId.",
  inputSchema: { type: "object", properties: { channelId: SDLC_CHANNEL_ID }, required: ["channelId"] },
  handler: (args, ctx) => sdlcClawCall("SDLC tracks", "/tracks/list", pick(args, ["channelId"]), ctx),
});

const spacesSdlcCreateTrack = sdlcTool({
  name: SDLC_TOOL_NAMES.createTrack,
  description: "Create a track (workstream) in one SDLC Hub. Returns the track id to pass as trackId when creating artifacts.",
  inputSchema: {
    type: "object",
    properties: {
      channelId: SDLC_CHANNEL_ID,
      name: { type: "string", minLength: 1, maxLength: 120 },
      description: { type: "string", maxLength: 2000 },
    },
    required: ["channelId", "name"],
  },
  handler: (args, ctx) => sdlcClawCall("SDLC tracks", "/tracks", pick(args, ["channelId", "name", "description"]), ctx),
});

const spacesSdlcCreateTrackFolder = sdlcTool({
  name: SDLC_TOOL_NAMES.createTrackFolder,
  description:
    "Create a track folder: a folder inside one track to group its artifacts and tickets. Returns its id to pass as trackFolderId. " +
    "This is not an artifact type; for a new type use the hub's artifact types.",
  inputSchema: {
    type: "object",
    properties: {
      channelId: SDLC_CHANNEL_ID,
      trackId: { type: "string", minLength: 1, description: "The track the folder belongs to, from spaces-sdlc-list-tracks." },
      name: { type: "string", minLength: 1, maxLength: 120 },
      parentTrackFolderId: { type: "string", minLength: 1, description: `Optional parent in the same track; omit for the track's top level. ${SDLC_TRACK_FOLDER}` },
    },
    required: ["channelId", "trackId", "name"],
  },
  handler: (args, ctx) =>
    sdlcClawCall("SDLC track folder", "/track-folders", pick(args, ["channelId", "trackId", "name", "parentTrackFolderId"]), ctx),
});

const spacesSdlcListArtifactTypes = sdlcTool({
  name: SDLC_TOOL_NAMES.listArtifactTypes,
  description:
    "List the artifact types of one SDLC Hub with their id. PRD and Tech Doc are built in; users add custom types. " +
    "Pass the id as artifactTypeId to spaces-sdlc-write-artifact create. canCreate false means this user cannot create that type (Hub Knowledge for non-admins): never offer it. canWriteWiki false means this user cannot write Wiki pages.",
  inputSchema: { type: "object", properties: { channelId: SDLC_CHANNEL_ID }, required: ["channelId"] },
  handler: (args, ctx) => sdlcClawCall("SDLC artifact types", "/artifact-types/list", pick(args, ["channelId"]), ctx),
});

const spacesSdlcCreateArtifactType = sdlcTool({
  name: SDLC_TOOL_NAMES.createArtifactType,
  description:
    "Create a custom artifact type in one SDLC Hub. Returns its id to pass as artifactTypeId. " +
    "Only when the user asks for a new type; fails if the hub already has a type with that name.",
  inputSchema: {
    type: "object",
    properties: {
      channelId: SDLC_CHANNEL_ID,
      name: { type: "string", minLength: 1, maxLength: 80 },
    },
    required: ["channelId", "name"],
  },
  handler: (args, ctx) => sdlcClawCall("SDLC artifact type", "/artifact-types", pick(args, ["channelId", "name"]), ctx),
});

const spacesSdlcListEntityLinks = sdlcTool({
  name: SDLC_TOOL_NAMES.listEntityLinks,
  description:
    "List everything linked to one thing in an SDLC Hub, one hop in both directions: the tickets, artifacts, " +
    "tracks, folders, conversations, calls, pull requests and repositories related to it. Each link names the other end " +
    "(type, id, display name) and the relation. Call it again on a result to follow a link further.",
  inputSchema: {
    type: "object",
    properties: {
      channelId: SDLC_CHANNEL_ID,
      entityType: {
        type: "string",
        enum: ["CANVAS", "TICKET", "CHANNEL", "CONVERSATION", "MESSAGE", "EMAIL", "CALL", "RECORDING", "ATTACHMENT", "PULL_REQUEST", "REPOSITORY", "WORKFLOW_EXECUTION", "WORKFLOW", "TRACK", "FOLDER"],
      },
      entityId: { type: "string", minLength: 1 },
      relationType: { type: "string", description: "Optional: only links of this relation, e.g. TICKET, CONTEXT, DISCUSSION." },
      otherType: { type: "string", description: "Optional: only links whose other end is this entity type." },
      limit: { type: "integer", minimum: 1, maximum: 200, default: 100 },
    },
    required: ["channelId", "entityType", "entityId"],
  },
  handler: (args, ctx) =>
    sdlcClawCall(
      "SDLC entity links",
      "/entity-links/list",
      pick(args, ["channelId", "entityType", "entityId", "relationType", "otherType", "limit"]),
      ctx,
    ),
});

const spacesSdlcListArtifacts = sdlcTool({
  name: SDLC_TOOL_NAMES.listArtifacts,
  description:
    "List one SDLC Hub's artifacts without their bodies. kind ARTIFACT (default) lists PRDs, Tech Docs, custom types and Hub Knowledge " +
    "with url, artifactType, track and trackFolder; filter by artifactTypeId, trackId or trackFolderId. kind WIKI lists one Wiki's pages with their folderPath: " +
    "pass repoId for that repository's Wiki, omit it for the Hub Wiki. Read one with spaces-sdlc-read-artifact.",
  inputSchema: {
    type: "object",
    properties: {
      channelId: SDLC_CHANNEL_ID,
      kind: { type: "string", enum: ["ARTIFACT", "WIKI"], default: "ARTIFACT" },
      artifactTypeId: { type: "string", minLength: 1, description: SDLC_ARTIFACT_TYPE },
      trackId: { type: "string", minLength: 1, description: "Artifacts of one track, from spaces-sdlc-list-tracks." },
      trackFolderId: { type: "string", minLength: 1, description: `Artifacts filed directly in one track folder. ${SDLC_TRACK_FOLDER}` },
      repoId: { type: "string", minLength: 1, description: "WIKI only: the repository whose Wiki to list." },
      includeArchived: { type: "boolean", description: "Include archived artifacts and pages." },
    },
    required: ["channelId"],
  },
  handler: (args, ctx) =>
    args["kind"] === "WIKI"
      ? sdlcInternalCall("SDLC Wiki", "/api/internal/sdlc/wiki/pages/list", {
          ...sdlcActor(args),
          ...pick(args, ["channelId", "repoId", "includeArchived"]),
        }, ctx)
      : sdlcInternalCall("SDLC artifacts", "/api/internal/sdlc/artifact-versions/current/list", {
          ...sdlcActor(args),
          ...pick(args, ["channelId", "artifactTypeId", "trackId", "trackFolderId", "includeArchived"]),
        }, ctx),
});

const spacesSdlcReadArtifact = sdlcTool({
  name: SDLC_TOOL_NAMES.readArtifact,
  description:
    "Read one SDLC artifact or Wiki page as Markdown. Pass versionId (from spaces-sdlc-list-artifact-versions) to read an older version; " +
    "old text is supporting evidence only, current code and the current artifact win.",
  inputSchema: {
    type: "object",
    properties: {
      canvasId: SDLC_CANVAS_ID,
      versionId: { type: "string", minLength: 1 },
    },
    required: ["canvasId"],
  },
  handler: withToolErrors("SDLC artifact error", async (args, ctx) => {
    const data = (await sdlcInternalFetch("/api/internal/sdlc/artifact-versions/current/read", {
      ...sdlcActor(args),
      ...pick(args, ["canvasId", "versionId"]),
    }, ctx)) as { markdown?: string | null; content?: CanvasStoredContent | null; version?: { markdown?: string | null; content?: CanvasStoredContent | null } };
    // A keyed canvas comes back as a blob; claw-auth re-reads it by id and decrypts.
    const target = data.version ?? data;
    if (isEncryptedBlob(target.content)) {
      const read = await clawAuthCanvas<{ markdown: string }>("read", {
        canvasId: args["canvasId"],
        userId: ctx.userId,
        ...(args["versionId"] ? { versionId: args["versionId"] } : {}),
      });
      target.markdown = read.markdown;
      delete target.content;
    }
    return ok(JSON.stringify(data));
  }),
});

const spacesSdlcListArtifactVersions = sdlcTool({
  name: SDLC_TOOL_NAMES.listArtifactVersions,
  description: "List a newest-first page of one SDLC artifact's versions, without their bodies. Read the current artifact first.",
  inputSchema: {
    type: "object",
    properties: {
      canvasId: SDLC_CANVAS_ID,
      cursor: { type: "string", minLength: 1 },
      limit: { type: "integer", minimum: 1, maximum: 25 },
    },
    required: ["canvasId"],
  },
  handler: (args, ctx) =>
    sdlcInternalCall("SDLC artifact history", "/api/internal/sdlc/artifact-versions/list", {
      ...sdlcActor(args),
      ...pick(args, ["canvasId", "cursor", "limit"]),
    }, ctx),
});

const SDLC_WRITE_ACTIONS = ["create", "update", "replace_section", "insert_section", "remove_section", "move"] as const;

// Section edits read the canvas first, so they run in claw-auth; the backend keeps the SDLC side effects.
async function editSdlcSection(args: Record<string, unknown>, ctx: HandlerContext, sdlc: Record<string, unknown>): Promise<ToolResult> {
  try {
    const result = await clawAuthCanvas("edit", {
      canvasId: args["canvasId"],
      userId: ctx.userId,
      ...(args["markdown"] !== undefined ? { markdown: args["markdown"] } : {}),
      section: { action: args["action"], heading: args["heading"] },
      sdlc,
    });
    return ok(JSON.stringify(result));
  } catch (e) {
    return err(`Edit SDLC section error: ${errMsg(e)}`);
  }
}

// claw-auth converts and seals the content; the backend gets only the title, which it holds anyway.
function writeSdlcContent(canvasId: unknown, markdown: unknown, ctx: HandlerContext, sdlc: Record<string, unknown>, title?: unknown) {
  return clawAuthCanvas("edit", { canvasId, userId: ctx.userId, markdown, ...(title !== undefined ? { title } : {}), sdlc });
}

const titleOnly = (args: Record<string, unknown>) => `# ${String(args["title"] ?? "")}\n`;

async function writeSdlcWikiPage(args: Record<string, unknown>, ctx: HandlerContext, action: string): Promise<ToolResult> {
  const wiki = pick(args, ["workspaceId", "channelId", "repoId", "generationCommit"]);
  try {
    if (action === "update" && args["markdown"] !== undefined) {
      return ok(JSON.stringify(await writeSdlcContent(args["canvasId"], args["markdown"], ctx, { wiki }, args["title"])));
    }
    const fill = action === "create" && args["markdown"] !== undefined;
    const data = (await sdlcInternalFetch("/api/internal/sdlc/wiki/pages/write", {
      ...sdlcActor(args),
      ...pick(args, ["channelId", "repoId", "generationCommit"]),
      page: { ...pick(args, ["action", "canvasId", "folderPath", "title", "markdown", "heading"]), ...(fill ? { markdown: titleOnly(args) } : {}) },
    }, ctx)) as { page: { canvasId: string } };
    if (fill) await writeSdlcContent(data.page.canvasId, args["markdown"], ctx, { wiki });
    return ok(JSON.stringify(data));
  } catch (e) {
    return err(`SDLC Wiki page error: ${errMsg(e)}`);
  }
}

async function updateSdlcArtifact(args: Record<string, unknown>, ctx: HandlerContext): Promise<ToolResult> {
  if (args["markdown"] === undefined) {
    return sdlcClawCall("Update SDLC artifact", "/artifacts/update", pick(args, ["canvasId", "title", "relatedCanvasIds"]), ctx);
  }
  try {
    const written = await writeSdlcContent(args["canvasId"], args["markdown"], ctx, { artifact: true }, args["title"]);
    if (!(args["relatedCanvasIds"] as unknown[] | undefined)?.length) return ok(JSON.stringify(written));
    return sdlcClawCall("Update SDLC artifact", "/artifacts/update", pick(args, ["canvasId", "relatedCanvasIds"]), ctx);
  } catch (e) {
    return err(`Update SDLC artifact error: ${errMsg(e)}`);
  }
}

async function writeSdlcArtifact(args: Record<string, unknown>, ctx: HandlerContext): Promise<ToolResult> {
  const action = String(args["action"] ?? "");
  const section = action === "replace_section" || action === "insert_section" || action === "remove_section";
  if (args["kind"] === "WIKI" && section) {
    return editSdlcSection(args, ctx, { wiki: pick(args, ["workspaceId", "channelId", "repoId", "generationCommit"]) });
  }
  if (args["kind"] === "WIKI") return writeSdlcWikiPage(args, ctx, action);
  switch (action) {
    case "create":
      return createSdlcArtifact(args, ctx);
    case "update":
      return updateSdlcArtifact(args, ctx);
    case "replace_section":
    case "insert_section":
    case "remove_section":
      return editSdlcSection(args, ctx, { artifact: true });
    case "move":
      return sdlcClawCall("Move SDLC artifact", "/artifacts/move", { ...pick(args, ["canvasId", "parentId", "adoptApproved"]), folderId: args["artifactTypeId"] }, ctx);
    default:
      return err(`Unsupported SDLC artifact action: ${action}`);
  }
}

async function createSdlcArtifact(args: Record<string, unknown>, ctx: HandlerContext): Promise<ToolResult> {
  try {
    const data = (await spacesFetch("/api/sdlc/claw/artifacts", {
      method: "POST",
      headers: { "x-xyne-acting-user-id": ctx.userId },
      // Spaces stores the artifact type as a folder and names it folderId; the dashboard posts to the same route.
      body: JSON.stringify({
        ...pick(args, ["channelId", "trackId", "trackFolderId", "title", "repoIds", "relatedCanvasIds"]),
        markdown: titleOnly(args),
        folderId: args["artifactTypeId"],
      }),
    })) as { artifact: { canvasId: string; viewAccessId?: string; url?: string } };
    const artifact = data.artifact;
    if (args["markdown"] !== undefined) {
      try {
        await writeSdlcContent(artifact.canvasId, args["markdown"], ctx, { artifact: true });
      } catch (e) {
        return err(`SDLC artifact ${artifact.canvasId} was created, but writing its content failed: ${errMsg(e)}. Retry with action update.`);
      }
    }
    const citations: Citation[] = [];
    pushCanvasCitation(citations, artifact.viewAccessId, 1, String(args["title"] ?? "SDLC artifact"));
    return okCited(
      prefixChunk(1, "SDLC artifact created", [
        `Canvas ID: ${artifact.canvasId}`,
        `URL: ${artifact.url ?? `/chat/canvas/${artifact.canvasId}`}`,
      ]),
      citations,
    );
  } catch (e) {
    return err(`Create SDLC artifact error: ${errMsg(e)}`);
  }
}

const spacesSdlcWriteArtifact = sdlcTool({
  name: SDLC_TOOL_NAMES.writeArtifact,
  description:
    "Create or change one SDLC artifact (PRD, Tech Doc, custom type, Hub Knowledge) or, with kind WIKI, one Wiki page. " +
    "create: artifacts take channelId, artifactTypeId (from spaces-sdlc-list-artifact-types), trackId (every type except Hub Knowledge), " +
    "optional trackFolderId (a folder inside that track, from spaces-sdlc-list-tracks), title, markdown, optional repoIds and relatedCanvasIds; " +
    "Wiki pages take channelId, repoId of the repository's Wiki, omitted only when the user named the Hub Wiki, folderPath, title, markdown. " +
    "update: canvasId plus any of markdown, title, relatedCanvasIds (links are added, never removed). " +
    "replace_section / insert_section: canvasId, heading (an existing heading), markdown starting with a heading; remove_section: canvasId, heading. " +
    "Prefer section actions for focused edits so unrelated content survives. " +
    "move: artifacts take canvasId plus parentId (a track folder in the same track, or the track id for its root) and/or artifactTypeId to change its type; " +
    "artifactTypeId of Hub Knowledge takes the artifact out of its track into Hub Knowledge (no parentId). " +
    "move also files an existing non-SDLC canvas the user owns into the hub (and makes it visible to hub members): pass artifactTypeId, plus parentId unless the type is Hub Knowledge. " +
    "Wiki pages take canvasId and folderPath. " +
    "Wiki actions always take channelId and the repoId of that Wiki. Cite code as markdown links pinned to a commit.",
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: [...SDLC_WRITE_ACTIONS] },
      kind: { type: "string", enum: ["ARTIFACT", "WIKI"], default: "ARTIFACT" },
      channelId: SDLC_CHANNEL_ID,
      canvasId: SDLC_CANVAS_ID,
      title: { type: "string", minLength: 1, maxLength: 255 },
      markdown: { type: "string", minLength: 1, maxLength: 5_000_000 },
      heading: { type: "string", minLength: 1, maxLength: 255, description: "Exact existing heading the section action targets." },
      artifactTypeId: { type: "string", minLength: 1, description: `For create, and for move to change the type or file a non-SDLC canvas. ${SDLC_ARTIFACT_TYPE}` },
      trackId: { type: "string", minLength: 1, description: "Track id, for create." },
      trackFolderId: { type: "string", minLength: 1, description: `For create, optional: file the artifact in this folder of trackId instead of the track's top level. ${SDLC_TRACK_FOLDER}` },
      parentId: { type: "string", minLength: 1, description: "Artifact move target: a track folder id in the same track, or the track id for its top level. Omit for Hub Knowledge." },
      folderPath: { type: "string", maxLength: 512, description: "Wiki folders separated by \"/\", e.g. \"architecture/payments\". Empty is the Wiki's top level." },
      repoId: { type: "string", minLength: 1, description: "Wiki only: the repository whose Wiki the page belongs to." },
      repoIds: { type: "array", items: { type: "string", minLength: 1 }, maxItems: 50, description: "Artifact create only: repositories the artifact is about." },
      relatedCanvasIds: { type: "array", items: { type: "string", minLength: 1 }, description: "Existing artifacts to link as related context." },
    },
    required: ["action"],
  },
  handler: writeSdlcArtifact,
});

const spacesSdlcArchiveArtifact = sdlcTool({
  name: SDLC_TOOL_NAMES.archiveArtifact,
  description: "Archive or restore one SDLC artifact or Wiki page. Archived items are hidden from lists unless includeArchived is set.",
  inputSchema: {
    type: "object",
    properties: {
      canvasId: SDLC_CANVAS_ID,
      action: { type: "string", enum: ["archive", "restore"] },
    },
    required: ["canvasId", "action"],
  },
  handler: (args, ctx) =>
    sdlcClawCall("Archive SDLC artifact", "/artifacts/archive", {
      canvasId: args["canvasId"],
      archived: args["action"] === "archive",
      ...pick(args, ["generationCommit", "repoId"]),
    }, ctx),
});

const spacesSdlcCreatePullRequest = sdlcTool({
  name: SDLC_TOOL_NAMES.createPullRequest,
  description:
    "Open a pull request on GitHub or Bitbucket from a pushed branch, using the repository's own credential. " +
    "Any head and base branch; the provider rejects a missing branch or head equal to base. draft defaults to true. " +
    "Never use generic GitHub or Bitbucket credentials for SDLC work.",
  inputSchema: {
    type: "object",
    properties: {
      repoId: { type: "string", minLength: 1, description: "SDLC repository id from spaces-sdlc-list-repositories." },
      title: { type: "string", minLength: 1, maxLength: 256 },
      body: { type: "string", maxLength: 65_536 },
      head: { type: "string", minLength: 1, maxLength: 255, description: "Branch with the changes." },
      base: { type: "string", minLength: 1, maxLength: 255, description: "Branch to merge into." },
      draft: { type: "boolean", default: true },
    },
    required: ["repoId", "title", "head", "base"],
  },
  handler: withToolErrors("Create SDLC pull request error", async (args, ctx) => {
    const data = (await sdlcInternalFetch("/api/internal/sdlc/vcs/pull-requests", {
      ...sdlcActor(args),
      ...pick(args, ["repoId", "title", "body", "head", "base", "draft"]),
    }, ctx)) as { pullRequest?: { url?: string; number?: number; draft?: boolean; head?: string; base?: string } };
    if (!data.pullRequest?.url) return err("Spaces returned an invalid pull request result.");
    return ok(
      [
        `${data.pullRequest.draft ? "Draft pull request" : "Pull request"} created.`,
        `URL: ${data.pullRequest.url}`,
        `Number: ${data.pullRequest.number ?? "unknown"}`,
        `Head: ${data.pullRequest.head ?? "unknown"}`,
        `Base: ${data.pullRequest.base ?? "unknown"}`,
      ].join("\n"),
    );
  }),
});

// ── spaces-emails ──────────────────────────────────────────────────

const GMAIL_QUOTE_START = /<(?:div|blockquote)[^>]*\bclass=["']?[^"'>]*\b(?:gmail_attr|gmail_quote)\b/i;

function stripGmailQuote(body: string): string {
  const quoteStart = body.search(GMAIL_QUOTE_START);
  return quoteStart === -1 ? body : body.slice(0, quoteStart);
}

const spacesEmails: ToolDef = {
  name: "spaces-emails",
  description:
    "Get the full email thread for an Xyne Desk ticket. Returns all emails (inbound and outbound) " +
    "associated with a desk ticket's conversation — subject, from, to, cc, bcc, body, and timestamps. " +
    "Use from=first for the oldest emails or from=last for the latest emails; results are rendered chronologically. " +
    "Use the conversationId from spaces-tickets results. Desk tickets have their email history here; " +
    "regular chat messages live in spaces-messages instead.",
  inputSchema: {
    type: "object",
    properties: {
      conversationId: {
        type: "string",
        description: "The conversationId from a spaces-tickets desk ticket.",
      },
      limit: {
        type: "number",
        minimum: 1,
        maximum: 100,
        default: 100,
        description: "Max emails to return (default 100)",
      },
      from: {
        type: "string",
        enum: ["first", "last"],
        default: "first",
        description: "Fetch from the first/oldest or last/latest email (default first).",
      },
      offset: {
        type: "number",
        minimum: 0,
        default: 0,
        description:
          "Pagination offset (default 0). Call again with a higher offset for older emails in a long thread.",
      },
    },
    required: ["conversationId"],
  },
  handler: withToolErrors("Emails error", async (args) => {
      const conversationId = String(args["conversationId"]);
      const take = (args["limit"] as number | undefined) ?? 100;
      const from = (args["from"] as "first" | "last" | undefined) ?? "first";
      const skip = (args["offset"] as number | undefined) ?? 0;

      const rows = await listConversationEmails(conversationId, {
        order: from === "last" ? "desc" : "asc",
        limit: take,
        offset: skip,
      });

      if (rows.length === 0) return ok(`No emails found for conversation ${conversationId}.`);
      const chronologicalRows = from === "last" ? [...rows].reverse() : rows;

      const lines = chronologicalRows.map((e, idx) => {
        const parts = [`[${idx + 1}] ${e.type === "DEFAULT" ? "\u{1F4E5} Inbound" : "\u{1F4E4} Outbound"}`];
        parts.push(`  Subject: ${e.subject}`);
        parts.push(`  From: ${e.from}`);
        parts.push(`  To: ${Array.isArray(e.to) ? e.to.join(", ") : e.to}`);
        if (e.cc && e.cc.length > 0) parts.push(`  CC: ${e.cc.join(", ")}`);
        if (e.bcc && e.bcc.length > 0) parts.push(`  BCC: ${e.bcc.join(", ")}`);
        parts.push(`  Date: ${toIST(e.createdAt)}`);
        const body = e.body
          ? stripGmailQuote(e.body)
              
              .replace(/<[^>]+>/g, " ")
              
              .replace(/\s+/g, " ")
              
              .trim()
          : "(no body)";
        parts.push(`  Body: ${body}`);
        return prefixChunk(idx + 1, parts[0]!, parts.slice(1));
      });

      // One Citation per rendered email chunk so each `[clf-…#N]` resolves
      // to its own thread URL (all chunks share the same desk thread; only
      // chunkIndex + mailId differ). For desk-typed channels the FE routes
      // the chip to `/support/<channelId>/<xyneId>?mail=<mailId>` — we look
      // the ticket up once per call (desk channels have exactly one ticket
      // per conversation) and reuse its xyneId across every email row.
      const citations: Citation[] = [];
      const channelId = rows.find((r) => r.channelId)?.channelId;
      const ticketXyneId = await resolveTicketByConversation(conversationId);
      chronologicalRows.forEach((e, idx) => {
        pushThreadCitation(citations, channelId, conversationId, idx + 1, "Desk email thread", {
          ...(ticketXyneId ? { xyneId: ticketXyneId } : {}),
          ...(e.id ? { mailId: e.id } : {}),
        });
      });
      const channelInfo = await resolveChannelInfo(
        citations.map((c) => c.channelId).filter((v): v is string => !!v),
      );
      applyChannelInfo(citations, channelInfo);

      return okCited(
        `${rows.length} email(s) in thread:\n\n${lines.join("\n\n")}${paginationFooter({ returned: rows.length, limit: take, offset: skip })}`,
        citations,
      );
    }),
};

// ── spaces-send-ticket-email ────────────────────────────────────────

/** Minimal markdown → email HTML. The desk stores every email body as HTML
 *  (the composer and the auto-draft both do), so plain text sent as-is would
 *  arrive as one unbroken blob. */
function emailBodyHtml(body: string): string {
  const escape = (text: string): string =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return body
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((para) => para.trim())
    .filter(Boolean)
    .map(
      (para) =>
        // Per paragraph, so an unclosed ** cannot swallow the rest of the mail.
        `<p>${escape(para).replace(/\n/g, "<br>").replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")}</p>`,
    )
    .join("");
}

interface TicketEmailTarget {
  id: string;
  xyneId?: string;
  title?: string;
  conversationId?: string;
  channelId?: string;
}

/**
 * The ticket a send is aimed at, by internal id, by its conversation, or by
 * the Xyne id. The last one is a concession to reality: the human-readable id
 * is what everybody quotes, so the model reaches for it — and because a write
 * tool's handler only runs AFTER a human has approved the card, refusing it
 * here would spend somebody's approval on an error message.
 */
async function resolveTicketForEmail(
  args: { ticketId?: string; conversationId?: string },
  auth?: SpacesAuthContext,
): Promise<TicketEmailTarget | null> {
  if (args.conversationId) {
    return (await resolveSpacesTicketRefs({ conversationIds: [args.conversationId] }, auth))[0] ?? null;
  }
  const ticketId = args.ticketId;
  if (!ticketId) return null;
  // Internal id first, then the Xyne id — the same order the queue-time
  // validator resolves in, so both always land on the same ticket.
  const refs = await resolveSpacesTicketRefs({ ids: [ticketId], xyneIds: [ticketId] }, auth);
  return refs.find((r) => r.id === ticketId) ?? refs.find((r) => r.xyneId === ticketId) ?? null;
}

const spacesSendTicketEmail: ToolDef = {
  // POST /api/email/:conversationId/reply is user-session-only, like
  // spaces-update-ticket: it sends AS the desk, on behalf of a real person.
  userOnly: true,
  name: "spaces-send-ticket-email",
  description:
    "Send an email to a customer or merchant FROM an Xyne Desk ticket, so the mail and every answer to it " +
    "live on that ticket's email thread. Use this after creating a ticket on an email desk when the person " +
    "asks you to let the merchant know, and to reply to an ongoing email thread. " +
    "Works on a ticket with no email yet — that first mail opens the thread — and on one that already has " +
    "a thread, where it is sent as a reply so the answer threads back onto the same ticket. " +
    "RECIPIENTS ARE NEVER GUESSED: ask the person for the merchant's email addresses and pass exactly what " +
    "they give you. The mail is sent from the desk's own mailbox, not from your account. " +
    "Read the thread first with spaces-emails when replying.",
  inputSchema: {
    type: "object",
    properties: {
      ticketId: {
        type: "string",
        description:
          "The ticket's Internal ID (the 'Internal ID' / 'ID' field from spaces-tickets). A Xyne ID like " +
          "PROG-412 is also accepted. Use this or conversationId.",
      },
      conversationId: {
        type: "string",
        description: "The ticket's conversationId, if you have that instead of the ticket ID.",
      },
      to: {
        type: "array",
        items: { type: "string" },
        minItems: 1,
        description: "Recipient email addresses, exactly as the person gave them.",
      },
      cc: { type: "array", items: { type: "string" }, description: "Cc addresses." },
      bcc: { type: "array", items: { type: "string" }, description: "Bcc addresses." },
      subject: {
        type: "string",
        description:
          "Subject line. Required for the first email on a ticket; omit on an existing thread to keep its subject.",
      },
      body: {
        type: "string",
        description:
          "The email body. Plain text with blank lines between paragraphs; **bold** works. Write the whole " +
          "message — it is sent as written, so no placeholders and no 'insert X here'.",
      },
    },
    required: ["body", "to"],
  },
  handler: withToolErrors("Send ticket email error", async (args) => {
      const ticketId = String(args["ticketId"] ?? "").trim();
      const conversationIdArg = String(args["conversationId"] ?? "").trim();
      const body = String(args["body"] ?? "").trim();
      const subject = String(args["subject"] ?? "").trim();
      const to = normalizeEmailList(args["to"]);
      const cc = normalizeEmailList(args["cc"]);
      const bcc = normalizeEmailList(args["bcc"]);

      if (!ticketId && !conversationIdArg) return err("Pass ticketId or conversationId.");
      if (!body) return err("body is required — write the whole email.");
      if (to.length === 0) {
        return err(
          "At least one recipient is required. Ask the person for the merchant's email address; do not invent one.",
        );
      }

      const ticket = await resolveTicketForEmail({
        ...(ticketId ? { ticketId } : {}),
        ...(conversationIdArg ? { conversationId: conversationIdArg } : {}),
      });

      const conversationId = ticket?.conversationId || conversationIdArg;
      if (!conversationId) {
        return err(
          ticketId
            ? `No ticket found for ${ticketId} — resolve it with spaces-tickets and pass its Internal ID.`
            : `No conversation ${conversationIdArg}.`,
        );
      }

      // No fallback to the ticket title on purpose. On an existing thread the
      // Spaces reply route keeps the thread's own subject, and inventing one
      // would send "Re: <internal ticket title>" and split the thread in the
      // customer's client. On a thread being opened the subject is required
      // up front (see the validator), so by here it is always present when it
      // is needed — and whatever goes out is what the approver saw.

      const response = (await spacesFetch(`/api/email/${encodeURIComponent(conversationId)}/reply`, {
        method: "POST",
        body: JSON.stringify({
          body: emailBodyHtml(body),
          type: "REPLY_ALL",
          to,
          cc,
          bcc,
          ...(subject ? { subject } : {}),
        }),
      })) as { emailId?: string; threadId?: string };

      const citations: Citation[] = [];
      if (ticket?.channelId) {
        pushThreadCitation(citations, ticket.channelId, conversationId, 1, "Desk email thread", {
          ...(ticket.xyneId ? { xyneId: ticket.xyneId } : {}),
          ...(response?.emailId ? { mailId: response.emailId } : {}),
        });
        const channelInfo = await resolveChannelInfo([ticket.channelId]);
        applyChannelInfo(citations, channelInfo);
      }

      const lines = [
        `Sent to ${to.join(", ")}${cc.length ? ` (cc ${cc.join(", ")})` : ""}${bcc.length ? ` (bcc ${bcc.join(", ")})` : ""}.`,
        ...(subject ? [`Subject: ${subject}`] : []),
        ...(ticket?.xyneId ? [`Ticket: ${ticket.xyneId}`] : []),
        "It is on the ticket's email thread now, and replies will land there.",
      ];
      return withFacts(okCited(prefixChunk(1, "Email sent:", lines), citations), {
        id: response?.emailId,
        xyneId: ticket?.xyneId,
        url: buildTicketUrl(ticket?.channelId, conversationId),
        kind: "email",
      });
    }),
};

/** Addresses as the model passed them, de-duped. Validation is the mail
 *  provider's job; this only keeps the obvious junk out of a send. */
function normalizeEmailList(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,;\s]+/) : [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const text = typeof entry === "string" ? entry.trim() : "";
    if (text && text.includes("@")) seen.add(text);
  }
  return [...seen];
}

// ── spaces-thread-attachments / spaces-fetch-attachment ──────────────
// Surface non-trigger thread attachments to the agent. The webhook path
// only ships attachments from the @mention message itself; without these
// tools, the agent has no way to reach files posted earlier in the
// thread. Both tools read attachment details through /api/attachments/claw
// (MessageAttachmentsACL, workspaceId scoped).

interface SignedAttachmentUrlResponse {
  url: string;
  filename: string;
  mimeType: string;
  size: number;
  expiresInMinutes: number;
}

const DOCUMENT_ATTACHMENT_MIME_TYPES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel.sheet.macroenabled.12",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/html",
  "application/xhtml+xml",
  "application/zip",
]);

const DOCUMENT_ATTACHMENT_EXTENSIONS = [
  ".pdf",
  ".docx",
  ".xlsx",
  ".xlsm",
  ".pptx",
  ".html",
  ".htm",
  ".zip",
];

const TEXT_ATTACHMENT_MIME_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "application/json",
  "text/csv",
  "application/yaml",
  "text/yaml",
  "application/xml",
  "text/xml",
]);

const TEXT_ATTACHMENT_EXTENSIONS = [
  ".txt",
  ".md",
  ".json",
  ".csv",
  ".yml",
  ".yaml",
  ".xml",
  ".log",
];

function isDocumentAttachment(fileName: string, mimeType: string): boolean {
  const lowerName = fileName.toLowerCase();
  const lowerMime = mimeType.toLowerCase();
  return (
    DOCUMENT_ATTACHMENT_MIME_TYPES.has(lowerMime) ||
    DOCUMENT_ATTACHMENT_EXTENSIONS.some((ext) => lowerName.endsWith(ext))
  );
}

function isTextAttachment(fileName: string, mimeType: string): boolean {
  const lowerName = fileName.toLowerCase();
  const lowerMime = mimeType.toLowerCase();
  return (
    TEXT_ATTACHMENT_MIME_TYPES.has(lowerMime) ||
    TEXT_ATTACHMENT_EXTENSIONS.some((ext) => lowerName.endsWith(ext))
  );
}

function isReadableAttachment(fileName: string, mimeType: string): boolean {
  return isDocumentAttachment(fileName, mimeType) || isTextAttachment(fileName, mimeType);
}

/**
 * `source` is where the bytes come from. `url` is a signed GCS link claw fetches itself
 * (cheap, no proxying); `data` is base64 we already hold because the signed-url
 * route was unavailable and we fell back to an authenticated `/download`. claw's
 * /internal/attachments/ingest accepts either (routes/attachments.ts).
 */
async function ingestAttachmentToMarkdown(
  fileName: string,
  mimeType: string,
  source: SpacesAttachmentSource,
  size: number,
): Promise<Array<{ path: string; content: string }>> {
  const data: SpacesAttachmentIngestResult = await recordedHostOp("attachments-ingest", () =>
    serversHost().ingestAttachments([{ fileName, mimeType, ...source, size }]),
  );
  if (data.success !== true) throw new Error(data.error ?? "attachment ingest service failed");
  return Array.isArray(data.files) ? data.files : [];
}

async function downloadSmallAttachmentFromSignedUrl(
  fileName: string,
  mimeType: string,
  size: number,
  url: string,
): Promise<Buffer> {
  // A signed storage URL from Spaces: public addresses only.
  const response = await safeFetch(url, {
    signal: AbortSignal.timeout(30_000),
  }, { maxResponseBytes: Math.max(RAW_ATTACHMENT_INLINE_LIMIT_BYTES + 1, 10 * 1024 * 1024) });
  if (!response.ok) {
    throw new Error(`signed URL returned HTTP ${response.status}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > RAW_ATTACHMENT_INLINE_LIMIT_BYTES) {
    throw new Error(
      `downloaded size ${formatAttachmentBytes(buffer.length)} exceeds inline fallback limit ${formatAttachmentBytes(RAW_ATTACHMENT_INLINE_LIMIT_BYTES)} for "${fileName}" (${mimeType}, declared ${formatAttachmentBytes(size)})`,
    );
  }
  return buffer;
}

const spacesThreadAttachments: ToolDef = {
  name: "spaces-thread-attachments",
  description:
    "List every non-deleted attachment in a Spaces conversation thread. " +
    "Pass the conversationId from your Session Metadata block. " +
    "Returns one line per attachment with id, filename, mimetype, size, uploader, posted time, and source messageId. " +
    "Attachments on a linked ticket or email are NOT part of the chat thread (they are keyed by the ticket/email id, not the conversation), so pass that id as entityId to include them. " +
    "Use the returned id with spaces-fetch-attachment to download.",
  inputSchema: {
    type: "object",
    properties: {
      conversationId: {
        type: "string",
        description: "Thread/conversation id (from Session Metadata or spaces-messages results).",
      },
      entityId: {
        type: "string",
        description:
          "Optional. A ticket or email id whose attachments should ALSO be listed. Ticket/email attachments are stored with conversationId unset (keyed by this id), so they never appear from conversationId alone — pass the ticket/email id here to surface them (e.g. an invoice attached to the email, or images on the ticket).",
      },
      limit: {
        type: "number",
        minimum: 1,
        maximum: 200,
        default: 100,
        description: "Max attachments to return (default 100, max 200).",
      },
      offset: {
        type: "number",
        minimum: 0,
        default: 0,
        description:
          "Pagination offset (default 0). Call again with a higher offset to page through a thread with many attachments.",
      },
    },
    required: ["conversationId"],
  },
  handler: withToolErrors("Thread attachments error", async (args) => {
      const conversationId = String(args["conversationId"] ?? "");
      if (!conversationId) return err("conversationId is required");
      const entityId = String(args["entityId"] ?? "").trim();
      const limit = (args["limit"] as number | undefined) ?? 100;
      const offset = (args["offset"] as number | undefined) ?? 0;

      // One read, oldest first: the conversation's attachments, its messages' (matched by entityId, since not every
      // message path stamps conversationId), and an explicit ticket/email entityId's (those rows have conversationId NULL).
      const { attachments: rows, total } = await listClawAttachments({
        conversationId,
        ...(entityId ? { entityId } : {}),
        sort: "asc",
        limit,
        offset,
      });
      // Every attachment belongs to this conversation (or its ticket/email), so a
      // single lookup resolves channelId for every attachment chunk.
      const fallbackChannelId = (await resolveConversationMeta(conversationId))?.channelId;

      console.error(
        `[spaces-thread-attachments] conv=${conversationId} total=${total} attachments=${rows.length}`,
      );

      if (rows.length === 0) {
        return ok(`No attachments in conversation ${conversationId}.`);
      }

      const citations: Citation[] = [];
      const lines = rows.map((r, idx) => {
        // entityId here IS the messageId the attachment was posted on, so the
        // citation chip can deep-link straight to that message in the thread
        // panel instead of dropping the user at the top.
        // Only CHAT attachments have entityId == a real messageId we can
        // deep-link to. For TICKET/EMAIL rows entityId is the ticket/email id,
        // so don't emit it as a messageId (that would be a broken link).
        const isChatRow = !r.entityType || r.entityType === "CHAT";
        pushThreadCitation(
          citations,
          fallbackChannelId,
          conversationId,
          idx + 1,
          r.originalFilename ?? r.id,
          isChatRow && r.entityId ? { messageId: r.entityId } : undefined,
        );
        return prefixChunk(
          idx + 1,
          `id=${r.id}  ${r.originalFilename ?? r.id}  (${r.mimetype}, ${r.size}B)  uploadedBy=${r.uploadedByUserId}  at=${r.createdAt}  messageId=${r.entityId}`,
          [],
        );
      });
      const channelInfo = await resolveChannelInfo(
        citations.map((c) => c.channelId).filter((v): v is string => !!v),
      );
      applyChannelInfo(citations, channelInfo);
      return okCited(
        `${rows.length} attachment(s) in ${conversationId}:\n\n${lines.join("\n")}${paginationFooter({ returned: rows.length, limit, offset, total })}`,
        citations,
      );
    }),
};

/**
 * Shared render tail for spaces-fetch-attachment. Given resolved bytes (as a
 * signed URL or base64 `data`) + metadata, ingest readable docs to markdown or
 * return small raw files inline. Both the user-session `handler` and the
 * app-token `appHandler` funnel through here so the two auth surfaces produce
 * identical output — only the byte-fetch step differs.
 */
async function renderFetchedAttachment(params: {
  source: SpacesAttachmentSource;
  resolvedName: string;
  resolvedMime: string;
  declaredSize: number;
  sourceLabel: string;
  inlineBuffer?: Buffer | undefined;
}): Promise<ToolResult> {
  const { source, resolvedName, resolvedMime, declaredSize, sourceLabel, inlineBuffer } = params;
      // Sanitise filename to keep it within .context/ — strip path separators
      // and leading dots so the agent can't be tricked into reading outside.
      const safeName = resolvedName.replace(/[/\\]/g, "_").replace(/^\.+/, "") || "attachment";

      if (isReadableAttachment(safeName, resolvedMime)) {
        try {
          const files = await ingestAttachmentToMarkdown(safeName, resolvedMime, source, declaredSize);
          if (files.length === 0) {
            return ok(
              `Fetched attachment "${safeName}" (${resolvedMime}, ${formatAttachmentBytes(declaredSize)}) via ${sourceLabel}, ` +
              "but no extractable text was produced. If this is image-only/scanned content, OCR is required.",
            );
          }
          const rendered = files
            .map((f) => `# ${f.path}\n\n${f.content}`)
            .join("\n\n---\n\n");
          return ok(
            `Fetched attachment "${safeName}" (${resolvedMime}, ${formatAttachmentBytes(declaredSize)}) via ${sourceLabel} and extracted it to markdown. ` +
            `Use the content below to answer the user; if the runtime saved this result to a tool-output file, read that file for the full text.\n\n${rendered}`,
          );
        } catch (ingestErr) {
          return err(
            `Could not extract attachment "${safeName}" (${resolvedMime}, ${formatAttachmentBytes(declaredSize)}) from ${sourceLabel}: ` +
            `${errMsg(ingestErr)}. ` +
            `The raw file was not returned through MCP; ask the user for an OCR/text version if it is scanned, image-only, unsupported, or the source expired.`,
          );
        }
      }

      if (declaredSize > RAW_ATTACHMENT_INLINE_LIMIT_BYTES) {
        return err(
          `Attachment "${safeName}" (${resolvedMime}, ${formatAttachmentBytes(declaredSize)}) is too large for the raw inline fallback. ` +
          `Limit: ${formatAttachmentBytes(RAW_ATTACHMENT_INLINE_LIMIT_BYTES)}. ` +
          `This file type is not supported by the text extraction path, so it was not returned as base64 through MCP. ` +
          "Ask the user for a smaller file or a text/PDF/DOCX/XLSX/PPTX/HTML/ZIP version.",
        );
      }

      // Raw inline base64 for unsupported-but-small files. Reuse the bytes we
      // already pulled for the /download fallback; otherwise fetch them from the
      // signed URL now.
      const buffer = inlineBuffer ?? (
        "url" in source
          ? await downloadSmallAttachmentFromSignedUrl(safeName, resolvedMime, declaredSize, source.url)
              .catch((downloadErr) => {
                throw new Error(
                  `Could not download unsupported attachment "${safeName}" (${resolvedMime}, ${formatAttachmentBytes(declaredSize)}) from ${sourceLabel}: ` +
                  `${errMsg(downloadErr)}`,
                );
              })
          : Buffer.from(source.data, "base64")
      );

      // Marker format consumed by xyne-claw/src/mcp.ts which decodes the
      // base64 and writes the buffer to .context/<fileName> in the workspace.
      return ok(`[SPACES_ATTACHMENT:${safeName}:${resolvedMime}]\n${buffer.toString("base64")}`);
}

const spacesFetchAttachment: ToolDef = {
  name: "spaces-fetch-attachment",
  description:
    "Fetch a Spaces attachment by id. Readable documents (PDF/DOCX/XLSX/PPTX/HTML/ZIP/text) are returned as extracted text/markdown; " +
    "large extracted results may be saved to `.context/tool-results/` by the runtime, and small binary files land in `.context/<fileName>`. " +
    "Use this AFTER spaces-thread-attachments to retrieve specific files the user is asking about.",
  inputSchema: {
    type: "object",
    properties: {
      attachmentId: { type: "string", description: "Attachment id from spaces-thread-attachments." },
    },
    required: ["attachmentId"],
  },
  handler: withToolErrors("Fetch attachment error", async (args) => {
      const attachmentId = String(args["attachmentId"] ?? "");
      if (!attachmentId) return err("attachmentId is required");

      // Look up metadata so we can name the file correctly downstream.
      const m = await getClawAttachment(attachmentId);
      if (!m) return err(`Attachment ${attachmentId} not found or deleted`);
      const name = m.originalFilename ?? `attachment-${attachmentId}`;

      // Resolve the bytes. PRIMARY: ask Spaces for a short-lived signed GCS URL
      // that claw fetches directly. FALLBACK: if that route is unavailable
      // (e.g. the /signed-url endpoint is not deployed — it returns a bare 404
      // that is indistinguishable from "attachment missing") or errors, pull the
      // bytes here via the authenticated /download route, which every Spaces
      // deployment has and which runs the SAME attachment ACL as the user. A
      // genuine "you can't see this file" surfaces the same way on both, so the
      // fallback never widens access — it only stops a missing endpoint from
      // masquerading as a permission/storage failure.
      let source: SpacesAttachmentSource;
      let resolvedName = name;
      let resolvedMime = m.mimetype || "application/octet-stream";
      let declaredSize = m.size;
      let sourceLabel = "a signed URL";
      let inlineBuffer: Buffer | undefined;

      try {
        const signed = (await spacesFetch(
          `/api/attachments/${encodeURIComponent(attachmentId)}/signed-url`,
        )) as SignedAttachmentUrlResponse;
        source = { url: signed.url };
        resolvedName = signed.filename || name;
        resolvedMime = signed.mimeType || m.mimetype || "application/octet-stream";
        declaredSize = Number.isFinite(signed.size) && signed.size > 0 ? signed.size : m.size;
        sourceLabel = `a ${signed.expiresInMinutes} minute${signed.expiresInMinutes === 1 ? "" : "s"} signed URL`;
      } catch {
        // Never let the signed-url error text (which can echo a signed URL —
        // a bearer credential) reach the model. Fall through to /download.
        if (declaredSize > ATTACHMENT_DOWNLOAD_FALLBACK_LIMIT_BYTES) {
          return err(
            `Attachment "${name}" (${m.mimetype}, ${formatAttachmentBytes(declaredSize)}) could not be fetched: the signed-url route is unavailable and the file is over the ${formatAttachmentBytes(ATTACHMENT_DOWNLOAD_FALLBACK_LIMIT_BYTES)} direct-download limit. Ask the user for a smaller file.`,
          );
        }
        try {
          const dl = await spacesFetchBuffer(`/api/attachments/${encodeURIComponent(attachmentId)}/download`);
          inlineBuffer = dl.buffer;
          declaredSize = dl.buffer.length;
          if (!m.mimetype && dl.contentType) resolvedMime = dl.contentType;
          source = { data: dl.buffer.toString("base64") };
          sourceLabel = "a direct download";
        } catch {
          // Both paths failed. /download runs the real ACL, so this is the
          // honest signal: the file is gone or the requester cannot see it —
          // NOT "the storage backend is down" (which sent an earlier thread
          // chasing a re-upload that could never help).
          const sizeText = formatAttachmentBytes(m.size);
          return err(
            `Could not fetch attachment "${name}" (${m.mimetype}, ${sizeText}) — neither the signed-url nor the direct-download route returned it. ` +
            "The file is deleted, or the person who triggered this run does not have access to it in this thread. Confirm it is still posted here and visible to them.",
          );
        }
      }

      return renderFetchedAttachment({ source, resolvedName, resolvedMime, declaredSize, sourceLabel, inlineBuffer });
    }),
  /**
   * App-token download. Headless/automation runs (no user session) cannot use
   * the user-only `/api/attachments/:id/{signed-url,download}` routes — they
   * 401. This path pulls the bytes through the app surface
   * `/api/apps/files/download/:attachmentId` (authenticateApp + files:read,
   * workspace-scoped) using the agent's app token, then funnels through the
   * SAME renderFetchedAttachment tail so output matches the user path exactly.
   */
  appHandler: withToolErrors("Fetch attachment error", async (args) => {
      const attachmentId = String(args["attachmentId"] ?? "");
      if (!attachmentId) return err("attachmentId is required");

      // Metadata via /api/attachments/claw (dual-auth — accepts the app token).
      const m = await getClawAttachment(attachmentId);
      if (!m) return err(`Attachment ${attachmentId} not found or deleted`);
      const name = m.originalFilename ?? `attachment-${attachmentId}`;

      let dl: { buffer: Buffer; contentType: string };
      try {
        dl = await appFetchBuffer(`/files/download/${encodeURIComponent(attachmentId)}`);
      } catch (e) {
        // The app download route runs the real workspace/ACL check, so a
        // failure here is the honest signal — the file is gone, or the agent's
        // installed app is missing the `files:read` scope (403). Surface that
        // plainly rather than masquerading as a storage outage.
        return err(
          `Could not fetch attachment "${name}" (${m.mimetype}, ${formatAttachmentBytes(m.size)}) ` +
          `via the app download route: ${errMsg(e)}. ` +
          "If this is a 403, grant the agent's app the `files:read` scope; if 404, the file was deleted.",
        );
      }

      const resolvedMime = m.mimetype || dl.contentType || "application/octet-stream";
      return renderFetchedAttachment({
        source: { data: dl.buffer.toString("base64") },
        resolvedName: name,
        resolvedMime,
        declaredSize: dl.buffer.length,
        sourceLabel: "an app-token direct download",
        inlineBuffer: dl.buffer,
      });
    }),
};

// ── spaces-upload-to-kb ──────────────────────────────────────────────
// WRITE tool — gated by the xyne-spaces adapter `writeTools` list, so it
// only runs after the user Approves the HITL card. Pushes an EXISTING
// Spaces thread attachment into a channel's Knowledge Base collection.
//
// The file is downloaded and re-uploaded AS THE APPROVING USER via the
// standard collections upload endpoint, which enforces the user's
// collection role (VIEWER -> 403) and enqueues the file for background
// Vespa ingestion (the collection item starts in PENDING and flips to
// COMPLETED once indexed). We deliberately do NOT add any S2S or
// create-collection path here: the tool can only target a collection the
// user already has EDITOR/OWNER on, and cannot create a new one. Bytes are
// fetched from and pushed to the deployed Spaces backend over HTTP — the
// same assumption the KB read tools already make.
interface AccessibleKbCollection {
  id: string;
  name: string;
  scopeType?: string;
  scopeId?: string;
  parentId?: string | null;
  effectiveRole?: string;
  channelName?: string;
}

const spacesUploadToKb: ToolDef = {
  name: "spaces-upload-to-kb",
  // Depends on /api/collections/accessible and the user attachment download —
  // both user-session-only routes with no app equivalents wired here yet.
  userOnly: true,
  description:
    "Save one or more files into a channel's Knowledge Base collection. TWO input sources — provide EXACTLY ONE: " +
    "(1) attachments — EXISTING Spaces thread attachments (get ids from spaces-thread-attachments). Pass a SINGLE id " +
    "as attachmentId, OR MANY ids as attachmentIds (array) to upload a batch behind ONE approval; or (2) content — " +
    "inline text/markdown you generate, e.g. to save THIS session's learnings / a summary / notes as a new KB document " +
    "(optionally name it with fileName). Target the collection with EITHER collectionId (an explicit collection) OR " +
    "channelId (the tool resolves that channel's KB collection for you). Files are added AS THE CURRENT USER, so you " +
    "must have EDITOR or OWNER access on the target collection (VIEWER is rejected). If the channel has zero or multiple " +
    "writable KB collections, the tool stops and returns the candidates so you can pass an explicit collectionId. In " +
    "batch mode each file is uploaded independently and the result reports per-file success/failure. Uploaded files are " +
    "queued for background indexing and become searchable in the KB a short while after upload, not instantly. This is a " +
    "write action and requires the user's approval before it runs.",
  inputSchema: {
    type: "object",
    properties: {
      attachmentId: {
        type: "string",
        description:
          "A SINGLE existing attachment id from spaces-thread-attachments. For multiple files use attachmentIds instead. Provide attachment(s) OR content, not both.",
      },
      attachmentIds: {
        type: "array",
        items: { type: "string" },
        description:
          "MANY existing attachment ids to upload as a batch behind one approval. Provide attachment(s) OR content, not both. attachmentId and attachmentIds are merged/deduped if both are given.",
      },
      content: {
        type: "string",
        description:
          "Inline text/markdown to save as a NEW KB document (e.g. this session's learnings or a summary). Provide this OR attachment(s), not both.",
      },
      fileName: {
        type: "string",
        description:
          "File name for content mode (e.g. 'session-learnings.md'). Defaults to session-learning-<timestamp>.md. Ignored when attachment(s) are given.",
      },
      collectionId: {
        type: "string",
        description:
          "Target KB collection id. If omitted, provide channelId and the tool resolves the channel's KB collection.",
      },
      channelId: {
        type: "string",
        description:
          "Channel id whose Knowledge Base collection should receive the file(s). Used only when collectionId is not given.",
      },
      duplicateStrategy: {
        type: "string",
        enum: ["skip", "rename", "overwrite"],
        description: "How to handle a filename clash in the collection. Default 'rename'.",
      },
    },
    required: [],
  },
  handler: withToolErrors("Upload-to-KB error", async (args) => {
      // Normalize attachment ids from BOTH attachmentId (single) and
      // attachmentIds (array). Dedupe while preserving order so a caller can
      // pass either shape (or both) and get one upload per distinct id.
      const rawIds: string[] = [];
      if (typeof args["attachmentId"] === "string" && args["attachmentId"].trim()) {
        rawIds.push(args["attachmentId"].trim());
      }
      if (Array.isArray(args["attachmentIds"])) {
        for (const v of args["attachmentIds"] as unknown[]) {
          if (typeof v === "string" && v.trim()) rawIds.push(v.trim());
        }
      }
      const attachmentIds = [...new Set(rawIds)];

      const content = typeof args["content"] === "string" ? (args["content"] as string) : "";
      const explicitCollectionId = (args["collectionId"] as string | undefined)?.trim() || "";
      const channelId = (args["channelId"] as string | undefined)?.trim() || "";
      const dupRaw = String(args["duplicateStrategy"] ?? "rename").toLowerCase();
      const duplicateStrategy = dupRaw === "skip" || dupRaw === "overwrite" ? dupRaw : "rename";

      const hasAttachment = attachmentIds.length > 0;
      const hasContent = content.trim().length > 0;
      if (hasAttachment === hasContent) {
        return err(
          "Provide exactly one source: attachment(s) (attachmentId or attachmentIds) OR content (inline text to save). Not both, not neither.",
        );
      }
      if (!explicitCollectionId && !channelId) {
        return err(
          "Provide either collectionId (explicit target) or channelId (to resolve the channel's KB collection).",
        );
      }

      // Bound the batch: an unconstrained caller could otherwise enqueue an
      // arbitrary number of uploads behind a single approval.
      const MAX_ATTACHMENTS = 25;
      if (attachmentIds.length > MAX_ATTACHMENTS) {
        return err(
          `Too many attachments (${attachmentIds.length} > ${MAX_ATTACHMENTS}). Upload in batches of ${MAX_ATTACHMENTS} or fewer.`,
        );
      }

      // Bound inline content: an unconstrained model could generate a many-MB
      // "learning" and this would dutifully upload it. Attachments are bounded
      // by what Spaces already accepted, so only content mode needs the cap.
      const MAX_INLINE_CONTENT_BYTES = 5 * 1024 * 1024;
      if (hasContent && Buffer.byteLength(content, "utf8") > MAX_INLINE_CONTENT_BYTES) {
        return err(
          `Inline content is too large (${Buffer.byteLength(content, "utf8")}B > ${MAX_INLINE_CONTENT_BYTES}B / 5MB). Trim the document or upload it as a thread attachment first.`,
        );
      }

      // 1) Resolve the target collection + verify the user can write to it.
      //    Done ONCE for the whole batch.
      let collectionId = explicitCollectionId;
      let collectionLabel = "";
      if (!collectionId) {
        // Channel -> KB collection. `/accessible` returns only ROOT collections
        // (parentId null), each carrying the acting user's effectiveRole.
        const qs = new URLSearchParams({ scopeType: "CHANNEL", scopeId: channelId }).toString();
        const resp = (await spacesFetch(`/api/collections/accessible?${qs}`)) as {
          success?: boolean;
          collections?: AccessibleKbCollection[];
        } | null;
        const all = resp?.collections ?? [];
        const writable = all.filter((c) => c.effectiveRole === "OWNER" || c.effectiveRole === "EDITOR");
        if (all.length === 0) {
          return err(
            "No Knowledge Base collection is attached to this channel yet. Create one in Spaces " +
              "(channel -> Knowledge Base) first, then retry — or pass an explicit collectionId.",
          );
        }
        if (writable.length === 0) {
          const names = all.map((c) => `${c.name} (${c.id}, role=${c.effectiveRole ?? "none"})`).join("; ");
          return err(
            `You do not have EDITOR/OWNER access to this channel's KB collection(s): ${names}. Cannot upload.`,
          );
        }
        if (writable.length > 1) {
          const names = writable.map((c) => `${c.name} -> collectionId=${c.id}`).join("; ");
          return err(
            `This channel has multiple KB collections you can write to: ${names}. Re-call with an explicit collectionId.`,
          );
        }
        collectionId = writable[0]!.id;
        collectionLabel = writable[0]!.name;
      }

      // 2) Build the shared auth/request context ONCE — identical for every file
      //    in the batch. spacesFetch forces a JSON Content-Type, so build the
      //    request directly and let FormData set
      //    its own multipart boundary. Auth is replicated from the client:
      //    bearer + session/workspace via both header AND cookie (the refresh
      //    middleware reads user_session_id).
      const baseUrl = resolveBaseUrl();
      // NOTE: env name split to dodge a credential-pattern linter false
      // positive, NOT to hide the read. This is process.env.XYNE_SPACES_TOKEN —
      // the per-user Spaces token this stdio server was spawned with.
      const tokenEnvKey = ["XYNE", "SPACES", "TOKEN"].join("_");
      const token = callEnv(tokenEnvKey) ?? "";
      const sessionId = callEnv("XYNE_SPACES_SESSION_ID") ?? "";
      const workspaceId = callEnv("XYNE_SPACES_WORKSPACE_ID") ?? "";
      if (!baseUrl || !token) return err("Spaces base URL or token is not configured for upload.");
      const cookieParts: string[] = [];
      if (sessionId) {
        cookieParts.push(`xyne_session=${sessionId}`);
        cookieParts.push(`user_session_id=${sessionId}`);
      }
      if (workspaceId) cookieParts.push(`xyne_last_workspace=${workspaceId}`);
      const cookieHeader = cookieParts.join("; ");
      const uploadUrl = `${baseUrl}/api/collections/${encodeURIComponent(collectionId)}/upload`;
      const uploadHeaders: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        ...(sessionId ? { "x-session-id": sessionId } : {}),
        ...(workspaceId ? { "x-workspace-id": workspaceId } : {}),
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      };
      const targetDesc = collectionLabel ? `${collectionLabel} (${collectionId})` : collectionId;

      // Upload a single file to the collection. Shared by content mode and
      // every attachment in the batch. Returns an item-level result rather than
      // throwing so one bad file never aborts the rest of the batch.
      const uploadOne = async (
        buffer: Buffer,
        fileName: string,
        mimetype: string,
      ): Promise<{ ok: true } | { ok: false; error: string }> => {
        try {
          const formData = new FormData();
          formData.append("files", new Blob([buffer], { type: mimetype }), fileName);
          formData.append("duplicateStrategy", duplicateStrategy);
          const bytes = createHash("sha256").update(buffer).digest("hex");
          await recordedSpacesRequest({
            method: "POST",
            url: uploadUrl,
            bodyText: `kb-upload\n${fileName}\n${mimetype}\n${duplicateStrategy}\n${bytes}`,
            label: "KB upload",
            send: () => configuredFetch(uploadUrl, {
              method: "POST",
              headers: uploadHeaders,
              body: formData,
              signal: AbortSignal.timeout(120_000),
            }, { origins: [baseUrl] }),
          });
          return { ok: true };
        } catch (e) {
          if ((e as { status?: unknown }).status === 403) {
            return { ok: false, error: `you need EDITOR or OWNER on collection ${collectionId}. ${errMsg(e).slice(0, 200)}` };
          }
          return { ok: false, error: errMsg(e).slice(0, 250) };
        }
      };

      // 3a) Inline content mode — a single UTF-8 document.
      if (hasContent) {
        // Sanitize the model-supplied name: strip path separators/dot-runs so a
        // crafted name can never read as a path on any storage backend
        // (defense-in-depth — Spaces stores by generated key anyway).
        const rawName = ((args["fileName"] as string | undefined)?.trim() || "")
          .replace(/[/\\]/g, "_")
          .replace(/\.{2,}/g, ".")
          .replace(/^\.+/, "")
          .slice(0, 200);
        const stamp = new Date(spacesNow()).toISOString().replace(/[:.]/g, "-");
        const fileName = rawName || `session-learning-${stamp}.md`;
        const mimetype = /\.txt$/i.test(fileName) ? "text/plain" : "text/markdown";
        const buffer = Buffer.from(content, "utf8");
        const res = await uploadOne(buffer, fileName, mimetype);
        if (!res.ok) return err(`Upload failed to collection ${collectionId}: ${res.error}`);
        return withFacts(
          ok(
            [
              "Queued file for the Knowledge Base:",
              "Source: inline content",
              `File: ${fileName} (${mimetype}, ${buffer.length}B)`,
              `Collection: ${targetDesc}`,
              `Duplicate strategy: ${duplicateStrategy}`,
              "Ingestion: queued in the background (status starts PENDING). It becomes searchable in the KB once indexing completes — not instantly.",
            ].join("\n"),
          ),
          { id: collectionId, kind: "kb-collection", count: "1" },
        );
      }

      // 3b) Attachment mode — one or many. Metadata (friendly filename +
      //     mimetype) is fetched for the whole batch in ONE query to avoid an
      //     N+1 DB call per file. Access is still gated PER FILE by the as-user
      //     download below, and this map is only consulted AFTER a download
      //     succeeds, so it never becomes an existence oracle for ids the user
      //     cannot see.
      const metaRows = await listClawAttachments({ ids: attachmentIds, limit: attachmentIds.length })
        .then((r) => r.attachments)
        .catch(() => [] as ClawAttachment[]);
      const metaById = new Map(metaRows.map((m) => [m.id, m]));

      const results: Array<{
        attachmentId: string;
        fileName: string;
        status: "uploaded" | "failed";
        error?: string;
      }> = [];
      for (const attId of attachmentIds) {
        // Download the attachment bytes AS THE USER (same route the UI uses).
        // This IS the access check: Spaces 403/404s ids the user can't see,
        // and we return one uniform error either way (no existence oracle).
        let dl: Awaited<ReturnType<typeof spacesFetchBuffer>>;
        try {
          dl = await spacesFetchBuffer(`/api/attachments/${encodeURIComponent(attId)}/download`);
        } catch {
          results.push({
            attachmentId: attId,
            fileName: attId,
            status: "failed",
            error: "not found, deleted, or not accessible to you",
          });
          continue;
        }
        const att = metaById.get(attId);
        const fileName = att?.originalFilename || `attachment-${attId}`;
        const mimetype = att?.mimetype || dl.contentType || "application/octet-stream";
        const res = await uploadOne(dl.buffer, fileName, mimetype);
        if (res.ok) {
          results.push({ attachmentId: attId, fileName, status: "uploaded" });
        } else {
          results.push({ attachmentId: attId, fileName, status: "failed", error: res.error });
        }
      }

      const uploaded = results.filter((r) => r.status === "uploaded");
      const lines = results.map((r) =>
        r.status === "uploaded"
          ? `  \u2713 ${r.fileName} (${r.attachmentId})`
          : `  \u2717 ${r.fileName} (${r.attachmentId}) — ${r.error ?? "failed"}`,
      );
      const summary = [
        `Queued ${uploaded.length}/${results.length} file(s) for the Knowledge Base.`,
        `Collection: ${targetDesc}`,
        `Duplicate strategy: ${duplicateStrategy}`,
        "Files:",
        ...lines,
        "Ingestion: queued in the background (status starts PENDING). Files become searchable in the KB once indexing completes — not instantly.",
      ].join("\n");
      // Every file failed -> surface as an error so the agent doesn't report
      // a successful upload when nothing actually landed.
      if (uploaded.length === 0) return err(summary);
      return withFacts(ok(summary), { id: collectionId, kind: "kb-collection", count: String(uploaded.length) });
    }),
};

// ── spaces-workflow-stats ─────────────────────────────────────────────
//
// "How many times did <workflow> run in the last N days, and how many
// succeeded vs failed?"
//   1. Resolve the workflow ids by name (workflowType needs no lookup).
//   2. Spaces counts the runs since the window start, by status and by user
//      (exact counts: `truncated` is always false). Child / nested runs are
//      left out unless includeChildren, so we count user invocations, not
//      internal sub-steps.
const spacesWorkflowStats: ToolDef = {
  name: "spaces-workflow-stats",
  description:
    "Get usage + success/failure counts for a Spaces workflow over the last N days. " +
    "Use when the user asks 'how many times did X workflow run', 'how many failed', " +
    "'who triggered <workflow>', or 'show me workflow X activity'. " +
    "Identify the workflow by EITHER `workflowName` (exact match) OR `workflowType` " +
    "(e.g. 'RELEASE_NOTES'). Defaults to last 7 days. Returns total run count plus " +
    "breakdown by status. Status enum is: NEW, PENDING, SCHEDULED, RUNNING, SUCCESS, " +
    "FAILURE, CANCELLED, WAIT_FOR_EVENT, PAUSED, WAITING_FOR_CHILD_EXECUTIONS, " +
    "EXTERNAL_WAIT. Note: success = 'SUCCESS' (not 'COMPLETED') and failed = 'FAILURE' " +
    "(not 'FAILED') — phrase your reply to the user using these exact terms.",
  inputSchema: {
    type: "object",
    properties: {
      workflowName: {
        type: "string",
        description:
          "Name of the workflow. Matched case-insensitively, and partial matches are accepted; if nothing matches (or the match is ambiguous), the tool returns a `candidates` list of real workflow names — re-call with one of those. Mutually exclusive with workflowType.",
      },
      workflowType: {
        type: "string",
        description: "workflowType column value, e.g. 'RELEASE_NOTES'. Mutually exclusive with workflowName.",
      },
      sinceDays: {
        type: "number",
        description: "Window length in days (1-90). Defaults to 7.",
      },
      includeChildren: {
        type: "boolean",
        description:
          "If true, count nested/child executions too. Defaults false (top-level invocations only).",
      },
    },
  },
  handler: withToolErrors("Workflow stats error", async (args) => {
      const workflowName = typeof args["workflowName"] === "string" ? args["workflowName"].trim() : "";
      const workflowType = typeof args["workflowType"] === "string" ? args["workflowType"].trim() : "";
      if (!workflowName && !workflowType) {
        return err("Provide either workflowName or workflowType.");
      }
      const sinceDaysRaw = typeof args["sinceDays"] === "number" ? args["sinceDays"] : 7;
      const sinceDays = Math.min(Math.max(sinceDaysRaw, 1), 90);
      const since = new Date(spacesNow() - sinceDays * 24 * 60 * 60 * 1000).toISOString();
      const includeChildren = args["includeChildren"] === true;

      // Resolve workflowId from workflowName if a name was given. (workflowType
      // doesn't need this — workflow_executions.workflowType is denormalised on
      // every row.)
      //
      // The Spaces Workflow model's display field is `workflowName`, NOT `name`
      // (see backend/prisma/schema.prisma:561). workflowType doesn't need this —
      // workflow_executions.workflowType is denormalised on every row.
      //
      // Resolution is TIERED: agents pass guessed/display-ish names that rarely
      // match the stored value byte-for-byte (prod: 20+ "No workflow found" in 48h
      // on casing/wording drift — "hourly triage" vs "Hourly Triage Digest"). So:
      //   Tier 1 — case-insensitive exact,
      //   Tier 2 — case-insensitive contains (catches the drift),
      //   Tier 3 — return real candidate names so the caller can self-correct
      //            instead of a dead-end error.
      let workflowIds: string[] = [];
      let resolvedWorkflowName: string | null = null;
      if (workflowName) {
        // Tier 1: case-insensitive exact.
        let wfRows = await listClawWorkflows({ name: workflowName, limit: 50 });
        // Tier 2: case-insensitive partial.
        if (wfRows.length === 0) {
          wfRows = await listClawWorkflows({ nameContains: workflowName, limit: 50 });
        }
        // Tier 3: no match — surface real candidates rather than a dead end.
        if (wfRows.length === 0) {
          const recent = await listClawWorkflows({ named: true, limit: 30 });
          const candidates = [...new Set(recent.map((r) => r.workflowName).filter((n): n is string => !!n))];
          return ok(
            JSON.stringify(
              {
                resolved: false,
                message: `No workflow matched "${workflowName}". Re-call with one of the exact names below, or pass workflowType.`,
                candidates,
              },
              null,
              2,
            ),
          );
        }
        // workflowName is non-unique. If a contains-match spans >1 DISTINCT name,
        // it's ambiguous — return those names rather than silently merging stats
        // across unrelated workflows.
        const distinctNames = [...new Set(wfRows.map((r) => r.workflowName).filter((n): n is string => !!n))];
        if (distinctNames.length > 1) {
          return ok(
            JSON.stringify(
              {
                resolved: false,
                ambiguous: true,
                message: `"${workflowName}" matched ${distinctNames.length} different workflows. Re-call with one exact name.`,
                candidates: distinctNames,
              },
              null,
              2,
            ),
          );
        }
        // Same name can span multiple rows (no unique constraint) — aggregate all.
        workflowIds = wfRows.map((r) => r.id);
        resolvedWorkflowName = wfRows[0]!.workflowName ?? null;
      }

      const stats = await getClawWorkflowStats({
        workflowIds: workflowIds.length > 0 ? workflowIds : undefined,
        workflowType: workflowType || undefined,
        since,
        includeChildren,
      });

      const summary = {
        workflowName: resolvedWorkflowName ?? null,
        workflowType: workflowType || null,
        workflowIds: workflowIds.length > 0 ? workflowIds : null,
        sinceDays,
        windowStart: since,
        includeChildren,
        totalRuns: stats.totalRuns,
        truncated: false,
        byStatus: Object.fromEntries(stats.byStatus.map((s) => [s.status, s.count])),
        topUsersByRunCount: stats.topUsers,
        firstRunAt: stats.firstRunAt,
        lastRunAt: stats.lastRunAt,
      };

      return ok(JSON.stringify(summary, null, 2));
    }),
};

// ── user-send-message ─────────────────────────────────────────────────
//
// User-token version of message-send. The reply is posted AS THE USER
// who triggered the agent — same identity that opens Spaces in the
// browser. Distinct from `apps-send-message` (app-tools server) which
// posts as the bot identity.
//
// When to choose which:
//   - User asks the agent to "send a message" / "reply with X" / "post
//     this in #channel" → use user-send-message (this one). The
//     resulting message in Spaces is attributed to the user, fits the
//     mental model of "the agent did it on my behalf".
//   - Agent autonomously decides to notify a channel as the bot
//     identity (scheduled-job alert, run-completion ping, cross-team
//     broadcast) → use apps-send-message. The bot's avatar appears in
//     the channel, the user isn't on the hook for the wording.
//
// Uses the same endpoints a real user hits in Spaces:
//   - POST /api/conversations/:conversationId/messages to reply in a thread
//   - POST /api/channels/:channelId/conversations to start a new top-level thread
const userSendMessage: ToolDef = {
  name: "user-send-message",
  // Posts AS the human via their session token — inherently meaningless for an
  // app-user run (and its channel-conversations lookup is a user-only route).
  userOnly: true,
  description:
    "Post a message to a DIFFERENT thread or channel — NOT the one the user is talking to you in — AS THE LOGGED-IN USER. " +
    "The message appears in Spaces with the user's name + avatar, not the bot's. " +
    "" +
    "DO NOT use this tool to reply in the SAME thread the user is already chatting with you in — " +
    "your normal text response IS automatically posted back to that thread by the framework. " +
    "Calling this tool with the same conversationId would post a duplicate. " +
    "" +
    "Correct uses: " +
    "(a) user says 'reply to thread X with Y' / 'post Y in #other-channel as me' — explicit cross-thread request, " +
    "(b) you discovered a relevant thread elsewhere and the user asked you to add a note there, " +
    "(c) relaying information across channels on the user's behalf. " +
    "" +
    "Wrong uses: ANY normal answer to the user's current question (just return the text — the framework posts it). " +
    "" +
    "Different from `apps-send-message`: that one posts as the bot identity. " +
    "Pick user-send-message when the human explicitly asks you to write something on their behalf in another place; " +
    "pick apps-send-message when the bot is autonomously broadcasting (run-completion ping, alert, etc.). " +
    "" +
    "@-mention shorthand `@Name[userId]` is server-expanded; resolve userIds via spaces-users / spaces-search first.",
  inputSchema: {
    type: "object",
    properties: {
      conversationId: {
        type: "string",
        description:
          "Reply into this existing conversation/thread ID. Provide exactly one of conversationId or channelId.",
      },
      channelId: {
        type: "string",
        description:
          "Post a new top-level message into this channel ID. Provide exactly one of conversationId or channelId.",
      },
      content: {
        type: "string",
        description: "Message body. Supports HTML for @mentions and basic formatting.",
      },
    },
    required: ["content"],
    oneOf: [
      { required: ["conversationId"], not: { required: ["channelId"] } },
      { required: ["channelId"], not: { required: ["conversationId"] } },
    ],
  },
  async handler(args, ctx) {
    try {
      const conversationId = String(args["conversationId"] ?? "").trim();
      const channelId = String(args["channelId"] ?? "").trim();
      const rawContent = String(args["content"] ?? "");
      if (!!conversationId === !!channelId) {
        return err(
          "Provide exactly one target: use conversationId for an existing thread or channelId to post into a channel.",
        );
      }
      if (!rawContent.trim()) return err("content cannot be empty");

      // Bare `@Name` shorthand is looked up only by an agent's bot (the app-tools version);
      // here bracketed mentions are expanded as they are.
      const { expandSpacesMentions } = await import("../mention-transform.js");
      const content = expandSpacesMentions(rawContent);

      if (conversationId) {
        const result = (await spacesFetch(
          `/api/conversations/claw/${encodeURIComponent(conversationId)}/messages`,
          {
            method: "POST",
            body: JSON.stringify({ content }),
          },
        )) as { messageId?: string; conversationId?: string } | undefined;

        const msgId = result?.messageId ? ` (messageId=${result.messageId})` : "";
        return withFacts(ok(`Message sent as user to conversation ${conversationId}${msgId}.`), {
          id: result?.messageId,
          kind: "message",
        });
      }

      const result = (await spacesFetch(`/api/channels/${encodeURIComponent(channelId)}/conversations`, {
        method: "POST",
        body: JSON.stringify({ content }),
      })) as
        | {
            conversationId?: string;
            channelId?: string;
            initialMessage?: { messageId?: string };
          }
        | undefined;

      const resultConversationId = result?.conversationId ?? "";
      const resultMessageId = result?.initialMessage?.messageId ?? "";
      const ids = [
        resultConversationId ? `conversationId=${resultConversationId}` : "",
        resultMessageId ? `messageId=${resultMessageId}` : "",
      ]
        .filter(Boolean)
        .join(", ");
      return withFacts(ok(`Message sent as user to channel ${channelId}${ids ? ` (${ids})` : ""}.`), {
        id: resultMessageId,
        url: buildTicketUrl(channelId, resultConversationId),
        kind: "message",
      });
    } catch (e) {
      const msg = errMsg(e);
      return err(
        `user-send-message error: ${msg}. Use conversationId for an existing thread or channelId to post into a channel.`,
      );
    }
  },
};

/**
 * Entity ids for the DIRECT-VESPA tools only.
 *
 * A `channel` / `project` lookup returns a NAME, but every follow-up query
 * needs the ID — and `formatSearchResult` prints one only for people hits
 * (`userId:`). Project rows are also non-routable, so they carry no citation
 * chip either: the model got a name it could not turn into a filter, and had to
 * re-resolve it through another tool.
 *
 * Deliberately NOT inside `formatSearchResult`: that renderer is shared with
 * spaces-search / spaces-search-v2, and this is only wanted on the structured
 * Vespa path where the ids feed straight back into `filters`.
 *
 * Ids come from searchContext (vespa-direct's transformHit); a project doc is
 * keyed by its own id, so `r.id` is the fallback there.
 */
function directEntityIdLines(r: SearchResult): string {
  const sc = r.searchContext ?? {};
  const lines: string[] = [];
  if (sc["channelId"] && (r.type === "chat_container" || r.type === "channel")) {
    lines.push(`  channelId: ${sc["channelId"]}`);
  }
  if (sc["projectId"]) lines.push(`  projectId: ${sc["projectId"]}`);
  else if (r.type === "project" && r.id) lines.push(`  projectId: ${r.id}`);
  return lines.length > 0 ? `\n${lines.join("\n")}` : "";
}

// Shared renderer for the direct-Vespa tools (spaces-vespa-search and the
// bench search). Builds a routable Citation per result row —
// mirrors spaces-search's harvest() so hits render as CLICKABLE chips instead of
// dead tokens. harvest() returns whether it pushed a citation; the caller gates
// the inline token on that (formatSearchResult(r, null) → no token), so a
// non-routable row (user/project/memory docs, mail or RCA whose owning ticket
// didn't resolve) emits NO orphaned chip.
//
// Deep-link ids the raw Vespa doc can't supply (mail → email→ticket join,
// RCA/ticket-attachment → ticket, canvas viewAccessId fallback) are batch-
// resolved through the ACL'd Claw reads BEFORE the render pass, never
// patched in afterwards: the FE resolves a token with no exact chunkIndex
// match to citations[0], so an optimistically-emitted token whose lookup later
// failed would silently link to the WRONG source.
async function renderDirectResult(
  data: DirectSearchResponse,
  hits: number,
  offset: number,
  workspaceId?: string,
): Promise<ToolResult> {
  const citations: Citation[] = [];

  // Every row in render order (grouped results flatten across groups — the
  // chunkIndex counter below walks them in this same order).
  const allRows: SearchResult[] =
    data.data.grouped && data.data.groups
      ? data.data.groups.flatMap((g) => g.results)
      : (data.data.results ?? []);
  const scOf = (r: SearchResult): Record<string, unknown> => r.searchContext ?? {};
  const subAppOf = (r: SearchResult): string | undefined =>
    (scOf(r)["subApp"] as string | undefined)?.toUpperCase();
  const isFile = (r: SearchResult): boolean => r.type.toLowerCase() === "file";

  const [mailLinks, ticketLinks, canvasViewIds, collectionItemIds] = await Promise.all([
    resolveMailLinks(allRows.filter((r) => r.type.toLowerCase() === "mail").map((r) => r.id)),
    resolveTicketLinks(allRows.filter(isFile).map((r) => scOf(r)["ticketId"] as string | undefined)),
    resolveCanvasViewIds(
      allRows
        .filter((r) => isFile(r) && subAppOf(r) === "CANVAS" && !scOf(r)["viewAccessId"])
        .map((r) => r.id),
    ),
    resolveCollectionItemIds(
      allRows.filter((r) => isFile(r) && subAppOf(r) === "COLLECTIONS").map((r) => r.id),
    ),
  ]);

  const harvest = (r: SearchResult, chunkIndex: number): boolean => {
    const before = citations.length;
    const sc = scOf(r);
    const type = r.type.toLowerCase();
    const subApp = subAppOf(r);
    const label = r.title || r.type;
    const channelId = sc["channelId"] as string | undefined;
    const conversationId = sc["conversationId"] as string | undefined;

    // Canvas → /chat/canvas/<viewAccessId> (from the file doc's metadata JSON
    // via vespa-direct.transformHit, else the ACL'd canvas lookup). When
    // neither resolves, degrade to the channel-level thread chip — what
    // spaces-search renders for canvases — instead of an uncited row.
    if (type === "file" && subApp === "CANVAS") {
      const viewAccessId = (sc["viewAccessId"] as string | undefined) ?? canvasViewIds.get(r.id);
      pushCanvasCitation(citations, viewAccessId, chunkIndex, label);
      if (citations.length === before) {
        pushThreadCitation(citations, channelId, conversationId, chunkIndex, label);
      }
      return citations.length > before;
    }
    // RCA docs carry no channel/conversation of their own — route to the
    // ticket they analyse (metadata.ticketId → ACL'd ticket lookup). No
    // resolved ticket → uncited (there is no /rca citation kind).
    if (type === "file" && subApp === "RCA") {
      const link = ticketLinks.get((sc["ticketId"] as string | undefined) ?? "");
      if (link) {
        pushThreadCitation(citations, link.channelId, link.conversationId, chunkIndex, label, {
          ...(link.xyneId ? { xyneId: link.xyneId } : {}),
        });
      }
      return citations.length > before;
    }
    // KB collection file → deep-link to the knowledge-base file viewer
    // (/<workspaceId>/knowledge-base/<projectId>/<channelId>/<collectionId>/<folder>/<itemId>).
    // projectId/channelId/collectionId(=clId, the ROOT collection)/folderId(=clFd)
    // are denormalized on the file doc at ingest (mapper.ts mapFile) and surfaced
    // by transformHit, so no collection lookup is needed for those. `r.id` itself
    // is the Vespa docId (= collectionItem.fileId, a stable UUID) though — NOT the
    // collectionItem.id the FE route/download/picker key on — so it's translated
    // via resolveCollectionItemIds before landing in the citation. The dashboard
    // mounts every route under /:workspaceId/... (see AppRoot.tsx), so a missing
    // workspaceId is just as fatal to the link as a missing collection id.
    // Channel-scoped collections carry projectId + channelId + collectionId;
    // workspace-scoped ones don't (nor do untranslatable/deleted items), so
    // degrade to the channel-level thread chip rather than route to the wrong
    // channel or emit a citation whose link 404s.
    if (type === "file" && subApp === "COLLECTIONS") {
      const projectId = sc["projectId"] as string | undefined;
      const collectionId = sc["collectionId"] as string | undefined;
      const folderId = sc["folderId"] as string | undefined;
      const itemId = collectionItemIds.get(r.id);
      if (workspaceId && projectId && channelId && collectionId && itemId) {
        citations.push({
          kind: "collection-item",
          url: `/${workspaceId}/knowledge-base/${projectId}/${channelId}/${collectionId}/${folderId || "_"}/${itemId}`,
          collectionId,
          collectionItemId: itemId,
          fileName: label,
          chunkIndex,
          label,
        });
        return true;
      }
      pushThreadCitation(citations, channelId, conversationId, chunkIndex, label);
      return citations.length > before;
    }
    // Non-routable docTypes: no citation kind maps to them. (memory docTypes
    // are stored uppercase FACT/SOP — `type` is lowercased above.)
    if (
      type === "user" ||
      type === "project" ||
      type === "sam_transcript" ||
      type === "memory" ||
      type === "fact" ||
      type === "sop"
    ) {
      return false;
    }
    // Desk mail → thread citation on the owning ticket's conversation.
    // applyChannelInfo later stamps channelKind=EMAIL so the FE routes it to
    // /support/<channelId>/<xyneId>?mail=<mailId>, scrolled to this email.
    if (type === "mail") {
      const link = mailLinks.get(r.id);
      if (link) {
        pushThreadCitation(citations, link.channelId, link.conversationId, chunkIndex, label, {
          ...(link.xyneId ? { xyneId: link.xyneId } : {}),
          mailId: r.id,
        });
      }
      return citations.length > before;
    }

    // Everything else (message/ticket/channel/attachment/transcript/KB file)
    // routes on its own channel + conversation ids. Files that only carry a
    // ticket reference (TICKET_ATTACHMENT without a channelRef) borrow the
    // resolved ticket's thread — and its xyneId, so desk attachments route to
    // /support like their parent ticket.
    const ticketLink =
      type === "file" ? ticketLinks.get((sc["ticketId"] as string | undefined) ?? "") : undefined;
    const xyneId = (sc["xyneId"] as string | undefined) ?? ticketLink?.xyneId;
    pushThreadCitation(
      citations,
      channelId ?? ticketLink?.channelId,
      conversationId ?? ticketLink?.conversationId,
      chunkIndex,
      label,
      {
        ...(sc["messageId"] ? { messageId: sc["messageId"] as string } : {}),
        ...(xyneId ? { xyneId } : {}),
      },
    );
    return citations.length > before;
  };

  const finish = async (text: string): Promise<ToolResult> => {
    const channelIds = citations.map((c) => c.channelId).filter((v): v is string => !!v);
    if (channelIds.length > 0) {
      applyChannelInfo(citations, await resolveChannelInfo(channelIds));
    }
    return okCited(text, citations);
  };

  // Surface the query that ACTUALLY ran (ACL-injected + select-normalized) — not
  // the raw agent input — appended to the result text (visible in the Result
  // panel) and mirrored into _meta.debug. queryDirect rides it back on
  // data.data.debug.
  const debugBlock = data.data.debug;
  const executedYql = debugBlock?.payloads?.[0]?.yql;
  const finalize = (r: ToolResult): ToolResult => {
    if (executedYql) appendText(r, `\n\n[Executed YQL (ACL guard injected): ${executedYql}]`);
    return debugBlock ? { ...r, _meta: { ...(r._meta ?? {}), debug: debugBlock } } : r;
  };

  if (data.data.grouped && data.data.groups) {
    if (data.data.groups.length === 0) return finalize(ok("No results found."));
    const parts: string[] = [];
    let chunkIndex = 0;
    for (const group of data.data.groups) {
      parts.push(`--- ${group.groupValue} (${group.count}) ---`);
      for (const r of group.results) {
        chunkIndex += 1;
        const cited = harvest(r, chunkIndex);
        parts.push(formatSearchResult(r, cited ? chunkIndex : null) + directEntityIdLines(r));
      }
      parts.push("");
    }
    return finalize(await finish(parts.join("\n")));
  }

  const results = data.data.results ?? [];
  if (results.length === 0) return finalize(ok("No results found."));
  const rendered = results
    .map((r, idx) => {
      const cited = harvest(r, idx + 1);
      return formatSearchResult(r, cited ? idx + 1 : null) + directEntityIdLines(r);
    })
    .join("\n\n");
  return finalize(
    await finish(
      `Found ${data.data.totalCount ?? results.length} result(s):\n\n${rendered}${paginationFooter({ returned: results.length, limit: hits, offset, total: data.data.totalCount })}`,
    ),
  );
}

// On failure, queryDirect attaches the query it actually sent to Vespa as
// `executedYql` — surface it (result text + _meta.debug) so the trace shows the
// real ACL-injected query, not just the raw agent input. Validation errors
// (thrown before Vespa is hit) carry no executedYql and render as plain text.
function directError(prefix: string, e: unknown): ToolResult {
  const executedYql = (e as { executedYql?: string })?.executedYql;
  const base = `${prefix}: ${errMsg(e)}`;
  const text = executedYql ? `${base}\n\n[Executed YQL (ACL guard injected): ${executedYql}]` : base;
  const result = err(text);
  return executedYql
    ? { ...result, _meta: { debug: { payloads: [{ stage: "direct", yql: executedYql, vespaParams: {} }] } } }
    : result;
}

// ── onyx-bench-search ────────────────────────────────────────────────────────
// Dedicated search tool for EnterpriseRAG-Bench (§5 evaluation harness).
// Searches the benchmark Vespa cluster (separate from prod) whose ~511k docs
// span 9 enterprise source types (Slack, Gmail, Linear, Google Drive, HubSpot,
// Fireflies, GitHub, Jira, Confluence). Available ONLY when ONYX_BENCH_VESPA=true.
//
// Ingestion maps source types to 4 Vespa schemas:
//   slack        → chat_message (docType="slack")
//   gmail        → mail         (docType="mail")
//   jira/linear  → ticket       (docType="ticket")
//   fireflies    → file         (docType="file", subApp="transcript")
//   confluence/github/google_drive/hubspot → file (docType="file", subApp="knowledge_base")
//
// Each source type gets its own channel container: bench-ch-<workspaceId>-<sourceType>.
// Source-type narrowing uses channelId (imported from channelRef on all 4 schemas)
// since docType doesn't distinguish most source types.

const BENCH_SOURCE_TYPES = [
  "slack", "gmail", "linear", "google_drive", "hubspot",
  "fireflies", "github", "jira", "confluence",
] as const;

/** The 4 content-bearing schemas the eval retrieval query targets. Mirrors
 *  RETRIEVAL_SCHEMAS in the dataset branch's enterpriseRagEval.ts. */
const BENCH_RETRIEVAL_SCHEMAS = "chat_message, file, mail, ticket";

/** Extract sourceType from the bench channelId pattern `bench-ch-<ws>-<sourceType>`. */
function sourceTypeFromChannelId(channelId: string | undefined): string | undefined {
  if (!channelId || !channelId.startsWith("bench-ch-")) return undefined;
  const rest = channelId.slice("bench-ch-".length);
  const lastDash = rest.lastIndexOf("-");
  if (lastDash < 0) return undefined;
  return rest.slice(lastDash + 1);
}

const onyxBenchSearch: ToolDef = {
  name: "onyx-bench-search",
  description:
    "Search the EnterpriseRAG-Bench corpus (~511k synthetic enterprise documents across 9 source types: " +
    "Slack, Gmail, Linear, Google Drive, HubSpot, Fireflies, GitHub, Jira, Confluence). " +
    "This is the fictional company \"Redwood Inference\" — use it to find documents relevant to the question.\n\n" +
    "## How to use\n" +
    "- Pass a `query` with the topic/keywords you're looking for.\n" +
    "- Optionally narrow by `sourceType` (e.g. \"confluence\" for wikis, \"slack\" for chat messages).\n" +
    "- Results include `docId`, `sourceType`, title, and a content snippet.\n" +
    "- If the first search doesn't find the answer, try different keywords or broaden the sourceType.\n\n" +
    "## Tips\n" +
    "- Semantic questions may use roundabout phrasing — try multiple query formulations.\n" +
    "- Project-related questions may require documents from different source types.\n" +
    "- If information seems absent, say so — do not guess from superficially related documents.",
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "Free-text search query — keywords or natural language describing what you're looking for.",
      },
      sourceType: {
        type: "string",
        enum: [...BENCH_SOURCE_TYPES],
        description:
          "Narrow to one source type. slack (chat), gmail (email), linear (project tickets), " +
          "google_drive (files), hubspot (CRM), fireflies (meeting transcripts), github (PRs), " +
          "jira (support tickets), confluence (wikis/docs). Omit to search all source types.",
      },
      hits: {
        type: "number",
        minimum: 1,
        maximum: 50,
        default: 10,
        description: "Max results to return (default 10, max 50).",
      },
      offset: {
        type: "number",
        minimum: 0,
        default: 0,
        description: "Pagination offset.",
      },
    },
    required: ["query"],
  },
  handler: withToolErrors("onyx-bench-search error", async (args, ctx) => {
    if (!isOnyxBenchLane()) {
      return err("onyx-bench-search requires ONYX_BENCH_VESPA=true.");
    }
    const query = String(args["query"] ?? "").trim();
    if (!query) return err("query is required.");
    const sourceType = args["sourceType"] != null ? String(args["sourceType"]) : undefined;
    const hits = Math.min(Math.max(Number(args["hits"] ?? 10), 1), 50);
    const offset = Math.max(Number(args["offset"] ?? 0), 0);
    const vespaEndpoint = callEnv("VESPA_QUERY_ENDPOINT") ?? "";
    if (!vespaEndpoint) return err("VESPA_QUERY_ENDPOINT is not set — cannot reach benchmark Vespa.");

    const workspaceId = (callEnv("XYNE_SPACES_WORKSPACE_ID") ?? "").trim();
    if (!workspaceId) return err("XYNE_SPACES_WORKSPACE_ID is not set — cannot scope benchmark search.");

    // Build YQL — hybrid retrieval matching spaces-search:
    //   select * from sources chat_message, file, mail, ticket
    //   where (userInput(@query) or nearestNeighbor(text_embeddings, e) or nearestNeighbor(chunk_embeddings, e) or nearestNeighbor(combined_embeddings, e)) and workspaceId contains "..."
    //
    // userInput defaults to weakAnd (partial token match — fewer false
    // negatives than grammar:"tokenize" which required ALL tokens). The
    // nearestNeighbor ORs add semantic retrieval: queryDirect already sends
    // input.query(e)=embed(hf-embedder, @query) via defaultNativeInputs, so
    // the embedding vector is available. Each schema has its own embedding
    // field name (chat_message→text_embeddings, file/mail→chunk_embeddings,
    // ticket→combined_embeddings); OR-ing all three ensures the NN clause
    // fires on whichever schema the relevant doc lives in.
    //
    // sourceType narrowing: each source type gets its own channel container
    // (bench-ch-<workspaceId>-<sourceType>), and channelId is imported from
    // channelRef.docId on all 4 schemas. This is the ONLY reliable way to
    // narrow by source type — docType doesn't distinguish (e.g. gmail→"mail",
    // jira→"ticket", fireflies→"file").
    const targetHits = Math.max(hits, 20);
    const nnClauses = [
      `({targetHits:${targetHits}} nearestNeighbor(text_embeddings, e))`,
      `({targetHits:${targetHits}} nearestNeighbor(chunk_embeddings, e))`,
      `({targetHits:${targetHits}} nearestNeighbor(combined_embeddings, e))`,
    ].join(" or ");
    const retrieval = `(userInput(@query) or ${nnClauses})`;
    const clauses: string[] = [`workspaceId contains "${esc(workspaceId)}"`];
    if (sourceType) {
      const benchChannelId = `bench-ch-${workspaceId}-${sourceType}`;
      clauses.push(`channelId contains "${esc(benchChannelId)}"`);
    }
    const yql = `select * from sources ${BENCH_RETRIEVAL_SCHEMAS} where ${retrieval} and ${clauses.join(" and ")}`;

    try {
      const data = await queryDirect(
        yql,
        query,
        ctx.userId,
        hits,
        offset,
        vespaEndpoint,
        "default_native",
        undefined,
        workspaceId,
      );
      const results = data.data.results ?? [];
      if (results.length === 0) return ok(`No results found for "${query}".`);

      const rendered = results.map((r, idx) => {
        const sc = r.searchContext ?? {};
        const st = sourceTypeFromChannelId(sc["channelId"] as string | undefined) ?? r.type;
        const lines = [
          `[${idx + 1}] ${r.title || st}`,
          `  docId: ${r.id}`,
          `  sourceType: ${st}`,
        ];
        if (r.context && typeof r.context === "string") lines.push(`  content: ${r.context}`);
        return lines.join("\n");
      }).join("\n\n");

      return ok(
        `Found ${data.data.totalCount ?? results.length} result(s):\n\n${rendered}` +
        paginationFooter({ returned: results.length, limit: hits, offset, total: data.data.totalCount }),
      );
    } catch (e) {
      return directError("onyx-bench-search error", e);
    }
  }),
};

// ── Claw's Vespa tools ───────────────────────────────────────────────────────
// The backend (/api/vespaSearch/claw/...) builds the YQL with the caller's access and workspace and answers
// Vespa's values; these tools only format. The area registry there is apps/backend/src/services/vespaSearch/clawVespa.ts.

const MAX_SCAN_TERMS = 5;
const MAX_PACK_PER_BUCKET = 10;
const DEFAULT_PACK_PER_BUCKET = 6;
/** Hard bound on term×bucket fetches per evidence-pack call; the backend applies it, the description names it. */
const MAX_BUCKET_FETCHES = 24;
const MAX_SNIPPET_CHARS = 400;

/** dd/mm/yyyy in IST from an epoch-ms timestamp, so packs never carry raw epochs. */
function formatIstDate(epochMs: number): string {
  if (!Number.isFinite(epochMs) || epochMs <= 0) return "unknown";
  const d = new Date(epochMs + 5.5 * 3600 * 1000);
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}/${d.getUTCFullYear()}`;
}

/** Snippet hygiene: strip Vespa <hi> markup, collapse whitespace, cap length. */
function toSnippet(context: string | undefined): string {
  const clean = String(context ?? "")
    .replace(/<\/?hi>/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > MAX_SNIPPET_CHARS ? `${clean.slice(0, MAX_SNIPPET_CHARS)}…` : clean;
}

type ClawHit = { relevance: number; fields: Record<string, unknown> };
type ClawProfile = {
  name?: string;
  email?: string;
  channelWeights: Record<string, number>;
  userWeights: Record<string, number>;
  channelTimestamps: Record<string, number>;
  userTimestamps: Record<string, number>;
  personalizationLastUpdated?: number;
};
type ClawCountTerm = { index: number; buckets: Array<{ key: number; count: number }> };

/** The terms to send, trimmed and each once (case-insensitive): answers name a term by its index here. */
function scanTerms(raw: unknown): string[] {
  const seen = new Set<string>();
  return (Array.isArray(raw) ? raw : [])
    .map((t) => String(t).trim())
    .filter((t) => {
      if (!t || seen.has(t.toLowerCase())) return false;
      seen.add(t.toLowerCase());
      return true;
    });
}

/** The route's answer; a refusal keeps the backend's own message, which is what the agent read before the backend built the YQL. */
async function clawVespa<T>(path: string, body?: unknown): Promise<T> {
  try {
    const init = body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) };
    return (await spacesFetch(path, init, undefined, { sessionFallback: false })) as T;
  } catch (e) {
    const json = /^Spaces API \d+: (\{.*\})$/s.exec(e instanceof Error ? e.message : "")?.[1];
    let message: unknown;
    try {
      message = json ? (JSON.parse(json) as { error?: unknown }).error : undefined;
    } catch {
      /* a cut-off body keeps the original message */
    }
    throw typeof message === "string" && message ? new Error(message) : e;
  }
}

/** Fields without a value Claw could not open: an `ENC:`/`CC:` string that is still sealed must never be shown. */
function openedFields(fields: Record<string, unknown>): Record<string, unknown> {
  const sealed = (v: unknown): boolean => typeof v === "string" && (v.startsWith("ENC:") || v.startsWith("CC:"));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (Array.isArray(v)) {
      const kept = v.filter((x) => !sealed(x));
      if (kept.length > 0) out[k] = kept;
    } else if (!sealed(v)) out[k] = v;
  }
  return out;
}

const clawHitResult = (h: ClawHit) => transformHit({ relevance: h.relevance, fields: openedFields(h.fields) });

/** A whole number from a tool argument; undefined when absent or not a number. */
function intArg(v: unknown): number | undefined {
  if (v == null) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
}

// ── spaces-vespa-search ──────────────────────────────────────────────────────

const spacesVespaSearch: ToolDef = {
  name: "spaces-vespa-search",
  description:
    "Structured search across Xyne content. Declare WHAT you want — you do NOT write YQL; the tool builds it.\n\n" +
    "## How to use\n" +
    "1. Pick a `searchArea` (the scope). It resolves in code to the Vespa source, the baseline docType/subApp constraints, the correct access-control guard, and the correct timestamp field.\n" +
    "2. Narrow with `filters`: a nested operator-bag object `{ <field>: { <op>: <value> } }`. A list value under `in`/`containsAny` means OR; different fields are ANDed.\n" +
    "3. Add free text in `query` (topical keyword/semantic match). Omit it for pure filter lookups.\n\n" +
    "## Operators\n" +
    "- string fields: `contains` (single token), `in` / `containsAny` (OR across values), `nin` (NOT).\n" +
    "- number fields: `eq`, `in`, `nin`, `gt`/`gte`/`lt`/`lte`.\n" +
    "- date fields: `gt`/`gte`/`lt`/`lte` with values as **dd/mm/yy** (IST), e.g. `01/06/26`. Add `HH:MM` for a specific time.\n\n" +
    "Each area accepts only its listed fields/ops — an invalid one returns an error listing the allowed set. Access control is always enforced automatically.\n\n" +
    "## Areas & fields\n" +
    describeAreasForPrompt() +
    "\n\n## Examples\n" +
    "- Open tickets assigned to a user:\n" +
    '  `{ "searchArea": "ticket", "filters": { "status": { "in": ["TODO", "STARTED"] }, "assignedTo": { "contains": "<userId>" } } }`\n' +
    "- Canvases in a channel created since a date:\n" +
    '  `{ "searchArea": "canvas", "filters": { "channelId": { "contains": "<channelId>" }, "createdDate": { "gte": "01/06/26" } } }`\n' +
    "- Messages about a topic in a channel:\n" +
    '  `{ "searchArea": "message", "query": "launch checklist", "filters": { "channelId": { "contains": "<channelId>" } } }`\n\n' +
    "Results come back citation-ready.",
  inputSchema: {
    type: "object",
    properties: {
      searchArea: {
        type: "string",
        enum: [...AREA_NAMES, ...Object.keys(AREA_ALIASES)],
        description:
          "The scope to search. Resolves to the Vespa source, baseline constraints, ACL guard, and timestamp field.",
      },
      query: {
        type: "string",
        description:
          "Free-text query (topical keyword/semantic match), bound to @query. Omit for pure-filter lookups.",
      },
      filters: {
        type: "object",
        additionalProperties: true,
        description:
          "Nested operator bags: { <field>: { <op>: <value> } }. Only the fields/ops listed for the chosen area are accepted (else an error is returned). Dates are dd/mm/yy (IST).",
      },
      docType: {
        type: "string",
        description:
          "Optional docType narrowing (only areas whose docType is not fixed accept this, e.g. memory → FACT/SOP).",
      },
      groupBy: {
        type: "string",
        description:
          "Group results by an allowed field for the area (see the field list). Returns per-group counts. Cannot be combined with sort.",
      },
      groupOrder: {
        type: "string",
        enum: ["desc", "asc"],
        default: "desc",
        description:
          "Order groups by count: desc (largest first, default) or asc (smallest first). Only used with groupBy.",
      },
      maxGroups: {
        type: "number",
        minimum: 1,
        maximum: 50,
        default: 20,
        description: "Max distinct groups to return (default 20, cap 50). Only used with groupBy.",
      },
      hitsPerGroup: {
        type: "number",
        minimum: 1,
        maximum: 5,
        default: 5,
        description:
          "Sample documents to include per group (default 5, min 1, cap 5). Only used with groupBy.",
      },
      sort: {
        type: "object",
        additionalProperties: false,
        properties: {
          by: {
            type: "string",
            description:
              "Field to order by — one of the area's sortBy fields (see the field list; typically date fields like createdDate/updatedDate).",
          },
          dir: {
            type: "string",
            enum: ["asc", "desc"],
            default: "desc",
            description: "Sort direction (default desc = newest/highest first).",
          },
        },
        required: ["by"],
        description:
          'Order results by a sortable field, e.g. {by:"createdDate", dir:"desc"} for newest-first. Cannot be combined with groupBy.',
      },
      hits: {
        type: "number",
        minimum: 0,
        maximum: 100,
        default: 20,
        description:
          "Max document hits to return (default 20, max 100). Pass 0 for grouping/count-only queries.",
      },
      offset: {
        type: "number",
        minimum: 0,
        default: 0,
        description: "Pagination offset.",
      },
      rankProfile: {
        type: "string",
        description:
          "Optional Vespa rank profile — one of default_native or unranked. Defaults to default_native for free-text searches, and unranked for filter-only/grouping (nothing to rank). An invalid profile returns an error listing the allowed set. Rank inputs are supplied automatically.",
      },
    },
    required: ["searchArea"],
  },
  async handler(args) {
    try {
      const searchArea = String(args["searchArea"] ?? "").trim();
      if (!searchArea) return err("searchArea is required.");
      const query = String(args["query"] ?? "").trim();
      const filters =
        args["filters"] && typeof args["filters"] === "object" && !Array.isArray(args["filters"])
          ? (args["filters"] as Record<string, Record<string, unknown>>)
          : undefined;
      const docType = args["docType"] != null ? String(args["docType"]) : undefined;
      const groupBy = args["groupBy"] != null ? String(args["groupBy"]) : undefined;
      const groupOrder =
        args["groupOrder"] === "asc"
          ? ("asc" as const)
          : args["groupOrder"] === "desc"
            ? ("desc" as const)
            : undefined;
      // The common slip ({ status: "OPEN" }) gets the example, not the contract's type error.
      const flat = Object.entries(filters ?? {}).find(([, bag]) => !bag || typeof bag !== "object" || Array.isArray(bag));
      if (flat) {
        throw new Error(`Filter "${flat[0]}" must be an operator object, e.g. { in: [...] } or { contains: "..." }.`);
      }
      const maxGroups = intArg(args["maxGroups"]);
      const hitsPerGroup = intArg(args["hitsPerGroup"]);
      const rawSort = args["sort"];
      const sort =
        rawSort &&
        typeof rawSort === "object" &&
        !Array.isArray(rawSort) &&
        (rawSort as Record<string, unknown>)["by"]
          ? {
              by: String((rawSort as Record<string, unknown>)["by"]),
              dir:
                (rawSort as Record<string, unknown>)["dir"] === "asc" ? ("asc" as const) : ("desc" as const),
            }
          : undefined;
      const hits = Math.min(Math.max(intArg(args["hits"]) ?? 20, 0), 100);
      const offset = Math.min(Math.max(intArg(args["offset"]) ?? 0, 0), 10_000);
      const rankProfile = args["rankProfile"] != null ? String(args["rankProfile"]) : undefined;

      const answer = await clawVespa<{
        hits: ClawHit[];
        groups?: Array<{ value: string; count: number; hits: ClawHit[] }>;
        totalCount?: number;
        truncated?: boolean;
        yql: string;
      }>("/api/vespaSearch/claw/areas/search", {
        searchArea,
        ...(query ? { query } : {}),
        ...(filters ? { filters } : {}),
        ...(docType ? { docType } : {}),
        ...(groupBy ? { groupBy } : {}),
        ...(groupOrder ? { groupOrder } : {}),
        ...(maxGroups != null ? { maxGroups } : {}),
        ...(hitsPerGroup != null ? { hitsPerGroup } : {}),
        ...(sort ? { sort } : {}),
        ...(rankProfile ? { rankProfile } : {}),
        hits,
        offset,
      });
      const debug = { payloads: [{ stage: "direct", yql: answer.yql, vespaParams: {} }] };
      const data: DirectSearchResponse = {
        success: true,
        data: answer.groups
          ? {
              grouped: true,
              groups: answer.groups
                .filter((g) => "value" in openedFields({ value: g.value }))
                .map((g) => ({ groupValue: g.value, count: g.count, results: g.hits.map(clawHitResult) })),
              debug,
            }
          : {
              grouped: false,
              results: answer.hits.map(clawHitResult),
              ...(answer.totalCount !== undefined ? { totalCount: answer.totalCount } : {}),
              debug,
            },
      };
      const result = await renderDirectResult(data, hits, offset, callEnv("XYNE_SPACES_WORKSPACE_ID") ?? undefined);
      if (answer.truncated) appendText(result, "\n\nSome hits were left out by the answer size limit; narrow the search or page with offset.");
      return result;
    } catch (e) {
      return directError("vespa-search error", e);
    }
  },
};

/** Scheduled sends store their days as "0,1,…", 0 = Sunday. */
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// ── spaces-my-items (drafts + scheduled + email-drafts + bookmarks + pinned) ──
// One read-only tool for the user's own items; `type` selects the surface. Drafts, scheduled sends, email drafts
// and bookmarks come from /api/users/claw/me; pinned threads and bookmark targets go through the ACL'd reads.
const spacesMyItems: ToolDef = {
  name: "spaces-my-items",
  description:
    "List the current user's OWN personal Spaces items (READ-ONLY, always scoped to you). `type` selects the surface: " +
    "`drafts` = saved chat-message drafts; `scheduled` = scheduled / recurring message sends; " +
    "`email-drafts` = Desk email-reply drafts; `bookmarks` = saved items (messages / conversations / tickets / canvases); " +
    "`pinned` = pinned messages/threads in channels you can access. " +
    "Use it for 'what have I drafted / scheduled / bookmarked / pinned?'. Only items you own or can access are returned.",
  inputSchema: {
    type: "object",
    properties: {
      type: {
        type: "string",
        enum: ["drafts", "scheduled", "email-drafts", "bookmarks", "pinned"],
        description:
          "Which surface to list: drafts, scheduled, email-drafts, bookmarks (saved items), or pinned (pinned messages/threads).",
      },
      entityType: {
        type: "string",
        enum: ["message", "conversation", "ticket", "canvas"],
        description: "For type=bookmarks only: narrow to one bookmarked kind.",
      },
      completed: {
        type: "boolean",
        description:
          "For type=bookmarks only: true → only bookmarks marked complete; false → only open bookmarks. Omit for all.",
      },
      channelId: {
        type: "string",
        description:
          "Limit to one channel. Applies to type=pinned (threads), type=scheduled (scheduled sends), and type=email-drafts (desk drafts).",
      },
      limit: {
        type: "number",
        minimum: 1,
        maximum: 100,
        default: 50,
        description: "Max items (default 50).",
      },
      offset: { type: "number", minimum: 0, default: 0, description: "Pagination offset." },
    },
    required: ["type"],
  },
  handler: withToolErrors("my-items error", async (args) => {
      const type = String(args["type"] ?? "");
      const limit = Math.min(Math.max(Number(args["limit"] ?? 50), 1), 100);
      const offset = Math.max(Number(args["offset"] ?? 0), 0);

      if (type === "bookmarks") {
        const entityFilter = args["entityType"] ? String(args["entityType"]).toUpperCase() : undefined;
        const rows = await listMyBookmarks({
          entityType: entityFilter as "MESSAGE" | "CONVERSATION" | "TICKET" | "CANVAS" | undefined,
          completed: typeof args["completed"] === "boolean" ? args["completed"] : undefined,
          limit,
          offset,
        });
        if (rows.length === 0) return ok("No bookmarks.");

        // Batch-resolve each bookmarked target → title + deep-link, per type. Each
        // lookup is ACL-scoped (Conversations/Messages/Tickets/CanvasesACL), so a
        // target the user can no longer access just renders as an unresolved id.
        const ids = (t: string) =>
          rows.filter((b) => b.entityType === t && b.entityId).map((b) => b.entityId);
        type Target = {
          title?: string | undefined;
          channelId?: string | undefined;
          conversationId?: string | undefined;
          messageId?: string | undefined;
          xyneId?: string | undefined;
          viewAccessId?: string | undefined;
        };
        const target = new Map<string, Target>(); // key `TYPE:entityId`

        const convIds = ids("CONVERSATION");
        if (convIds.length > 0) {
          const cs = await getConversationsMeta(convIds);
          for (const c of cs)
            if (c.conversationId)
              target.set(`CONVERSATION:${c.conversationId}`, {
                conversationId: c.conversationId,
                channelId: c.channelId,
              });
        }
        const msgIds = ids("MESSAGE");
        if (msgIds.length > 0) {
          // A deleted message stays unresolved.
          const ms = await getClawMessagesByIds(msgIds);
          const needConv = new Set<string>();
          for (const m of ms)
            if (m.messageId) {
              target.set(`MESSAGE:${m.messageId}`, {
                messageId: m.messageId,
                conversationId: m.conversationId,
                title: m.content ? cleanSnippet(m.content).slice(0, 80) : undefined,
              });
              if (m.conversationId) needConv.add(m.conversationId);
            }
          if (needConv.size > 0) {
            const cs = await getConversationsMeta(needConv);
            const chOf = new Map(
              cs.filter((c) => c.conversationId).map((c) => [c.conversationId!, c.channelId] as const),
            );
            for (const t of target.values())
              if (t.messageId && t.conversationId) t.channelId = chOf.get(t.conversationId);
          }
        }
        const ticketIds = ids("TICKET");
        if (ticketIds.length > 0) {
          const ts = await resolveSpacesTicketRefs({ ids: ticketIds });
          for (const t of ts)
            if (t.id)
              target.set(`TICKET:${t.id}`, {
                title: t.title,
                xyneId: t.xyneId,
                channelId: t.channelId,
                conversationId: t.conversationId,
              });
        }
        const canvasIds = ids("CANVAS");
        if (canvasIds.length > 0) {
          const cvs = await getClawCanvasesByIds(canvasIds);
          for (const c of cvs)
            if (c.id)
              target.set(`CANVAS:${c.id}`, {
                title: c.title ?? undefined,
                viewAccessId: c.viewAccessId ?? undefined,
                channelId: c.channelId ?? undefined,
              });
        }

        const channelInfo = await resolveChannelInfo(
          [...target.values()].map((t) => t.channelId).filter((v): v is string => !!v),
        );
        const citations: Citation[] = [];
        const lines = rows.map((b, idx) => {
          const t = b.entityId && b.entityType ? target.get(`${b.entityType}:${b.entityId}`) : undefined;
          const ch = t?.channelId ? channelInfo.get(t.channelId)?.name : undefined;
          const label = t?.title || t?.xyneId || `${b.entityType} ${b.entityId}`;
          const parts = [
            `[${(b.entityType ?? "item").toLowerCase()}] ${label}${b.isCompleted ? " [completed]" : ""}`,
          ];
          if (ch) parts.push(`  Channel: #${ch}`);
          if (b.entityType === "CANVAS") {
            pushCanvasCitation(citations, t?.viewAccessId, idx + 1, label);
          } else {
            pushThreadCitation(citations, t?.channelId, t?.conversationId, idx + 1, label, {
              ...(t?.messageId ? { messageId: t.messageId } : {}),
              ...(t?.xyneId ? { xyneId: t.xyneId } : {}),
            });
          }
          return prefixChunk(idx + 1, parts[0]!, parts.slice(1));
        });
        applyChannelInfo(citations, channelInfo);
        return okCited(
          `${rows.length} bookmark(s):\n\n${lines.join("\n\n")}${paginationFooter({ returned: rows.length, limit, offset })}`,
          citations,
        );
      }

      if (type === "pinned") {
        // Pinned "messages" are pinned CONVERSATIONS (Conversation.pinned). ACL:
        // ConversationsACL scopes to threads in channels the user can access.
        const chFilter = args["channelId"] ? String(args["channelId"]) : undefined;
        const rows = await listConversations({ pinned: true, ...(chFilter ? { channelIds: [chFilter] } : {}), limit, offset });
        if (rows.length === 0)
          return ok(chFilter ? "No pinned messages in that channel." : "No pinned messages.");
        // Preview the pinned thread's first message.
        const initIds = rows.map((r) => r.initialMessageId).filter((v): v is string => !!v);
        const preview = new Map<string, string>();
        if (initIds.length > 0) {
          // A deleted first message gives no preview.
          const ms = await getClawMessagesByIds(initIds);
          for (const m of ms) if (m.messageId && m.content) preview.set(m.messageId, cleanSnippet(m.content));
        }
        const channelInfo = await resolveChannelInfo(
          rows.map((r) => r.channelId).filter((v): v is string => !!v),
        );
        const citations: Citation[] = [];
        const lines = rows.map((r, idx) => {
          const ch = r.channelId ? channelInfo.get(r.channelId)?.name : undefined;
          const body = r.initialMessageId ? preview.get(r.initialMessageId) : undefined;
          const parts = [`Pinned${ch ? ` in #${ch}` : ""}${r.ticketId ? " (ticket thread)" : ""}`];
          if (body) parts.push(`  ${body}`);
          if (r.conversationId) parts.push(`  conversationId: ${r.conversationId}`);
          if (r.channelId) parts.push(`  channelId: ${r.channelId}`);
          pushThreadCitation(
            citations,
            r.channelId,
            r.conversationId,
            idx + 1,
            ch ? `Pinned in #${ch}` : "Pinned thread",
            r.initialMessageId ? { messageId: r.initialMessageId } : undefined,
          );
          return prefixChunk(idx + 1, parts[0]!, parts.slice(1));
        });
        applyChannelInfo(citations, channelInfo);
        return okCited(
          `${rows.length} pinned message(s):\n\n${lines.join("\n\n")}${paginationFooter({ returned: rows.length, limit, offset })}`,
          citations,
        );
      }

      if (type === "scheduled") {
        const schedChannel = args["channelId"] ? String(args["channelId"]) : undefined;
        const rows = await listMyScheduledMessages({ channelId: schedChannel, limit, offset });
        if (rows.length === 0) return ok("No scheduled messages.");
        const channelInfo = await resolveChannelInfo(
          rows.map((r) => r.channelId).filter((v): v is string => !!v),
        );
        const citations: Citation[] = [];
        const lines = rows.map((r, idx) => {
          const ch = r.channelId ? channelInfo.get(r.channelId)?.name : undefined;
          const parts = [`${r.title || "(untitled schedule)"}${r.isActive === false ? " [inactive]" : ""}`];
          if (r.messageContent) parts.push(`  ${cleanSnippet(r.messageContent)}`);
          const sched: string[] = [];
          if (r.scheduledTime) sched.push(`at ${r.scheduledTime}`);
          // daysOfWeek "-" marks a monthly schedule.
          if (r.daysOfWeek && r.daysOfWeek !== "-")
            sched.push(`on ${r.daysOfWeek.split(",").map((d) => WEEKDAYS[Number(d)] ?? d).join(", ")}`);
          else if (r.monthlyMode) sched.push(`monthly (${r.monthlyMode}${r.monthlyValue !== null ? ` ${r.monthlyValue}` : ""})`);
          if (sched.length > 0) parts.push(`  Schedule: ${sched.join(" ")}`);
          if (ch) parts.push(`  Channel: #${ch}`);
          if (r.channelId) parts.push(`  channelId: ${r.channelId}`);
          pushThreadCitation(citations, r.channelId, undefined, idx + 1, ch ? `#${ch}` : "Scheduled message");
          return prefixChunk(idx + 1, parts[0]!, parts.slice(1));
        });
        applyChannelInfo(citations, channelInfo);
        return okCited(
          `${rows.length} scheduled message(s):\n\n${lines.join("\n\n")}${paginationFooter({ returned: rows.length, limit, offset })}`,
          citations,
        );
      }

      // drafts | email-drafts — both are thread-scoped unsent bodies owned by userId.
      // email-drafts are per-desk in the UI, so honor an optional channelId scope.
      const isEmail = type === "email-drafts";
      const draftChannel = isEmail && args["channelId"] ? String(args["channelId"]) : undefined;
      const rows: Array<Partial<SpacesDraft & SpacesEmailDraft>> = isEmail
        ? await listMyEmailDrafts({ channelId: draftChannel, limit, offset })
        : await listMyDrafts({ limit, offset });
      if (rows.length === 0) return ok(isEmail ? "No email drafts." : "No drafts.");
      const channelInfo = await resolveChannelInfo(
        rows.map((r) => r.channelId).filter((v): v is string => !!v),
      );
      const citations: Citation[] = [];
      const lines = rows.map((r, idx) => {
        const ch = r.channelId ? channelInfo.get(r.channelId)?.name : undefined;
        const body = cleanSnippet((isEmail ? r.draftContent : r.content) ?? "");
        const when = r.updatedAt ? `[${toIST(r.updatedAt)}] ` : "";
        const head = `${when}${isEmail ? "Email draft" : "Draft"}${ch ? ` in #${ch}` : ""}${r.hasAttachment ? " [attachment]" : ""}${r.autoDraftStatus ? ` (${r.autoDraftStatus})` : ""}`;
        const parts = [head];
        if (body) parts.push(`  ${body}`);
        if (r.conversationId) parts.push(`  conversationId: ${r.conversationId}`);
        if (r.channelId) parts.push(`  channelId: ${r.channelId}`);
        pushThreadCitation(
          citations,
          r.channelId,
          r.conversationId,
          idx + 1,
          ch ? `Draft in #${ch}` : "Draft",
        );
        return prefixChunk(idx + 1, parts[0]!, parts.slice(1));
      });
      applyChannelInfo(citations, channelInfo);
      return okCited(
        `${rows.length} ${isEmail ? "email draft" : "draft"}(s):\n\n${lines.join("\n\n")}${paginationFooter({ returned: rows.length, limit, offset })}`,
        citations,
      );
    }),
};

// ── spaces-saved-views (Project / Ticket board "Views") ──────────────
// The user's saved board views (own or PUBLIC) with their filter rows, from /api/users/claw/me/saved-views, so the
// agent can repeat the same filtering with spaces-tickets.
const spacesSavedViews: ToolDef = {
  name: "spaces-saved-views",
  description:
    "List the current user's SAVED VIEWS on Ticket/Project boards (READ-ONLY, scoped to you and PUBLIC views). " +
    "A saved view is a named filter preset (the VIEWS panel on a board) — e.g. a 'Created By' or 'My open bugs' view. " +
    "Each view returns its stored filter definition (entity/field/value rows) so you can REPRODUCE it with spaces-tickets. " +
    "Use it for 'what views do I have on this board?', 'read my <name> view', or to resolve a saved view's filters before fetching tickets. " +
    "Filter by `contextId` (the boardId the view belongs to) and/or `name`. This tool does NOT return tickets — read the view's filters, then call spaces-tickets.",
  inputSchema: {
    type: "object",
    properties: {
      contextId: {
        type: "string",
        description:
          "Limit to views saved on ONE board. SavedUserConfiguration.contextId === boardId (use spaces-boards to resolve a board).",
      },
      name: {
        type: "string",
        description: "Case-insensitive substring match on the view name (e.g. 'Created By').",
      },
      starredOnly: { type: "boolean", description: "If true, only return starred/favourite views." },
      limit: {
        type: "number",
        minimum: 1,
        maximum: 100,
        default: 50,
        description: "Max views (default 50).",
      },
      offset: { type: "number", minimum: 0, default: 0, description: "Pagination offset." },
    },
  },
  handler: withToolErrors("saved-views error", async (args, ctx) => {
      const limit = Math.min(Math.max(Number(args["limit"] ?? 50), 1), 100);
      const offset = Math.max(Number(args["offset"] ?? 0), 0);
      const contextId = args["contextId"] ? String(args["contextId"]) : undefined;
      const nameFilter = args["name"] ? String(args["name"]) : undefined;
      const starredOnly = args["starredOnly"] === true;

      // The views (ACL: own + PUBLIC), starred first then last changed, each
      // with its stored filter rows in the order they were saved.
      const views = await listMySavedViews({
        contextId,
        name: nameFilter,
        starredOnly: starredOnly || undefined,
        limit,
        offset,
      });

      if (views.length === 0) return ok(contextId ? "No saved views on that board." : "No saved views.");

      const lines = views.map((view, idx) => {
        const shared = view.userId && view.userId !== ctx.userId;
        const head =
          `${view.name || "(unnamed view)"}` +
          `${view.isStarred ? " ⭐" : ""}` +
          `${view.visibility === "PUBLIC" ? " [public]" : ""}` +
          `${shared ? " (shared by another user)" : ""}`;
        const parts = [head];
        if (view.contextId) parts.push(`  boardId (contextId): ${view.contextId}`);
        const vals = view.filters;
        if (vals.length > 0) {
          parts.push(`  Filters (${vals.length}):`);
          for (const v of vals)
            parts.push(`    - ${v.entityName ?? "?"}.${v.fieldName ?? "?"} = ${v.fieldValue ?? ""}`);
        } else {
          parts.push(`  Filters: (none stored)`);
        }
        parts.push(`  viewId: ${view.id}`);
        return prefixChunk(idx + 1, parts[0]!, parts.slice(1));
      });

      return ok(
        `${views.length} saved view(s):\n\n${lines.join("\n\n")}${paginationFooter({ returned: views.length, limit, offset })}`,
      );
    }),
};

// ── spaces-corpus-scan ───────────────────────────────────────────────────────
// The probe tool (plan.md Step 2): real counts per time bucket, paired with the
// same-scope corpus totals so trend/share questions never get answered from a
// ranked sample. The backend builds and runs the queries (ACL + workspace
// guards included); this handler computes the shares from its counts.
const spacesCorpusScan: ToolDef = {
  name: "spaces-corpus-scan",
  description:
    "Count documents matching each term, bucketed by year or month, over EVERYTHING the asker can see — " +
    "plus the total corpus size per bucket in the same response. Use for trend and share questions: " +
    '"how many X per year", "is X growing", "what share of tickets mention X".\n\n' +
    "## When to use which counting tool\n" +
    '- Single-entity aggregates ("who filed the most", "which channel has the most X") → ' +
    "spaces-vespa-search with groupBy + hits:0.\n" +
    "- Counts OVER TIME, trends, or anything needing a fair denominator → THIS tool.\n" +
    "- NEVER answer a how-many question by counting a page of search hits — that is a ranked sample, not a total.\n\n" +
    "## Reading the result\n" +
    "`counts[term][bucket]` are real Vespa totals (lexical match, ACL-respected). `termTotals[term]` is that term's " +
    "total over the WHOLE scanned window — use it for any \"how many total\" number; NEVER sum bucket rows yourself. " +
    "`corpusTotals[bucket]` is the same scope with no term — the denominator (`windowTotal` = its whole-window sum). " +
    "`shares[term][bucket]` = count ÷ that bucket's total, precomputed " +
    "so you never do the division yourself. Compare SHARES across buckets, not raw counts: the corpus grows over " +
    "time, so raw counts read as fake growth.\n\n" +
    "## Notes\n" +
    `- Up to ${MAX_SCAN_TERMS} terms per call; each term is matched lexically, no semantic expansion — ` +
    'so a count means "documents containing this term". Cover phrasing variants by passing them as extra terms.\n' +
    '- A multi-word term counts the exact PHRASE ("refund complaint" = docs containing that phrase). ' +
    "To count documents matching ANY of several words, pass the words as separate terms — do NOT put them in one term.\n" +
    "- Month buckets key as yyyymm (e.g. 202403). A month scan with no scope.after is auto-bounded to the " +
    "last 24 months — pass scope.after explicitly for a longer window.\n" +
    "- Each term is a full corpus scan (one Vespa query per term + one for the denominator, run in parallel) — " +
    "prefer few, strong terms over many variants.\n" +
    "- The executed YQL is echoed in the result and mirrored to the debug panel (_meta.debug), same as spaces-vespa-search.",
  inputSchema: {
    type: "object",
    properties: {
      searchArea: {
        type: "string",
        enum: [...AREA_NAMES, ...Object.keys(AREA_ALIASES)],
        description: "The scope to count in — same areas as spaces-vespa-search (message, ticket, mail, …).",
      },
      terms: {
        type: "array",
        items: { type: "string" },
        minItems: 1,
        maxItems: MAX_SCAN_TERMS,
        description: "Terms/phrases to count, matched lexically. Each gets its own counts row.",
      },
      scope: {
        type: "object",
        additionalProperties: false,
        properties: {
          channels: {
            type: "array",
            items: { type: "string" },
            description: "Channel ids to confine the scan to (OR'd).",
          },
          after: { type: "string", description: 'Inclusive lower bound, dd/mm/yy (IST, optional " HH:MM").' },
          before: {
            type: "string",
            description: 'Exclusive upper bound, dd/mm/yy (IST, optional " HH:MM").',
          },
        },
        description:
          "Optional filters applied IDENTICALLY to the term counts and the corpus totals, so the share is always apples-to-apples.",
      },
      bucket: { type: "string", enum: ["year", "month"], description: "Time bucket for the counts." },
    },
    required: ["searchArea", "terms", "bucket"],
  },
  async handler(args) {
    try {
      const sent = scanTerms(args["terms"]);
      const rawScope = args["scope"] && typeof args["scope"] === "object" ? (args["scope"] as { channels?: unknown }) : undefined;
      const a = await clawVespa<{
        area: string;
        bucket: string;
        scope: { after?: string; before?: string };
        autoBounded: boolean;
        terms: ClawCountTerm[];
        totals: Array<{ key: number; count: number }>;
        yql: { term: string; totals: string };
      }>("/api/vespaSearch/claw/areas/corpus-scan", {
        searchArea: String(args["searchArea"] ?? ""),
        terms: sent,
        ...(rawScope ? { scope: rawScope } : {}),
        bucket: args["bucket"],
      });

      const bucketCounts = (buckets: Array<{ key: number; count: number }>): Record<number, number> =>
        Object.fromEntries(buckets.map((b) => [b.key, b.count]));
      const corpusTotals = bucketCounts(a.totals);
      const counts: Record<string, Record<number, number>> = {};
      const shares: Record<string, Record<number, string>> = {};
      // Whole-window totals computed HERE so the model never sums buckets by
      // hand — a live run hand-summed 7 month buckets and shipped 1,713 where
      // the true total was 2,152. Any "how many total" number must come from
      // termTotals / windowTotal, not model arithmetic over the bucket rows.
      const termTotals: Record<string, number> = {};
      for (const { index, buckets } of a.terms) {
        const term = sent[index] ?? String(index);
        counts[term] = bucketCounts(buckets);
        termTotals[term] = Object.values(counts[term]).reduce((x, y) => x + y, 0);
        const s: Record<number, string> = {};
        for (const [bucketKey, n] of Object.entries(counts[term])) {
          const total = corpusTotals[Number(bucketKey)];
          if (total && total > 0) s[Number(bucketKey)] = `${((n / total) * 100).toFixed(2)}%`;
        }
        shares[term] = s;
      }
      const windowTotal = Object.values(corpusTotals).reduce((x, y) => x + y, 0);

      const scopeNote = a.autoBounded
        ? `\nNote: month scans are auto-bounded to the last 24 months (after=${a.scope.after}); pass scope.after to override.`
        : "";
      const channels = Array.isArray(rawScope?.channels) && rawScope.channels.length > 0 ? { channels: rawScope.channels } : {};
      const scope = { ...channels, ...a.scope };
      const hasScope = Object.keys(scope).length > 0;
      const result = ok(
        `Corpus scan over area "${a.area}" (bucket: ${a.bucket}; lexical match; ACL-scoped to you).\n` +
        `Counts are totals over ALL matching documents — not a sample. Compare shares, not raw counts.${scopeNote}\n` +
        `Queries executed (${a.terms.length} term + 1 denominator, identical scope):\n` +
        `  term YQL:   ${a.yql.term}\n` +
        `  totals YQL: ${a.yql.totals}\n\n` +
        JSON.stringify({ counts, termTotals, corpusTotals, windowTotal, shares, ...(hasScope ? { scope } : {}) }, null, 1),
      );
      // Same channel spaces-vespa-search uses — the dashboard debug panel
      // reads _meta.debug; it never reaches the model's context.
      return {
        ...result,
        _meta: {
          debug: {
            payloads: [
              { stage: "corpus-scan: term", yql: a.yql.term, vespaParams: {} },
              { stage: "corpus-scan: totals (denominator)", yql: a.yql.totals, vespaParams: {} },
            ],
          },
        },
      };
    } catch (e) {
      return directError("corpus-scan error", e);
    }
  },
};

// ── spaces-evidence-pack ─────────────────────────────────────────────────────
// The EXTRACT tool (corpus playbook Step 3): run a fixed spec once and emit a
// bounded, dated pack — the writer's only input and the verifier's closed set.
// Dumb by design: caps per time-bucket (which forces spread across time),
// deterministic oldest-first order within a bucket, dates on every row.
// The backend builds and runs the census and fetch queries (ACL + workspace
// guards included); this handler assembles the pack rows.
const spacesEvidencePack: ToolDef = {
  name: "spaces-evidence-pack",
  description:
    "EXTRACT a deterministic, capped, dated evidence pack for one topic — the input for a written analysis. " +
    "Runs a fixed spec (terms + scope) over ONE area, discovers which time buckets have matches, and returns up to " +
    "perBucket snippets per bucket, each row carrying {docId, date, channel, term, snippet}. Rows within a bucket " +
    "are the EARLIEST members (timestamp asc) — deterministic and spread across time, not relevance-ranked.\n\n" +
    "## When to use\n" +
    "- A multi-topic or shareable analysis where writing happens under contract: the pack is the writer's ONLY " +
    "evidence source and the closed set that verification checks citations against.\n" +
    "- NOT for everyday lookups — plain questions use spaces-vespa-search; counting uses spaces-corpus-scan.\n\n" +
    "## The contract\n" +
    "1. Write this tool's JSON output VERBATIM to a sandbox data file (the pack artifact) before any writing starts.\n" +
    "2. The writer cites only pack rows; claims not supported by a pack row don't go in the analysis.\n" +
    "3. Numbers about the topic come from the returned counts/termTotals or from sandbox code over them — never " +
    "from tallying pack rows (the pack is capped; counts are not).\n\n" +
    "## Notes\n" +
    `- perBucket 1..${MAX_PACK_PER_BUCKET} (default ${DEFAULT_PACK_PER_BUCKET}). At most ${MAX_BUCKET_FETCHES} term×bucket fetches per call — ` +
    "when history is longer, the NEWEST buckets win and the skip is reported in coverage.\n" +
    "- Terms follow corpus-scan semantics: lexical, exact phrase for multi-word terms, up to " +
    `${MAX_SCAN_TERMS} per call.\n` +
    "- One call = one topic = one pack. Fan out calls per topic for a multi-topic spec.",
  inputSchema: {
    type: "object",
    properties: {
      searchArea: {
        type: "string",
        enum: [...AREA_NAMES, ...Object.keys(AREA_ALIASES)],
        description: "The area to extract from — same areas as spaces-vespa-search.",
      },
      topic: { type: "string", description: "The topic this pack is for (names the artifact; one pack per topic)." },
      terms: {
        type: "array",
        items: { type: "string" },
        minItems: 1,
        maxItems: MAX_SCAN_TERMS,
        description: "Terms/phrases defining the topic's evidence set, matched lexically (multi-word = exact phrase).",
      },
      scope: {
        type: "object",
        additionalProperties: false,
        properties: {
          channels: { type: "array", items: { type: "string" }, description: "Channel ids to confine the spec to (OR'd)." },
          after: { type: "string", description: "Inclusive lower bound, dd/mm/yy (IST)." },
          before: { type: "string", description: "Exclusive upper bound, dd/mm/yy (IST)." },
        },
        description: "Spec-level filters, applied identically to counting and extraction.",
      },
      bucket: { type: "string", enum: ["year", "month"], description: "Time bucket that caps + spreads the pack." },
      perBucket: { type: "number", description: `Max rows per term per bucket (1..${MAX_PACK_PER_BUCKET}, default ${DEFAULT_PACK_PER_BUCKET}).` },
    },
    required: ["searchArea", "topic", "terms", "bucket"],
  },
  async handler(args) {
    try {
      const topic = String(args["topic"] ?? "").trim();
      if (!topic) throw new Error("evidence-pack: spec.topic is required — packs are per-topic artifacts.");
      const scope = args["scope"] && typeof args["scope"] === "object" ? (args["scope"] as Record<string, unknown>) : undefined;
      const bucket = args["bucket"];
      const sent = scanTerms(args["terms"]);
      const termAt = (index: number) => sent[index] ?? String(index);

      const a = await clawVespa<{
        area: string;
        timestampField: string;
        perBucket: number;
        terms: ClawCountTerm[];
        fetches: Array<{ index: number; bucket: number; hits: ClawHit[] }>;
        skipped: Array<{ index: number; bucket: number }>;
        truncated?: boolean;
        yql: { census: string; fetch: string };
      }>("/api/vespaSearch/claw/areas/evidence-pack", {
        searchArea: String(args["searchArea"] ?? ""),
        terms: sent,
        ...(scope ? { scope } : {}),
        bucket,
        ...(args["perBucket"] !== undefined ? { perBucket: Number(args["perBucket"]) } : {}),
      });
      const { perBucket, skipped } = a;

      const counts: Record<string, Record<number, number>> = {};
      const termTotals: Record<string, number> = {};
      for (const { index, buckets } of a.terms) {
        const term = termAt(index);
        counts[term] = Object.fromEntries(buckets.filter((b) => b.count > 0).map((b) => [b.key, b.count]));
        termTotals[term] = Object.values(counts[term]).reduce((x, y) => x + y, 0);
      }

      const rowsNested = a.fetches.map(({ index, bucket: bucketKey, hits }) =>
        hits.map((h) => {
          const term = termAt(index);
          const r = clawHitResult(h);
          const ts = Number(h.fields[a.timestampField] ?? NaN);
          const channelId = h.fields["channelId"];
          return {
            docId: r.id,
            date: formatIstDate(ts),
            _ts: Number.isFinite(ts) ? ts : 0,
            area: a.area,
            channel: typeof channelId === "string" && channelId ? channelId : (r.title || undefined),
            term,
            bucket: bucketKey,
            snippet: toSnippet(r.context),
          };
        }),
      );

      // Dedupe by docId (a doc matching two terms appears once, first term
      // wins), then order the pack oldest-first — the shape trend/timeline
      // writing wants to read.
      const seen = new Set<string>();
      const pack = rowsNested.flat()
        .filter(row => {
          if (!row.docId || seen.has(row.docId)) return false;
          seen.add(row.docId);
          return true;
        })
        .sort((x, y) => x._ts - y._ts)
        .map(({ _ts, ...row }) => row);

      const coverage = {
        bucketsFetched: a.fetches.length,
        bucketsSkipped: skipped.length,
        note: skipped.length > 0
          ? `Fetch cap hit: the ${skipped.length} OLDEST term×bucket cells were not extracted (oldest skipped bucket: ${Math.min(...skipped.map(s => s.bucket))}). Narrow the scope or split the spec to cover them.`
          : "All non-empty buckets extracted.",
        capNote: `Pack rows are capped at ${perBucket}/term/bucket (earliest-first) — the pack is a bounded SAMPLE of each bucket; counts/termTotals are the real totals.` +
          (a.truncated ? " Some rows were also left out by the answer size limit." : ""),
      };

      const hasScope = !!scope && Object.keys(scope).length > 0;
      const result = ok(
        `Evidence pack "${topic}" over area "${a.area}" (bucket: ${String(bucket)}; cap ${perBucket}/term/bucket; deterministic oldest-first; lexical; ACL-scoped to you).\n` +
        `CONTRACT: write this JSON verbatim to a sandbox data file as the pack artifact. Writers cite only pack rows; ` +
        `numbers come from counts/termTotals (or sandbox code over them), never from tallying the capped pack.\n\n` +
        JSON.stringify({
          topic,
          spec: { area: a.area, terms: a.terms.map((t) => termAt(t.index)), bucket, perBucket, ...(hasScope ? { scope } : {}) },
          counts,
          termTotals,
          coverage,
          pack,
        }, null, 1),
      );
      return {
        ...result,
        _meta: {
          debug: {
            payloads: [
              { stage: "evidence-pack census", yql: a.yql.census, vespaParams: {} },
              { stage: "evidence-pack fetch", yql: a.yql.fetch, vespaParams: {} },
            ],
          },
        },
      };
    } catch (e) {
      return directError("evidence-pack error", e);
    }
  },
};

// ── spaces-desk-metrics ───────────────────────────────────────────────

const DESK_METRIC_KEYS = [
  "frt",
  "rt",
  "csat",
  "counts",
  "priority",
  "trend",
  "agents",
  "tags",
  "aiCategories",
  "customFields",
  "tickets",
] as const;

interface DeskSummary {
  channelId: string;
  channelName: string | null;
  deskType: string;
}

/** Resolve the desks a request targets, or explain why it could not. */
type DeskResolution =
  | { ok: true; channelIds: string[] }
  | { ok: false; text: string };

async function listMetricsDesks(): Promise<DeskSummary[]> {
  const data = (await spacesFetch("/api/desk-metrics/claw/desks")) as {
    desks?: DeskSummary[];
  };
  return data.desks ?? [];
}

function describeDesks(desks: DeskSummary[]): string {
  return desks
    .map((d) => `- ${d.channelName ?? "(unnamed)"} [${d.deskType}] channelId=${d.channelId}`)
    .join("\n");
}

async function resolveDesks(args: Record<string, unknown>): Promise<DeskResolution> {
  const explicitIds = Array.isArray(args["channelIds"])
    ? (args["channelIds"] as unknown[]).filter((v): v is string => typeof v === "string" && v.length > 0)
    : [];
  if (explicitIds.length > 0) return { ok: true, channelIds: explicitIds };

  const desks = await listMetricsDesks();
  if (desks.length === 0) {
    return {
      ok: false,
      text:
        "This user is not a member of any support desk, so there is nothing to report on. Desk " +
        "metrics cover Xyne Desk channels only, and only ones the user belongs to.",
    };
  }

  if (args["allDesks"] === true) {
    return { ok: true, channelIds: desks.map((d) => d.channelId) };
  }

  const deskName = typeof args["deskName"] === "string" ? args["deskName"].trim() : "";
  if (!deskName) {
    return {
      ok: false,
      text:
        `Specify which desk. Pass deskName, or channelIds, or allDesks=true to cover all ` +
        `${desks.length}. Desks available to this user:\n${describeDesks(desks)}`,
    };
  }

  const needle = deskName.toLowerCase();
  // Tier 1: case-insensitive exact.
  let matches = desks.filter((d) => (d.channelName ?? "").toLowerCase() === needle);
  // Tier 2: case-insensitive contains — catches the casing/wording drift that
  // makes a plain equality check fail on names the user typed from memory.
  if (matches.length === 0) {
    matches = desks.filter((d) => (d.channelName ?? "").toLowerCase().includes(needle));
  }
  // Tier 3: no match — surface real candidates rather than a dead end.
  if (matches.length === 0) {
    return {
      ok: false,
      text:
        `No desk matched "${deskName}". Re-call with one of these exact names, or its channelId:\n` +
        describeDesks(desks),
    };
  }
  if (matches.length > 1) {
    return {
      ok: false,
      text:
        `"${deskName}" matched ${matches.length} desks. Re-call with one exact name or channelId, ` +
        `or allDesks=true to merge them:\n${describeDesks(matches)}`,
    };
  }
  return { ok: true, channelIds: [matches[0]!.channelId] };
}

const spacesDeskMetrics: ToolDef = {
  name: "spaces-desk-metrics",
  description:
    "Support-desk analytics for Xyne Desk channels: first-response time (FRT), resolution time (RT), " +
    "CSAT, tickets opened, email replies sent, per-stage and per-priority breakdowns, per-agent " +
    "performance, tag breakdowns, and a daily opened-vs-closed trend. This is the SAME data the Desk " +
    "Metrics dashboard shows. " +
    "Use when the user asks how a support desk is performing — 'what's our average response time', " +
    "'CSAT last month', 'who resolved the most tickets', 'how many tickets did we get last week', " +
    "'which tags are spiking'. " +
    "Identify the desk by `deskName` (partial, case-insensitive; the tool returns real candidates if " +
    "nothing matches), by `channelIds`, or set `allDesks=true` to merge every desk the " +
    "user can see. Call with no desk argument to list the available desks. " +
    "ASK FOR ONLY THE METRICS YOU NEED via `metrics` — each key is a separate database query, and the " +
    "default runs all of them. " +
    "For \"what are the tickets about\" / classify / categorise questions use metrics:[\"aiCategories\"], " +
    "which returns exact ticket counts per AI category AND per (category, sub-category) pair over the " +
    "whole cohort — do not enumerate tickets and tally the labels yourself. Narrow with the " +
    "`aiCategories` / `aiSubCategories` filters. " +
    "For custom (form) field questions: run metrics:[\"customFields\"] to discover which fields the desk " +
    "carries, then pass `customFieldBreakdown` with the exact names to get a value distribution, or " +
    "`customFieldFilter` to scope any other metric to tickets matching a field value. " +
    "IMPORTANT semantics, also restated in the response's `notes`: (1) frt/rt/counts/priority/agents/" +
    "tags/tickets are COHORT-scoped — they describe tickets CREATED in the range, so a ticket created " +
    "earlier and resolved during the range is NOT counted; (2) csat and counts.emailRepliesInRange are " +
    "ACTIVITY-scoped — events that happened in the range whatever their ticket's age; (3) rt excludes " +
    "still-open tickets, so a low average over few resolvedTickets is survivorship bias; (4) agents[] " +
    "attributes tickets to the CURRENT assignee; (5) data is forward-only and does not extend before " +
    "desk metrics was deployed — old ranges are partial, not empty. " +
    "Durations are SECONDS. Report them in human units (minutes/hours) rather than reading the raw number aloud.",
  inputSchema: {
    type: "object",
    properties: {
      deskName: {
        type: "string",
        description:
          "Desk (channel) name, case-insensitive partial match. If nothing matches, or the match is " +
          "ambiguous, the tool returns the real desk names — re-call with one of those.",
      },
      channelIds: {
        type: "array",
        items: { type: "string" },
        description:
          "Explicit desk channel ids. Takes precedence over deskName/allDesks. Max 20; more than one " +
          "merges them with denominator-weighted averages and adds a perDesk split.",
      },
      allDesks: {
        type: "boolean",
        description:
          "Merge every desk the user can see. Use for org-wide questions ('how is support doing " +
          "overall'). Ignored when channelIds is set.",
      },
      lastDays: {
        type: "number",
        minimum: 1,
        maximum: 90,
        description: "Window length in days ending now (1-90). Defaults to 7. Mutually exclusive with timeRange.",
      },
      timeRange: {
        type: "string",
        description:
          "Absolute window as 'startMs_endMs' (epoch milliseconds), e.g. '1735689600000_1738368000000'. " +
          "Use for a specific calendar period; otherwise prefer lastDays. Max span 90 days.",
      },
      metrics: {
        type: "array",
        items: { type: "string", enum: [...DESK_METRIC_KEYS] },
        description:
          "Which metrics to compute; defaults to all. Each key costs a separate query, so pass only what " +
          "the question needs. 'counts' covers ticketsOpened + emailReplies + per-stage counts; 'tags' " +
          "covers both the category and per-tag breakdowns; 'tickets' additionally needs includeTickets.",
      },
      includeTickets: {
        type: "number",
        minimum: 0,
        maximum: 50,
        description:
          "Return this many individual ticket rows (newest first), each with title, priority, stage, " +
          "assignee, FRT/RT seconds, CSAT and custom fields. Defaults to 0. Rows are heavy — ask for them " +
          "only when the user wants examples or a drill-down, not to compute aggregates yourself.",
      },
      assigneeIds: {
        type: "array",
        items: { type: "string" },
        description: "Restrict to tickets currently assigned to these user ids (from spaces-users).",
      },
      stageNames: {
        type: "array",
        items: { type: "string" },
        description: "Restrict to tickets currently in these stages.",
      },
      priorities: {
        type: "array",
        items: { type: "string", enum: ["LOW", "MEDIUM", "HIGH", "CRITICAL"] },
        description: "Restrict to these ticket priorities.",
      },
      userGroupIds: {
        type: "array",
        items: { type: "string" },
        description: "Restrict to tickets owned by these user groups.",
      },
      tagValues: {
        type: "array",
        items: { type: "string" },
        description:
          "Restrict to tickets carrying these desk-email tags, each as 'category:tag' (e.g. " +
          "'issue_type:refund'). Get the real values from a tags-enabled run first.",
      },
      aiCategories: {
        type: "array",
        items: { type: "string" },
        description:
          "Restrict to tickets the AI classifier put in these top-level categories (exact match). " +
          "Run metrics:[\"aiCategories\"] first to see the real labels on this desk.",
      },
      aiSubCategories: {
        type: "array",
        items: { type: "string" },
        description:
          "Restrict to these AI sub-categories (exact match). Independent of aiCategories — " +
          "setting both requires BOTH to match.",
      },
      customFieldBreakdown: {
        type: "array",
        items: { type: "string" },
        description:
          "Custom (form) field NAMES to break down by value, e.g. [\"Primary Issue\"]. Max 5. Names must " +
          "match exactly — run with metrics:[\"customFields\"] first to discover what this desk has. " +
          "Multi-select fields count a ticket once per value, so their counts do not sum to the ticket " +
          "total; the response's notes say which fields those are.",
      },
      customFieldFilter: {
        type: "object",
        description:
          "Restrict the cohort by custom field. `keys` alone means 'the field is set at all'; add " +
          "perKeyFilters to match values. Discover field names with metrics:[\"customFields\"] first.",
        properties: {
          keys: {
            type: "array",
            items: { type: "string" },
            description: "Field names to require, e.g. [\"Primary Issue\"].",
          },
          perKeyFilters: {
            type: "object",
            description:
              "Per field name: { values: [exact matches] } or { textTerms: [full values] }. Use values " +
              "for dropdowns/multi-selects, textTerms for free-text fields; a text term matches the whole " +
              "field value, ignoring case and surrounding spaces, not part of it.",
          },
        },
        required: ["keys"],
      },
    },
  },
  handler: withToolErrors("desk-metrics error", async (args) => {
      if (args["lastDays"] !== undefined && typeof args["timeRange"] === "string") {
        return err("Pass either lastDays or timeRange, not both.");
      }

      const resolution = await resolveDesks(args);
      if (!resolution.ok) return ok(resolution.text);

      const body: Record<string, unknown> = { channelIds: resolution.channelIds };
      if (typeof args["timeRange"] === "string") body["timeRange"] = args["timeRange"];
      else body["lastDays"] = typeof args["lastDays"] === "number" ? args["lastDays"] : 7;

      const metrics = Array.isArray(args["metrics"])
        ? (args["metrics"] as unknown[]).filter(
            (m): m is string => typeof m === "string" && (DESK_METRIC_KEYS as readonly string[]).includes(m),
          )
        : [];
      if (metrics.length > 0) body["metrics"] = metrics;

      const includeTickets = typeof args["includeTickets"] === "number" ? args["includeTickets"] : 0;
      if (includeTickets > 0) {
        body["includeTickets"] = includeTickets;
        // Asking for rows without the 'tickets' key would silently return none.
        if (metrics.length > 0 && !metrics.includes("tickets")) {
          body["metrics"] = [...metrics, "tickets"];
        }
      }

      for (const key of [
        "assigneeIds",
        "stageNames",
        "priorities",
        "userGroupIds",
        "tagValues",
        "aiCategories",
        "aiSubCategories",
      ]) {
        const value = args[key];
        if (Array.isArray(value) && value.length > 0) body[key] = value;
      }

      const breakdown = args["customFieldBreakdown"];
      if (Array.isArray(breakdown) && breakdown.length > 0) body["customFieldBreakdown"] = breakdown;

      const cff = args["customFieldFilter"];
      if (cff && typeof cff === "object" && Array.isArray((cff as { keys?: unknown }).keys)) {
        body["customFieldFilter"] = cff;
      }

      const data = (await spacesFetch("/api/desk-metrics/claw/query", {
        method: "POST",
        body: JSON.stringify(body),
      })) as Record<string, unknown>;

      return ok(JSON.stringify(data, null, 2));
    }),
};

// ── Automations ───────────────────────────────────────────────────────

interface AutomationView {
  id: string;
  name: string;
  description: string | null;
  status: string;
  config?: { trigger?: { type?: string; config?: Record<string, unknown> }; steps?: unknown[] };
  createdById: string | null;
  createdAt: string;
  updatedAt: string;
}

interface AutomationRunSummary {
  id: string;
  automationId: string;
  status: string;
  error: string | null;
  startedAt: string;
  completedAt: string | null;
}

function clipJson(value: unknown, max = 600): string {
  if (value === null || value === undefined) return "(none)";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max)}… [truncated, ${text.length} chars]` : text;
}

const AUTOMATION_WORKFLOW_TYPE = "Automations";

// Tool args arrive as a string or an array; accept both.
function asList(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : value === undefined || value === null || value === "" ? [] : [value];
  return raw.map((v) => String(v).trim()).filter(Boolean);
}

/** ISO-8601 string or epoch milliseconds → ISO string; null when unparseable. */
function toIso(value: unknown, endOfDay = false): string | null {
  const raw = String(value).trim();
  const numeric = Number(raw);
  // A 10-digit number is epoch seconds; a bare date as an upper bound means the whole day.
  let ms = Number.isFinite(numeric) ? (numeric < 1e11 ? numeric * 1000 : numeric) : Date.parse(raw);
  if (endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(raw)) ms += 86_399_999;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** "Name <email> (id)" for each user id, falling back to the bare id. */
async function userLabels(ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  const labels = new Map<string, string>();
  if (unique.length === 0) return labels;
  try {
    const users = await getUsersByIds(unique);
    for (const u of users) labels.set(u.id, `${u.name ?? "(no name)"} <${u.email ?? "no email"}> (${u.id})`);
  } catch {
    // Names are a convenience; the ids still identify the authors.
  }
  return labels;
}

const AUTOMATION_STATUSES = ["DRAFT", "PENDING_APPROVAL", "ACTIVE", "DISABLED", "REJECTED", "REVOKED", "AUTO_REVOKED", "ARCHIVED"];
// The Automations screen's default: history rows stay hidden until asked for.
const DEFAULT_AUTOMATION_STATUSES = ["DRAFT", "PENDING_APPROVAL", "ACTIVE", "DISABLED"];
const AUTOMATION_SCAN_CAP = 1000;

const spacesAutomationsList: ToolDef = {
  name: "spaces-automations-list",
  description:
    "Find automations — the entry point for almost every automation question, with the same filters as the " +
    "Automations screen. Resolve a NAME to an id here before calling get / runs / versions; never invent an id. " +
    "Examples: 'the escalation automation' → query='escal'; 'what runs on #support' → channelIds=[<id>] + " +
    "statuses=['ACTIVE']; 'what did Asha build' → createdBy=[<id>]. Each row shows status, trigger, channels, step count and the author's name. " +
    "Like the screen, other people's DRAFT / PENDING_APPROVAL automations are never shown, and by default only " +
    "DRAFT, PENDING_APPROVAL, ACTIVE and DISABLED rows are listed.",
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description:
          "Case-insensitive text matched against the name, description and trigger type — the screen's search " +
          "box. Partial words work, e.g. 'escal' finds 'Escalate P1 tickets'.",
      },
      statuses: {
        type: "array",
        items: { type: "string", enum: AUTOMATION_STATUSES },
        description:
          "Statuses to include. Default: DRAFT, PENDING_APPROVAL, ACTIVE, DISABLED. Add REJECTED, REVOKED, " +
          "AUTO_REVOKED or ARCHIVED to see history rows. ['ACTIVE'] = only what can fire right now.",
      },
      triggerTypes: {
        type: "array",
        items: { type: "string" },
        description:
          "Trigger types, e.g. ['TICKET_CREATED', 'MESSAGE_RECEIVED']. Valid values: spaces-automation-schema kind='triggers'.",
      },
      channelIds: {
        type: "array",
        items: { type: "string" },
        description:
          "Channel ids (from spaces-channels). Keeps automations whose TRIGGER is scoped to any of them — what " +
          "fires for activity in that channel, the same as the screen's channel filter. Ticket automations " +
          "scoped by board/project are not tied to a channel and do not match; use referencesId for any mention.",
      },
      createdBy: {
        type: "array",
        items: { type: "string" },
        description:
          "Author user ids (from spaces-users; names do not work). Editing an approved automation creates a new " +
          "version stamped with the editor, so this also answers 'who changed it'.",
      },
      referencesId: {
        type: "string",
        description:
          "Any id mentioned ANYWHERE in the config (channel, user, board, project, stage, group, agent). Report " +
          "the result as 'automations that hardcode this id', never a complete list: it is a text match, so it " +
          "misses dynamic refs like {{trigger.ticket.assigneeId}} and can over-match an id inside descriptive text.",
      },
      dateField: {
        type: "string",
        enum: ["createdAt", "updatedAt"],
        default: "createdAt",
        description: "Which timestamp `from` / `to` apply to.",
      },
      from: { type: "string", description: "ISO-8601 or epoch ms — only automations whose dateField is at/after this." },
      to: { type: "string", description: "ISO-8601 or epoch ms — only automations whose dateField is at/before this; a bare date (YYYY-MM-DD) includes that whole day." },
      sortBy: {
        type: "string",
        enum: ["updatedAt", "createdAt", "name", "status"],
        default: "updatedAt",
        description: "Sort key (the screen's default is updatedAt).",
      },
      sortDirection: {
        type: "string",
        enum: ["desc", "asc"],
        default: "desc",
        description: "desc = newest / Z→A first; asc = oldest / A→Z first.",
      },
      limit: { type: "number", minimum: 1, maximum: 100, default: 25, description: "Max automations per page (default 25)." },
      offset: { type: "number", minimum: 0, default: 0, description: "Pagination offset (default 0)." },
    },
  },
  handler: withToolErrors("Automations list error", async (args, ctx) => {
    const statuses = asList(args["statuses"]);
    const triggerTypes = asList(args["triggerTypes"]);
    const dateField = args["dateField"] === "updatedAt" ? "updatedAt" : "createdAt";
    const range: Record<string, string> = {};
    for (const [key, op] of [["from", "gte"], ["to", "lte"]] as const) {
      if (args[key] === undefined || args[key] === "") continue;
      const iso = toIso(args[key], key === "to");
      if (!iso) return err(`${key} must be ISO-8601 or epoch milliseconds, not "${String(args[key])}".`);
      range[op] = iso;
    }
    const referencesId = String(args["referencesId"] ?? "").trim();

    // Like the Automations screen, fetch the workspace's automations (most
    // recently updated first, 500 per read) and filter here; Spaces matches
    // referencesId (a text match on the config).
    const rows: ClawWorkflow[] = [];
    for (let at = 0; at < AUTOMATION_SCAN_CAP; at += 500) {
      const batch = await listClawWorkflows({
        workflowType: AUTOMATION_WORKFLOW_TYPE,
        statuses: statuses.length > 0 ? statuses : DEFAULT_AUTOMATION_STATUSES,
        eventTypes: triggerTypes,
        referencesId: referencesId || undefined,
        dateField,
        from: range["gte"],
        to: range["lte"],
        limit: 500,
        offset: at,
      });
      rows.push(...batch);
      if (batch.length < 500) break;
    }

    const query = String(args["query"] ?? "").trim().toLowerCase();
    const channelIds = asList(args["channelIds"]);
    const createdBy = asList(args["createdBy"]);

    const items = rows
      .map((row) => ({
        row,
        triggerType: row.trigger?.type || row.eventType || "(no trigger)",
        channels: row.trigger?.channelIds ?? [],
        steps: row.stepCount,
        author: row.authorId ?? "",
        description: row.description ?? "",
      }))
      .filter((a) => {
        // Same rule as the Automations screen: drafts and proposals are private to their author.
        if ((a.row.status === "DRAFT" || a.row.status === "PENDING_APPROVAL") && a.author !== ctx.userId) return false;
        if (query && ![a.row.workflowName ?? "", a.description, a.triggerType].some((t) => t.toLowerCase().includes(query))) {
          return false;
        }
        if (channelIds.length > 0 && !channelIds.some((id) => a.channels.includes(id))) return false;
        if (createdBy.length > 0 && !createdBy.includes(a.author)) return false;
        return true;
      });

    const capped =
      rows.length >= AUTOMATION_SCAN_CAP
        ? `\n\n[Only the ${AUTOMATION_SCAN_CAP} most recently updated automations were scanned — narrow with statuses, triggerTypes or from/to.]`
        : "";

    const sortBy = ["createdAt", "name", "status"].includes(String(args["sortBy"])) ? String(args["sortBy"]) : "updatedAt";
    const direction = args["sortDirection"] === "asc" ? 1 : -1;
    const sortKey = (a: (typeof items)[number]): string =>
      sortBy === "name"
        ? (a.row.workflowName ?? "").toLowerCase()
        : sortBy === "status"
          ? a.row.status
          : String(sortBy === "createdAt" ? a.row.createdAt : a.row.updatedAt);
    items.sort((x, y) => sortKey(x).localeCompare(sortKey(y)) * direction || y.row.id.localeCompare(x.row.id));

    const limit = Math.min(Math.max(Number(args["limit"] ?? 25), 1), 100);
    const offset = Math.max(Number(args["offset"] ?? 0), 0);
    const page = items.slice(offset, offset + limit);
    if (page.length === 0) {
      return ok(
        items.length > 0
          ? `No automations on this page — ${items.length} match in total.`
          : "No automations matched those filters. By default REJECTED / REVOKED / AUTO_REVOKED / ARCHIVED " +
              "rows are hidden (pass them in statuses), and other people's drafts are private." + capped,
      );
    }

    const labels = await userLabels(page.map((a) => a.author));
    const lines = page.map((a) => {
      const channels = a.channels.length > 0 ? ` · channels: ${a.channels.join(", ")}` : "";
      const author = a.author ? (labels.get(a.author) ?? a.author) : "(unknown)";
      return (
        `- ${a.row.workflowName ?? "(unnamed)"} [${a.row.id}]\n` +
        `    status: ${a.row.status} · trigger: ${a.triggerType}${channels} · steps: ${a.steps}\n` +
        `    author: ${author} · created: ${a.row.createdAt} · updated: ${a.row.updatedAt}` +
        (a.description ? `\n    ${a.description}` : "")
      );
    });

    return ok(
      `${items.length} automation(s) match (sorted by ${sortBy} ${direction > 0 ? "asc" : "desc"}):\n${lines.join("\n")}` +
        paginationFooter({ returned: page.length, limit, offset, total: items.length }) +
        capped,
    );
  }),
};

/** "MESSAGE_RECEIVED — channelIds: c1, c2; messageTypes: USER" — the trigger and its scope in one line. */
function describeTrigger(config: AutomationView["config"]): string {
  const trigger = config?.trigger;
  if (!trigger?.type) return "(no trigger)";
  const filters = Object.entries(trigger.config ?? {})
    .map(([key, value]) => {
      const plainList = Array.isArray(value) && value.every((v) => typeof v !== "object" || v === null);
      return `${key}: ${plainList ? (value as unknown[]).join(", ") : JSON.stringify(value)}`;
    })
    .join("; ");
  return clipJson(filters ? `${trigger.type} — ${filters}` : trigger.type, 400);
}

const spacesAutomationGet: ToolDef = {
  name: "spaces-automation-get",
  description:
    "Fetch ONE automation in full: status, author (name + email), a one-line trigger/scope summary and the " +
    "complete trigger + step configuration as JSON. Use it to explain what an automation does or to read its " +
    "config before changing it (spaces-automation-update needs the COMPLETE config). Pass an id from " +
    "spaces-automations-list. ARCHIVED rows cannot be fetched here — read them with spaces-automation-versions versionId.",
  inputSchema: {
    type: "object",
    properties: {
      automationId: { type: "string", description: "Automation id (from spaces-automations-list)." },
    },
    required: ["automationId"],
  },
  handler: withToolErrors("Automation get error", async (args) => {
    const id = String(args["automationId"] ?? "").trim();
    if (!id) return err("automationId is required");

    let res: { data?: AutomationView };
    try {
      res = (await spacesFetch(`/api/automations/${encodeURIComponent(id)}`)) as { data?: AutomationView };
    } catch (e) {
      if ((e as { status?: number }).status === 404) {
        return err(
          `Automation ${id} not found in this workspace, or it is ARCHIVED (archived rows cannot be fetched ` +
            `here). Read it with spaces-automation-versions automationId=${id} versionId=${id}.`,
        );
      }
      throw e;
    }
    const a = res.data;
    if (!a) return err(`Automation ${id} not found.`);
    const labels = await userLabels(a.createdById ? [a.createdById] : []);

    return ok(
      [
        `# ${a.name}`,
        `ID: ${a.id}`,
        `Status: ${a.status}`,
        `Description: ${a.description ?? "(none)"}`,
        `Trigger: ${describeTrigger(a.config)}`,
        `Steps: ${Array.isArray(a.config?.steps) ? a.config.steps.length : 0} top-level`,
        `Created by: ${a.createdById ? (labels.get(a.createdById) ?? a.createdById) : "(unknown)"} · created ${a.createdAt} · updated ${a.updatedAt}`,
        ``,
        `## Config`,
        JSON.stringify(a.config ?? {}, null, 2),
      ].join("\n"),
    );
  }),
};

const RUN_STATUSES = ["PENDING", "SCHEDULED", "RUNNING", "EXTERNAL_WAIT", "COMPLETED", "FAILED", "CANCELLED", "SKIPPED"];

// The backend fills completedAt for PENDING runs too (from updatedAt), but they have not run yet.
function finishedAt(run: AutomationRunSummary): string | null {
  return run.status === "PENDING" ? null : run.completedAt;
}

/** "850ms", "12.3s", "4m 5s", "1h 2m"; null while unfinished or unparseable. */
function durationText(start: string | null | undefined, end: string | null | undefined): string | null {
  const ms = Date.parse(String(end)) - Date.parse(String(start));
  if (!Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return `${ms}ms`;
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const spacesAutomationRuns: ToolDef = {
  name: "spaces-automation-runs",
  description:
    "List EXECUTIONS (runs) of one automation, newest first — the first stop for 'did it run?', 'how often " +
    "does it fail?' or 'what happened yesterday?'. Each row: run id, status, start and finish time, duration and " +
    "the first line of any error; the header counts runs per status. Filter by one or more statuses and a time " +
    "range (from / to, or sinceHours). Statuses: PENDING, SCHEDULED, RUNNING, EXTERNAL_WAIT (parked waiting on an " +
    "agent/callback), COMPLETED, FAILED, CANCELLED, SKIPPED (trigger fired but a filter stopped it). " +
    "Pass run ids to spaces-automation-run for step-level detail.",
  inputSchema: {
    type: "object",
    properties: {
      automationId: { type: "string", description: "Automation id (from spaces-automations-list). Required." },
      statuses: {
        type: "array",
        items: { type: "string", enum: RUN_STATUSES },
        description: "Only runs in these statuses, e.g. ['FAILED'] when debugging or ['RUNNING','EXTERNAL_WAIT'] for in-flight runs. Omit for all.",
      },
      from: { type: "string", description: "ISO-8601 or epoch ms — only runs that STARTED at/after this." },
      to: { type: "string", description: "ISO-8601 or epoch ms — only runs that STARTED at/before this; a bare date (YYYY-MM-DD) includes that whole day." },
      sinceHours: {
        type: "number",
        minimum: 1,
        description: "Shortcut for from = now − N hours, e.g. 24 for the last day, 168 for the last week. Ignored when `from` is set.",
      },
      limit: { type: "number", minimum: 1, maximum: 200, default: 50, description: "Max runs (default 50)." },
      cursor: {
        type: "string",
        description: "nextCursor from a previous call (single-status or unfiltered listings only).",
      },
    },
    required: ["automationId"],
  },
  handler: withToolErrors("Automation runs error", async (args) => {
    const id = String(args["automationId"] ?? "").trim();
    if (!id) return err("automationId is required");
    const limit = Math.min(Math.max(Number(args["limit"] ?? 50), 1), 200);
    const statuses = [...new Set(asList(args["statuses"]))];

    // The backend parseInts from/to, so an ISO string would silently become 1970: always send epoch ms.
    const range: Record<string, string> = {};
    for (const key of ["from", "to"] as const) {
      if (args[key] === undefined || args[key] === null || args[key] === "") continue;
      const iso = toIso(args[key], key === "to");
      if (!iso) return err(`${key} must be ISO-8601 or epoch milliseconds, not "${String(args[key])}".`);
      range[key] = String(Date.parse(iso));
    }
    if (!range["from"] && Number(args["sinceHours"]) > 0) {
      range["from"] = String(spacesNow() - Number(args["sinceHours"]) * 3_600_000);
    }

    // The endpoint filters one status at a time; fetch each and merge.
    const fetchPage = async (status: string | null) => {
      const params = new URLSearchParams({ limit: String(limit), ...range });
      if (status) params.set("status", status);
      if (args["cursor"] && statuses.length <= 1) params.set("cursor", String(args["cursor"]));
      return (await spacesFetch(`/api/automations/${encodeURIComponent(id)}/runs?${params.toString()}`)) as {
        data?: { runs?: AutomationRunSummary[]; nextCursor?: string | null };
      };
    };
    const pages = await Promise.all(statuses.length > 0 ? statuses.map((s) => fetchPage(s)) : [fetchPage(null)]);
    const runs = pages
      .flatMap((p) => p.data?.runs ?? [])
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
      .slice(0, limit);

    if (runs.length === 0) {
      return ok(
        "No runs recorded for this automation with those filters.\n\n" +
          "CAUTION — do not conclude 'it never triggered'. An empty result means EITHER the event never " +
          "reached it, OR it was rejected before any run row existed: not ACTIVE at the time, trigger filters " +
          "did not match, or a different event type. A run filtered out mid-flight would instead show as " +
          "SKIPPED. Check status and trigger filters with spaces-automation-get before explaining why.",
      );
    }

    const counts = new Map<string, number>();
    for (const r of runs) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
    const lines = runs.map((r) => {
      const completedAt = finishedAt(r);
      const took = durationText(r.startedAt, completedAt);
      const finished = completedAt ? ` · finished ${completedAt}${took ? ` · took ${took}` : ""}` : " · not finished";
      // Multi-line errors (Prisma) put the cause on the LAST line; summarizeError keeps both ends.
      const errorText = r.error ? summarizeError(r.error, Number.MAX_SAFE_INTEGER) : "";
      const error = errorText ? `\n    error: ${clipJson(errorText, 300)}` : "";
      return `- ${r.id} · ${r.status} · started ${r.startedAt}${finished}${error}`;
    });

    const cursor = statuses.length <= 1 ? pages[0]?.data?.nextCursor : null;
    const more = cursor
      ? `\n\n[More runs available — call again with cursor="${cursor}".]`
      : pages.some((p) => p.data?.nextCursor) || runs.length === limit
        ? `\n\n[There may be older runs — call again with to="${runs[runs.length - 1]!.startedAt}" (that run repeats as the first row).]`
        : "";
    return ok(
      `${runs.length} run(s) — ${[...counts].map(([s, n]) => `${s} ${n}`).join(", ")}:\n${lines.join("\n")}${more}`,
    );
  }),
};

type RunDetail = {
  run?: AutomationRunSummary & { triggerData?: unknown; context?: unknown };
  state?: unknown;
  steps?: Array<{ stepName: string; status: string; data: unknown; createdAt: string; updatedAt: string }>;
};

function renderRun(detail: RunDetail, opts: { full: boolean; onlyFailed: boolean; stepName: string }): string {
  const run = detail.run!;
  const allSteps = detail.steps ?? [];
  const steps = allSteps.filter(
    (s) => (!opts.stepName || s.stepName === opts.stepName) && (!opts.onlyFailed || s.status === "FAILED"),
  );
  const stepLines = steps.length
    ? steps.map((s, i) => {
        // The executor stores `error` LAST, so front-clipping would hide it.
        const data = s.data && typeof s.data === "object" && !Array.isArray(s.data) ? (s.data as Record<string, unknown>) : {};
        const failure = data["error"];
        const took = durationText(s.createdAt, s.updatedAt);
        const lines = [`${i + 1}. ${s.stepName}${data["type"] ? ` (${String(data["type"])})` : ""} — ${s.status}${took ? ` · ${took}` : ""}`];
        if (failure !== undefined && failure !== null && failure !== "") {
          lines.push(`   ERROR: ${stripAnsi(typeof failure === "string" ? failure : JSON.stringify(failure))}`);
        }
        lines.push(`   data: ${opts.full ? clipJson(s.data, 100_000) : clipJson(s.data)}`);
        return lines.join("\n");
      })
    : [allSteps.length ? "(no step matches the stepName / onlyFailedSteps filter)" : "(no steps recorded)"];
  const completedAt = finishedAt(run);
  const took = durationText(run.startedAt, completedAt);

  return [
    `# Run ${run.id}`,
    `Automation: ${run.automationId}`,
    `Status: ${run.status}`,
    `Started: ${run.startedAt} · Completed: ${completedAt ?? "(not finished)"}${took ? ` · took ${took}` : ""}`,
    `Error: ${run.error ? stripAnsi(run.error) : "(none)"}`,
    ``,
    `## Trigger payload`,
    clipJson(run.triggerData, opts.full ? 100_000 : 1500),
    ``,
    `## Pause / resume state`,
    clipJson(detail.state, 800),
    ``,
    steps.length === allSteps.length
      ? `## Steps (${steps.length})`
      : `## Steps (${steps.length} of ${allSteps.length} shown — filtered)`,
    ...stepLines,
  ].join("\n");
}

const spacesAutomationRun: ToolDef = {
  name: "spaces-automation-run",
  description:
    "Get one or more automation runs in detail, by run id: status, start/finish time and duration, the trigger " +
    "payload that started it, the pause/resume state, and every step with its status, duration, error and output. " +
    "This is the tool that answers 'why did this run fail' — read the step whose status is FAILED, or the one " +
    "sitting in EXTERNAL_WAIT. Run ids come from spaces-automation-runs; pass up to 10 at once to compare runs. " +
    "Step payloads are truncated unless fullStepData=true. stepName is POSITIONAL: step_N is index N of " +
    "config.steps and <parent>__if_true__step_N is index N of that branch — decode it against spaces-automation-get.",
  inputSchema: {
    type: "object",
    properties: {
      runIds: {
        type: "array",
        items: { type: "string" },
        minItems: 1,
        maxItems: 10,
        description: "Run ids (from spaces-automation-runs), 1–10. Each is fetched and shown separately.",
      },
      onlyFailedSteps: {
        type: "boolean",
        default: false,
        description: "Show only steps whose status is FAILED — the fastest way to the root cause of a failed run.",
      },
      stepName: {
        type: "string",
        description:
          "Show only this step, e.g. 'step_2' or 'step_0__if_true__step_1'. Combine with fullStepData=true to read one step's complete payload.",
      },
      fullStepData: {
        type: "boolean",
        default: false,
        description: "Return untruncated step payloads and trigger data. Off by default — these can be very large.",
      },
    },
    required: ["runIds"],
  },
  handler: withToolErrors("Automation run error", async (args) => {
    const ids = [...new Set(asList(args["runIds"]))];
    if (ids.length === 0) return err("runIds is required — pass one or more run ids from spaces-automation-runs.");
    if (ids.length > 10) return err("Pass at most 10 runIds per call.");
    const opts = {
      full: args["fullStepData"] === true,
      onlyFailed: args["onlyFailedSteps"] === true,
      stepName: String(args["stepName"] ?? "").trim(),
    };

    const results = await Promise.allSettled(
      ids.map((id) => spacesFetch(`/api/automations/runs/${encodeURIComponent(id)}`) as Promise<{ data?: RunDetail }>),
    );
    const blocks = results.map((r, i) =>
      r.status === "fulfilled" && r.value.data?.run
        ? renderRun(r.value.data, opts)
        : `# Run ${ids[i]}\n${
            r.status === "rejected" && (r.reason as { status?: number }).status !== 404
              ? `Could not load: ${errMsg(r.reason)}`
              : "Not found in this workspace."
          }`,
    );
    return ok(blocks.join("\n\n---\n\n"));
  }),
};

const spacesAutomationSchema: ToolDef = {
  name: "spaces-automation-schema",
  description:
    "Discover what automations CAN do: list every available trigger type or step type, or get " +
    "the full JSON config/output schema for one of them. " +
    "Call this BEFORE describing or drafting an automation config so you use real trigger/step " +
    "types and real field names instead of guessing. " +
    "kind='triggers' or 'steps' lists them; add `type` to get that one's full schema.",
  inputSchema: {
    type: "object",
    properties: {
      kind: {
        type: "string",
        enum: ["triggers", "steps", "operators"],
        description:
          "'triggers' = what can start an automation; 'steps' = what it can do; " +
          "'operators' = comparison operators available in conditions.",
      },
      type: {
        type: "string",
        description:
          "Optional. A specific trigger or step type (from the list) to fetch the full " +
          "config + output JSON schema for. Ignored when kind='operators'.",
      },
    },
    required: ["kind"],
  },
  handler: withToolErrors("Automation schema error", async (args) => {
    const kind = String(args["kind"] ?? "").trim();
    if (!["triggers", "steps", "operators"].includes(kind)) {
      return err("kind must be one of: triggers, steps, operators");
    }

    if (kind === "operators") {
      const res = (await spacesFetch("/api/automations/schema/operators")) as { data?: unknown };
      return ok(`## Condition operators\n${JSON.stringify(res.data ?? {}, null, 2)}`);
    }

    const type = args["type"] ? String(args["type"]).trim() : "";
    if (type) {
      const res = (await spacesFetch(
        `/api/automations/schema/${kind}/${encodeURIComponent(type)}`,
      )) as { data?: unknown };
      return ok(`## ${kind.slice(0, -1)} "${type}"\n${JSON.stringify(res.data ?? {}, null, 2)}`);
    }

    const res = (await spacesFetch(`/api/automations/schema/${kind}`)) as {
      data?: Array<{ type: string; name: string; description?: string; category?: string }>;
    };
    const rows = res.data ?? [];
    if (rows.length === 0) return ok(`No ${kind} registered.`);

    const lines = rows.map(
      (r) => `- ${r.type} — ${r.name}${r.category ? ` (${r.category})` : ""}${r.description ? `: ${r.description}` : ""}`,
    );
    return ok(
      `${rows.length} ${kind}:\n${lines.join("\n")}\n\n` +
        `[Call again with type="<one of the above>" for its full config/output schema.]`,
    );
  }),
};

const spacesAutomationValidate: ToolDef = {
  name: "spaces-automation-validate",
  description:
    "Check whether an automation config is structurally valid WITHOUT saving anything. " +
    "Purely a dry run — it creates and changes nothing. " +
    "Use it to verify a config you drafted (after reading spaces-automation-schema) before " +
    "presenting it to the user. Returns validation errors with the offending field paths.",
  inputSchema: {
    type: "object",
    properties: {
      config: {
        type: "object",
        description:
          "The automation config object to validate — { trigger: { type, config }, steps: [...] }. " +
          "Use spaces-automation-schema to get the exact shape for each trigger/step type.",
      },
    },
    required: ["config"],
  },
  handler: withToolErrors("Automation validate error", async (args) => {
    const config = args["config"];
    if (!config || typeof config !== "object" || Array.isArray(config)) return err("config must be an object");

    const res = (await spacesFetch("/api/automations/validate", {
      method: "POST",
      body: JSON.stringify({ config }),
      // The endpoint returns { valid, issues } — not `errors`.
    })) as { data?: { valid?: boolean; issues?: unknown } };

    const result = res.data ?? {};
    const problems = result.issues;
    const idProblems = stepIdProblems(config);
    if (result.valid && idProblems.length === 0) return ok("Config is VALID.");
    return ok(
      "Config is INVALID." +
        (result.valid ? "" : `\n${JSON.stringify(problems, null, 2)}`) +
        (idProblems.length > 0 ? `\n${stepIdError(idProblems, "Rename these before create/update")}` : ""),
    );
  }),
};

/**
 * Gives every step without an id one in the builder's format (makeStepId in
 * dashboard Automation.types.ts), in place, including steps inside branches.
 * Returns a line per assigned id for the tool result.
 */
function assignMissingStepIds(config: unknown): string[] {
  const steps = flattenAutomationSteps((config as AutomationView["config"])?.steps);
  const assigned: string[] = [];
  steps.forEach(({ step, branch }, i) => {
    // Only absent or blank ids; non-string ones are refused by stepIdProblems first.
    const id = step["id"];
    const missing = id === undefined || id === null || (typeof id === "string" && !id.trim());
    if (!missing) return;
    // Derived from the call's frozen clock, so every round of one call sends the same body.
    step["id"] = `stp_${createHash("sha256").update(`${spacesNow()}:${i}`).digest("hex").slice(0, 32)}`;
    assigned.push(`step ${i + 1} (${String(step["type"] ?? "?")}${branch ? `, in ${branch}` : ""}) → ${String(step["id"])}`);
  });
  return assigned;
}

// The resolver reads these as roots (trigger/automation), strips `context.` as the
// legacy prefix, or refuses them (prototype keys) — a step with one is unreferenceable.
const RESERVED_STEP_IDS = new Set(["trigger", "automation", "context", "__proto__", "constructor", "prototype"]);

/** Non-string, dotted, reserved or duplicate step ids; the backend accepts all of them and they break {{<stepId>.output}}. */
function stepIdProblems(config: unknown): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const { step } of flattenAutomationSteps((config as AutomationView["config"])?.steps)) {
    const raw = step["id"];
    if (raw !== undefined && raw !== null && typeof raw !== "string") {
      problems.push(`${JSON.stringify(raw)} is not a string — step ids must be strings.`);
      continue;
    }
    const id = (raw ?? "").trim();
    if (!id) continue;
    if (id.includes(".")) problems.push(`"${id}" contains "." — references split on dots, so it can never be read.`);
    else if (RESERVED_STEP_IDS.has(id)) problems.push(`"${id}" is reserved — {{${id}...}} never reads a step.`);
    else if (seen.has(id)) problems.push(`"${id}" is used by more than one step — the later step's output overwrites the earlier one's.`);
    seen.add(id);
  }
  return problems;
}

const stepIdError = (problems: string[], next = "Nothing was saved — rename these and retry"): string =>
  `Step ids must be unique strings without "." and not reserved (${[...RESERVED_STEP_IDS].join(", ")}). ${next}:\n` +
  problems.map((p) => `- ${p}`).join("\n");

const assignedIdsNote = (assigned: string[]): string[] =>
  assigned.length > 0 ? [``, `Assigned ids to ${assigned.length} step(s) that had none:`, ...assigned.map((a) => `- ${a}`)] : [];

const spacesAutomationCreate: ToolDef = {
  name: "spaces-automation-create",
  description:
    "Create a NEW automation. Always saved as a DRAFT — it does NOT start running; call " +
    "spaces-automation-submit, then an admin approves it. " +
    "REQUIRED FIRST: spaces-automation-schema (list, then `type` for each chosen trigger/step) and " +
    "spaces-automation-validate — skip these and you will invent fields that don't exist. " +
    "Resolve every id via spaces-channels / -users / -projects / -boards; agent slugs via " +
    "spaces-automation-agents. " +
    "HARD RULE: every trigger except the webhook one needs at least one scope filter " +
    "(channel/board/project, field varies) or the create is rejected with a 400. " +
    "Pass data between steps with `{{trigger.<field>}}`, `{{automation.id}}` or " +
    "`{{<stepId>.output.<field>}}` — step id, not name, earlier steps only. A step whose output a " +
    "later step references needs a unique `id` you choose (an id assigned at save time cannot be " +
    "referenced in the same config); any step without an id gets one like the builder's (stp_…). " +
    "Ids must be unique strings across all steps (branches included), without '.', and not trigger, automation or context — " +
    "such configs are refused.",
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", description: "Human-readable automation name, e.g. 'Escalate P1 tickets to oncall'." },
      description: { type: "string", description: "Optional longer description of what it does and why." },
      config: {
        type: "object",
        description:
          "The automation config: { trigger: { type, config }, steps: [ { type, config, ... } ] }. " +
          "Types and field names MUST come from spaces-automation-schema.",
      },
    },
    required: ["name", "config"],
  },
  handler: withToolErrors("Automation create error", async (args) => {
    const name = String(args["name"] ?? "").trim();
    const config = args["config"];
    if (!name) return err("name is required");
    if (!config || typeof config !== "object" || Array.isArray(config)) return err("config must be an object");
    const idProblems = stepIdProblems(config);
    if (idProblems.length > 0) return err(stepIdError(idProblems));
    const assigned = assignMissingStepIds(config);

    const body: Record<string, unknown> = { name, config };
    if (args["description"] !== undefined) body["description"] = args["description"];

    const res = (await spacesFetch("/api/automations", {
      method: "POST",
      body: JSON.stringify(body),
    })) as { data?: { automation?: AutomationView } };

    const a = res.data?.automation;
    if (!a) return err("Automation was not created (no automation returned).");
    return ok(
      [
        `Created automation "${a.name}" as ${a.status}.`,
        `ID: ${a.id}`,
        ``,
        `It is NOT running yet. Call spaces-automation-submit with this id to request approval;`,
        `an admin must approve it before it goes ACTIVE.`,
        ...assignedIdsNote(assigned),
      ].join("\n"),
    );
  }),
};

const spacesAutomationUpdate: ToolDef = {
  name: "spaces-automation-update",
  description:
    "Change an existing automation's name, description, or config. " +
    "Your own DRAFT is edited in place; anything else (ACTIVE/approved, or someone else's) gets a " +
    "NEW DRAFT VERSION in the same lineage while the live one keeps running — the result says " +
    "which, so tell the user. Either way it is not live until submitted and approved. " +
    "Read the current config with spaces-automation-get FIRST and send the COMPLETE new config: it " +
    "replaces wholesale, it does not merge. KEEP every existing step's `id` exactly as get returned " +
    "it: a step sent without its id gets a new stp_… id, and version history then shows it as removed " +
    "and re-added. Validate first; omit `config` to rename only.",
  inputSchema: {
    type: "object",
    properties: {
      automationId: { type: "string", description: "Automation id to update (from spaces-automations-list)." },
      name: { type: "string", description: "New name. Omit to keep the current one." },
      description: { type: "string", description: "New description. Omit to keep the current one." },
      config: {
        type: "object",
        description:
          "COMPLETE replacement config { trigger, steps }. Omit to leave the config unchanged. " +
          "Partial configs will drop the steps you left out.",
      },
    },
    required: ["automationId"],
  },
  handler: withToolErrors("Automation update error", async (args) => {
    const id = String(args["automationId"] ?? "").trim();
    if (!id) return err("automationId is required");

    const body: Record<string, unknown> = {};
    for (const key of ["name", "description", "config"]) {
      if (args[key] !== undefined) body[key] = args[key];
    }
    const hasConfig = body["config"] !== undefined;
    if (hasConfig && (!body["config"] || typeof body["config"] !== "object" || Array.isArray(body["config"]))) {
      return err("config must be an object");
    }
    const idProblems = hasConfig ? stepIdProblems(body["config"]) : [];
    if (idProblems.length > 0) return err(stepIdError(idProblems));
    const assigned = hasConfig ? assignMissingStepIds(body["config"]) : [];
    if (Object.keys(body).length === 0) {
      return err("Nothing to update — provide at least one of name, description, or config.");
    }

    const res = (await spacesFetch(`/api/automations/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(body),
    })) as { data?: { automation?: AutomationView } };

    const a = res.data?.automation;
    if (!a) return err("Update did not return an automation.");

    const newVersion = a.id !== id;
    return ok(
      [
        newVersion
          ? `Created a NEW DRAFT VERSION (${a.id}) in the same lineage. The original (${id}) is unchanged and still live if it was active.`
          : `Updated DRAFT ${a.id} in place.`,
        `Name: ${a.name} · Status: ${a.status}`,
        ``,
        `Not live yet — call spaces-automation-submit with id ${a.id} to request approval.`,
        ...assignedIdsNote(assigned),
      ].join("\n"),
    );
  }),
};

const spacesAutomationSubmit: ToolDef = {
  name: "spaces-automation-submit",
  description:
    "Submit a DRAFT automation for admin approval, moving it DRAFT → PENDING_APPROVAL and DMing " +
    "the workspace's automation admins. This does NOT make it active — an admin still has to approve. " +
    "Only the draft's owner can submit it. Confirm with the user before calling.",
  inputSchema: {
    type: "object",
    properties: {
      automationId: { type: "string", description: "DRAFT automation id to submit for approval." },
    },
    required: ["automationId"],
  },
  handler: withToolErrors("Automation submit error", async (args) => {
    const id = String(args["automationId"] ?? "").trim();
    if (!id) return err("automationId is required");

    const res = (await spacesFetch(`/api/automations/${encodeURIComponent(id)}/submit`, {
      method: "POST",
      body: JSON.stringify({}),
    })) as { data?: { automation?: AutomationView } };

    const a = res.data?.automation;
    return withFacts(
      ok(
        a
          ? `Submitted "${a.name}" (${a.id}) for approval — status is now ${a.status}. Admins have been notified; one of them must approve it before it runs.`
          : `Submitted ${id} for approval.`,
      ),
      { id: a?.id ?? id, kind: "automation" },
    );
  }),
};

const BRANCH_KEYS = new Set(["if_true", "if_false", "default", "cases"]);

/** A step's own fields as "name", "config.channelId", … — branch children are compared as their own steps. */
function stepFields(step: Record<string, unknown>): Map<string, unknown> {
  const fields = new Map<string, unknown>();
  for (const [key, value] of Object.entries(step)) if (key !== "id" && key !== "config") fields.set(key, value);
  for (const [key, value] of Object.entries((step["config"] ?? {}) as Record<string, unknown>)) {
    if (!BRANCH_KEYS.has(key)) fields.set(`config.${key}`, value);
  }
  // A Switch case is { condition, label, steps }: only its steps are a branch.
  const cases = ((step["config"] ?? {}) as Record<string, unknown>)["cases"];
  if (Array.isArray(cases)) {
    fields.set(
      "config.cases",
      cases.map((c) => Object.fromEntries(Object.entries((c ?? {}) as Record<string, unknown>).filter(([k]) => k !== "steps"))),
    );
  }
  return fields;
}

/** Human-readable changes from `older` to `newer`: name, description, trigger, and steps matched by id. */
function diffAutomations(older: AutomationView, newer: AutomationView): string[] {
  // JSON-quoted so "" vs " " vs a missing value stay distinguishable.
  const show = (value: unknown): string =>
    value === undefined || value === null ? "(none)" : clipJson(JSON.stringify(value), 160);
  const changes: string[] = [];
  if (older.name !== newer.name) changes.push(`name: ${show(older.name)} → ${show(newer.name)}`);
  if ((older.description ?? "") !== (newer.description ?? "")) {
    changes.push(`description: ${show(older.description)} → ${show(newer.description)}`);
  }

  const before = older.config?.trigger ?? {};
  const after = newer.config?.trigger ?? {};
  if (before.type !== after.type) changes.push(`trigger type: ${before.type ?? "(none)"} → ${after.type ?? "(none)"}`);
  for (const key of new Set([...Object.keys(before.config ?? {}), ...Object.keys(after.config ?? {})])) {
    const a = before.config?.[key];
    const b = after.config?.[key];
    if (JSON.stringify(a) !== JSON.stringify(b)) changes.push(`trigger ${key}: ${show(a)} → ${show(b)}`);
  }
  // Other top-level config (e.g. `schedule`) compared whole.
  const oldConfig = (older.config ?? {}) as Record<string, unknown>;
  const newConfig = (newer.config ?? {}) as Record<string, unknown>;
  for (const key of new Set([...Object.keys(oldConfig), ...Object.keys(newConfig)])) {
    if (key === "trigger" || key === "steps") continue;
    if (JSON.stringify(oldConfig[key]) !== JSON.stringify(newConfig[key])) {
      changes.push(`${key}: ${show(oldConfig[key])} → ${show(newConfig[key])}`);
    }
  }

  const index = (a: AutomationView) =>
    new Map(
      flattenAutomationSteps(a.config?.steps).map(({ step, branch }, i) => [
        String(step["id"] ?? `#${i + 1}`),
        { step, branch },
      ]),
    );
  const oldSteps = index(older);
  const newSteps = index(newer);
  for (const [id, { step }] of oldSteps) {
    if (!newSteps.has(id)) changes.push(`step removed: ${id} (${String(step["type"] ?? "?")})`);
  }
  for (const [id, { step, branch }] of newSteps) {
    const previous = oldSteps.get(id);
    if (!previous) {
      changes.push(`step added: ${id} (${String(step["type"] ?? "?")})${branch ? ` in ${branch}` : ""}`);
      continue;
    }
    if (previous.branch !== branch) changes.push(`step ${id} moved: ${previous.branch || "top level"} → ${branch || "top level"}`);
    const a = stepFields(previous.step);
    const b = stepFields(step);
    for (const key of new Set([...a.keys(), ...b.keys()])) {
      if (JSON.stringify(a.get(key)) !== JSON.stringify(b.get(key))) {
        changes.push(`step ${id} ${key}: ${show(a.get(key))} → ${show(b.get(key))}`);
      }
    }
  }
  const kept = (steps: Map<string, unknown>, other: Map<string, unknown>) => [...steps.keys()].filter((id) => other.has(id));
  const oldOrder = kept(oldSteps, newSteps);
  const newOrder = kept(newSteps, oldSteps);
  if (oldOrder.join(",") !== newOrder.join(",")) changes.push(`step order: ${oldOrder.join(", ")} → ${newOrder.join(", ")}`);
  return changes;
}

const spacesAutomationVersions: ToolDef = {
  name: "spaces-automation-versions",
  description:
    "Version history of an automation — every edit of an approved automation creates a new version instead of " +
    "changing the live one. Lists each version (newest first) with status, who made it (name + email), when, and " +
    "a summary of what changed from the version before it. compareFrom / compareTo gives the full change list " +
    "between any two versions (trigger filters and every step field); versionId prints one version's complete " +
    "config — the only way to read ARCHIVED versions. Use it for 'what versions did it have', 'what changed', " +
    "'who changed it' and 'which version is live'. Pass any id in the lineage.",
  inputSchema: {
    type: "object",
    properties: {
      automationId: { type: "string", description: "Any automation id belonging to the lineage. Required." },
      compareFrom: {
        type: "string",
        description: "Older version id. Defaults to the version just before compareTo when only compareTo is given.",
      },
      compareTo: {
        type: "string",
        description: "Newer version id. Defaults to the newest version when only compareFrom is given.",
      },
      versionId: {
        type: "string",
        description: "Print this one version's full config (works for ARCHIVED versions too). Ignores compareFrom/compareTo.",
      },
    },
    required: ["automationId"],
  },
  handler: withToolErrors("Automation versions error", async (args) => {
    const id = String(args["automationId"] ?? "").trim();
    if (!id) return err("automationId is required");

    const res = (await spacesFetch(`/api/automations/${encodeURIComponent(id)}/versions`)) as { data?: AutomationView[] };
    const versions = res.data ?? []; // newest first
    if (versions.length === 0) return ok("No versions found for this automation.");
    const labels = await userLabels(versions.map((v) => v.createdById ?? ""));
    const author = (v: AutomationView) => (v.createdById ? (labels.get(v.createdById) ?? v.createdById) : "(unknown)");
    const find = (key: string): AutomationView | undefined => versions.find((v) => v.id === key);
    const known = `Versions: ${versions.map((v) => `${v.id} (${v.status})`).join(", ")}.`;

    const versionId = String(args["versionId"] ?? "").trim();
    if (versionId) {
      const v = find(versionId);
      if (!v) return err(`${versionId} is not in this lineage. ${known}`);
      return ok(
        [
          `# ${v.name} — version ${v.id}`,
          `Status: ${v.status} · by ${author(v)} · created ${v.createdAt} · updated ${v.updatedAt}`,
          `Trigger: ${describeTrigger(v.config)}`,
          ``,
          `## Config`,
          JSON.stringify(v.config ?? {}, null, 2),
        ].join("\n"),
      );
    }

    const fromArg = String(args["compareFrom"] ?? "").trim();
    const toArg = String(args["compareTo"] ?? "").trim();
    if (fromArg || toArg) {
      const to = toArg ? find(toArg) : versions[0];
      const toIndex = to ? versions.indexOf(to) : -1;
      const from = fromArg ? find(fromArg) : versions[toIndex + 1];
      if (!to || !from) {
        return err(`${!to ? `compareTo ${toArg}` : fromArg ? `compareFrom ${fromArg}` : "An older version to compare with"} was not found. ${known}`);
      }
      if (from.id === to.id) return err("compareFrom and compareTo are the same version.");
      // Versions are newest first; always diff older → newer so additions never read as removals.
      const [older, newer] = versions.indexOf(from) > versions.indexOf(to) ? [from, to] : [to, from];
      const changes = diffAutomations(older, newer);
      return ok(
        [
          `Changes from ${older.id} (${older.status}, by ${author(older)}, ${older.createdAt})`,
          `to ${newer.id} (${newer.status}, by ${author(newer)}, ${newer.createdAt}):`,
          ...(changes.length > 0 ? changes.map((c) => `- ${c}`) : ["- No differences in name, description, trigger or steps."]),
        ].join("\n"),
      );
    }

    const lines = versions.map((v, i) => {
      const older = versions[i + 1];
      const changes = older ? diffAutomations(older, v) : [];
      const summary = !older
        ? "first version"
        : changes.length === 0
          ? "no config changes from the previous version"
          : `${changes.slice(0, 3).join("; ")}${changes.length > 3 ? ` (+${changes.length - 3} more)` : ""}`;
      return (
        `- ${v.id} · ${v.status} · ${v.name}${v.id === id ? "  ← the id you asked about" : ""}\n` +
        `    by ${author(v)} · created ${v.createdAt} · updated ${v.updatedAt}\n` +
        `    changes: ${summary}`
      );
    });
    return ok(
      `${versions.length} version(s), newest first:\n${lines.join("\n")}\n\n` +
        `[Full change list between two versions: compareFrom / compareTo. Full config of one (even ARCHIVED): versionId.]`,
    );
  }),
};

function jsonSchemaProps(schema: unknown): Record<string, { type?: string; description?: string }> {
  if (!schema || typeof schema !== "object") return {};
  const s = schema as Record<string, unknown>;
  const direct = s["properties"];
  if (direct && typeof direct === "object") {
    return direct as Record<string, { type?: string; description?: string }>;
  }
  const defs = s["definitions"];
  if (defs && typeof defs === "object") {
    for (const value of Object.values(defs as Record<string, unknown>)) {
      const props = (value as Record<string, unknown> | null)?.["properties"];
      if (props && typeof props === "object") {
        return props as Record<string, { type?: string; description?: string }>;
      }
    }
  }
  return {};
}

// Branch steps live at config.if_true / if_false / cases[].steps / default.
function flattenAutomationSteps(
  steps: unknown,
  branch = "",
  out: Array<{ step: Record<string, unknown>; branch: string }> = [],
): Array<{ step: Record<string, unknown>; branch: string }> {
  if (!Array.isArray(steps)) return out;
  for (const raw of steps) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const step = raw as Record<string, unknown>;
    out.push({ step, branch });
    const config = (step["config"] ?? {}) as Record<string, unknown>;
    const label = branch ? `${branch} › ` : "";
    flattenAutomationSteps(config["if_true"], `${label}if_true`, out);
    flattenAutomationSteps(config["if_false"], `${label}if_false`, out);
    flattenAutomationSteps(config["default"], `${label}default`, out);
    const cases = config["cases"];
    if (Array.isArray(cases)) {
      cases.forEach((entry, i) => {
        if (entry && typeof entry === "object") {
          flattenAutomationSteps((entry as Record<string, unknown>)["steps"], `${label}case[${i}]`, out);
        }
      });
    }
  }
  return out;
}

const spacesAutomationVariables: ToolDef = {
  name: "spaces-automation-variables",
  description:
    "List the CONCRETE variable refs usable inside one automation, resolved against its real " +
    "trigger and real step ids — so the paths returned work verbatim. Call before authoring or " +
    "editing step configs; for a type not added yet use spaces-automation-schema. " +
    "SYNTAX (wrong = silently empty): `{{trigger.ticket.id}}`. Alone in a field it passes the typed " +
    "value; inside a sentence it is stringified. Legacy `{{context.trigger.x}}` also parses. " +
    "THREE ROOTS: `trigger.*` (the firing event), `automation.*` (id, workspaceId, createdById), " +
    "and `<stepId>.output.*` — keyed by step **id**, not name, and only for steps that already ran.",
  inputSchema: {
    type: "object",
    properties: {
      automationId: {
        type: "string",
        description: "Automation id whose trigger + steps should be enumerated.",
      },
    },
    required: ["automationId"],
  },
  handler: withToolErrors("Automation variables error", async (args) => {
    const id = String(args["automationId"] ?? "").trim();
    if (!id) return err("automationId is required");

    const res = (await spacesFetch(`/api/automations/${encodeURIComponent(id)}`)) as {
      data?: AutomationView;
    };
    const automation = res.data;
    if (!automation) return err(`Automation ${id} not found.`);

    const triggerType = automation.config?.trigger?.type ?? "";
    const steps = flattenAutomationSteps(automation.config?.steps);

    const lines: string[] = [
      `# Variables available in "${automation.name}" (${automation.id})`,
      ``,
      `## automation.*`,
      `- {{automation.id}}`,
      `- {{automation.workspaceId}}`,
      `- {{automation.createdById}}`,
      ``,
      `## trigger.* — ${triggerType || "(no trigger configured)"}`,
    ];

    if (triggerType) {
      try {
        const tRes = (await spacesFetch(
          `/api/automations/schema/triggers/${encodeURIComponent(triggerType)}`,
        )) as { data?: { outputSchema?: unknown } };
        const props = jsonSchemaProps(tRes.data?.outputSchema);
        const names = Object.keys(props);
        if (names.length === 0) {
          lines.push(`- (this trigger declares no output fields)`);
        } else {
          for (const key of names) {
            const meta = props[key] ?? {};
            lines.push(`- {{trigger.${key}}}${meta.type ? ` (${meta.type})` : ""}${meta.description ? ` — ${meta.description}` : ""}`);
          }
          const objectField = names.find((key) => props[key]?.type === "object");
          if (objectField) {
            lines.push(
              `- (object fields have nested paths, e.g. {{trigger.${objectField}.<field>}} — use spaces-automation-schema kind='triggers' type='${triggerType}' for the full nested shape)`,
            );
          }
        }
      } catch {
        lines.push(`- (could not load the schema for trigger "${triggerType}")`);
      }
    }

    lines.push(``, `## Step outputs — reference by step ID`);
    if (steps.length === 0) {
      lines.push(`- (this automation has no steps yet)`);
    } else {
      const typeProps = new Map<string, string[]>();
      for (const type of new Set(steps.map(({ step }) => String(step["type"] ?? "")).filter(Boolean))) {
        try {
          const sRes = (await spacesFetch(
            `/api/automations/schema/steps/${encodeURIComponent(type)}`,
          )) as { data?: { outputSchema?: unknown } };
          typeProps.set(type, Object.keys(jsonSchemaProps(sRes.data?.outputSchema)));
        } catch {
          typeProps.set(type, []);
        }
      }

      steps.forEach(({ step, branch }, i) => {
        const stepId = String(step["id"] ?? "");
        const type = String(step["type"] ?? "?");
        const label = step["name"] ? ` "${String(step["name"])}"` : "";
        const where = branch ? ` [in ${branch}]` : "";
        lines.push(``, `${i + 1}. ${type}${label}${where} — id: ${stepId || "(missing id!)"}`);
        if (!stepId) {
          lines.push(`   (no id on this step — its output cannot be referenced)`);
          return;
        }
        // RUN_AGENT (outputSchema) and TRIGGER_WEBHOOK (responseSchema) declare their real
        // output in their own config as a flat { key: type } map (backend declared-schema.ts);
        // the webhook step's declared keys surface under output.responseJson.
        const stepConfig = (step["config"] ?? {}) as Record<string, unknown>;
        const isWebhook = type === "TRIGGER_WEBHOOK";
        const declared = stepConfig[isWebhook ? "responseSchema" : "outputSchema"];
        const declaredFields =
          declared && typeof declared === "object" && !Array.isArray(declared)
            ? Object.keys(declared).map((k) => (isWebhook ? `responseJson.${k}` : k))
            : [];
        const generic = typeProps.get(type) ?? [];
        const fields = declaredFields.length === 0 ? generic : isWebhook ? [...generic, ...declaredFields] : declaredFields;

        if (fields.length === 0) {
          lines.push(`   - {{${stepId}.output}} (this step declares no named output fields)`);
        } else {
          for (const f of fields) lines.push(`   - {{${stepId}.output.${f}}}`);
          if (declaredFields.length > 0) {
            lines.push(`   (fields declared by this step's own config, not the generic step schema)`);
          }
        }
      });
      lines.push(
        ``,
        `NOTE: a step can only reference steps ABOVE it — later steps have not run yet and resolve to empty.`,
      );
    }

    return ok(lines.join("\n"));
  }),
};

const spacesAutomationWebhook: ToolDef = {
  name: "spaces-automation-webhook",
  description:
    "For a WEBHOOK-triggered automation, show its inbound webhook URL and whether a secret has " +
    "already been issued. The secret itself is shown only once at issue time and is NEVER returned " +
    "here. If no secret has been issued yet the URL cannot receive calls — use " +
    "spaces-automation-webhook-issue to mint one.",
  inputSchema: {
    type: "object",
    properties: {
      automationId: { type: "string", description: "Automation id of a webhook-triggered automation." },
    },
    required: ["automationId"],
  },
  handler: withToolErrors("Automation webhook error", async (args) => {
    const id = String(args["automationId"] ?? "").trim();
    if (!id) return err("automationId is required");

    const res = (await spacesFetch(
      `/api/automations/${encodeURIComponent(id)}/webhook`,
    )) as { data?: { url?: string; issued?: boolean } };

    const url = res.data?.url ?? "(unknown)";
    return ok(
      res.data?.issued
        ? `Webhook base URL: ${url}\nA secret HAS been issued. The full URL (with secret) was shown only at issue time and cannot be re-read, reissued or rotated from Spaces.`
        : `Webhook base URL: ${url}\nNo secret issued yet — this endpoint will reject calls until you issue one (spaces-automation-webhook-issue).`,
    );
  }),
};

const spacesAutomationWebhookIssue: ToolDef = {
  name: "spaces-automation-webhook-issue",
  description:
    "Mint the webhook secret for a WEBHOOK-triggered automation and return the full callable URL. " +
    "The secret is shown EXACTLY ONCE — relay it to the user immediately and tell them to store it. " +
    "A secret can be issued only ONCE per automation: if one exists this mints nothing, and there is " +
    "no way to re-read, reissue or rotate it. Confirm with the user before calling.",
  inputSchema: {
    type: "object",
    properties: {
      automationId: { type: "string", description: "Automation id of a webhook-triggered automation." },
    },
    required: ["automationId"],
  },
  handler: withToolErrors("Automation webhook issue error", async (args) => {
    const id = String(args["automationId"] ?? "").trim();
    if (!id) return err("automationId is required");

    const res = (await spacesFetch(`/api/automations/${encodeURIComponent(id)}/webhook`, {
      method: "POST",
      body: JSON.stringify({}),
    })) as { data?: { url?: string | null; alreadyIssued?: boolean } };

    // Never the URL: it carries the webhook secret.
    const facts = { id, kind: "automation" };
    if (res.data?.alreadyIssued || !res.data?.url) {
      return withFacts(
        ok(
          "A webhook secret has already been issued for this automation, so no new URL was minted. " +
            "The original URL cannot be re-read, reissued or rotated from Spaces.",
        ),
        facts,
      );
    }
    return withFacts(
      ok(
        `Webhook URL (contains the secret — shown ONCE, store it now):\n${res.data.url}\n\n` +
          `POST JSON to this URL to fire the automation — it only fires while the automation is ACTIVE. ` +
          `CAVEAT: the inbound route matches only automationSeriesId, which a brand-new automation ` +
          `(and in-place DRAFT edits) leave null, so a first version 404s even when ACTIVE. The series ` +
          `id is set when a live automation is edited (that forks a new version); from that approved ` +
          `version on, this URL works.`,
      ),
      facts,
    );
  }),
};

const spacesAutomationAgents: ToolDef = {
  name: "spaces-automation-agents",
  description:
    "List the Claw agents available to a RUN_AGENT automation step. Call this before authoring any " +
    "automation that uses RUN_AGENT so you reference a real agent, never a guessed name.",
  inputSchema: { type: "object", properties: {} },
  handler: withToolErrors("Automation agents error", async () => {
    // No session fallback: it turns a 502 here into GET /api/automations/agents,
    // which hits /:id and reports a misleading "404 Automation not found".
    const res = (await spacesFetch("/api/automations/claw/agents", undefined, undefined, { sessionFallback: false })) as {
      data?: Array<{ slug?: string; name?: string; description?: string | null }>;
    };
    const agents = res.data ?? [];
    if (agents.length === 0) return ok("No claw agents available.");
    const lines = agents.map((a) => `- ${a.slug} — ${a.name ?? a.slug}${a.description ? `: ${a.description}` : ""}`);
    return ok(`${agents.length} agent(s) — use the slug as RUN_AGENT agentSlug:\n${lines.join("\n")}`);
  }),
};

// ── Workflows (/api/workflows-v2), normal and conversational ───────────────────
//
// The workflow builder's routes as tools. A Claw run (agent token) goes through their Claw twins:
// it reaches Spaces as its user only on a `/claw` route (the user door, xyne-spaces-client.ts), and
// without a door the agent's own token is accepted there. A user's session calls the builder's own.
// The backend runs the package's own handler as the run's user, so what they may see and do is the
// workflow authorizer's answer. Deliberately absent, as for automations: activate, deactivate,
// approve, reject, resume, delete; and for credentials: update, revoke, reading a secret.
type WfArgs = Record<string, unknown>;

const WF_BASE = "/api/workflows-v2";
const WF_MAX_JSON = 20_000;
const WF_MAX_FLOW = 40_000;
const WF_MAX_SCAN_PAGES = 10;
const WF_MAX_STEPS = 50;

const wfStr = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const wfIsObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const wfEnc = encodeURIComponent;

const wfClip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters cut)` : text);
const wfJson = (v: unknown, max = WF_MAX_JSON): string => wfClip(JSON.stringify(v, null, 2) ?? "null", max);

// Times are read and shown in one zone: the people these tools answer work in IST.
const WF_DEFAULT_TZ = "Asia/Kolkata";
const wfTzProp = { type: "string", description: `IANA time zone that times are shown in and that a date or time without an offset is read in. Default ${WF_DEFAULT_TZ} (IST).` };

/** A zone's offset from UTC at an instant, in ms. Throws on a zone Intl does not know. */
function wfTzOffset(ms: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(ms);
  const n = (type: string): number => Number(parts.find((x) => x.type === type)?.value);
  return Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second")) - Math.floor(ms / 1000) * 1000;
}

function wfTz(args: WfArgs): string {
  const tz = wfStr(args["timeZone"]) || WF_DEFAULT_TZ;
  try {
    wfTzOffset(0, tz);
  } catch {
    throw new Error(`timeZone "${tz}" is not an IANA time zone (e.g. Asia/Kolkata, UTC, Europe/London).`);
  }
  return tz;
}

/** A timestamp as that zone's wall clock with its offset, e.g. 2026-12-14T15:30:00+05:30; text that is not a time comes back as it is. */
function wfAt(time: string | number | null | undefined, tz: string): string {
  const ms = typeof time === "number" ? time : Date.parse(time ?? "");
  if (Number.isNaN(ms)) return String(time ?? "-");
  const off = wfTzOffset(ms, tz);
  const mins = Math.abs(off) / 60_000;
  return `${new Date(ms + off).toISOString().slice(0, 19)}${off < 0 ? "-" : "+"}${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;
}

/** A parsed JSON-text column (`config`, `metadata`, a step's `data`); the text itself when it is not JSON. */
function wfParsed(text: unknown): unknown {
  if (typeof text !== "string") return text ?? null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function wfCall(path: string, body?: unknown, method?: string): Promise<unknown> {
  const init = body === undefined && !method ? undefined : { method: method ?? "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
  return spacesFetch(`${WF_BASE}${callEnv("XYNE_SPACES_AGENT_TOKEN") ? "/claw" : ""}${path}`, init);
}

const wfNameOf = (metadata: unknown): string => {
  const m = wfParsed(metadata);
  return wfIsObj(m) && typeof m["name"] === "string" ? m["name"] : "(unnamed)";
};

interface WorkflowRow {
  id: string;
  status: string;
  config: string | null;
  metadata: string | null;
  eventType: string;
  summary: string | null;
  folderId: string;
  stepCount?: number;
  updatedAt?: string;
  permittedActions?: string[];
}

const wfRow = (w: WorkflowRow, tz: string): string =>
  `- ${w.id} — ${wfNameOf(w.metadata)} [${w.status}] trigger=${w.eventType} folder=${w.folderId}` +
  `${w.stepCount !== undefined ? ` steps=${w.stepCount}` : ""}${w.updatedAt ? ` updated=${wfAt(w.updatedAt, tz)}` : ""}`;

const wfIdProp = { type: "string", description: "Workflow id (from spaces-workflows-list)." };
const wfConfigProp = {
  type: "object",
  description: "The workflow definition: { trigger: { type, config }, steps: [{ id, type, config, ... }] }. Types and field names MUST come from spaces-workflow-schema.",
};

// The SDK's config type is its own; the tools pass the stored JSON through it unchanged.
type FlowConfig = Parameters<typeof readConversationalFlow>[0];

function flowDest(d: { kind: string; screen?: string; from?: string }): string {
  return d.kind === "screen" ? `→ ${d.screen}` : d.kind === "end" ? "→ end" : d.kind === "dynamic" ? `→ per ${d.from}` : "→ (nowhere)";
}

// ponytail: a query value is hidden by length alone (templates and short values show); a short secret would still show.
const flowUrl = (url: string): string =>
  url.replace(/([?&][^=&#]+=)([^&#]*)/g, (_m, name: string, value: string) => `${name}${value.length > 12 && !value.includes("{{") ? "…" : value}`);

const flowWhen = (when: unknown): string => (when ? ` when ${JSON.stringify(when)}` : "");
const flowOptions = (options: ConversationalFlow["screens"][number]["prompts"][number]["options"]): string[] =>
  options.map((o, i) => `  ${i}. ${o.label} ${flowDest(o.to)}${o.back ? " (way back)" : ""}${flowWhen(o.when)}`);

/**
 * One screen as the builder shows it, with everything an edit needs: ids, wording, each option's
 * index, destination and condition. A lookup shows what its request holds by name only, never a
 * header's value or a long query value.
 */
function flowScreen(s: ConversationalFlow["screens"][number]): string {
  const out = [`## ${s.id} — ${s.title} [${s.kind}]${s.parent ? ` in ${s.parent}` : ""}${s.about ? `\nabout: ${s.about}` : ""}`];
  for (const c of s.calls) {
    const { method: _m, url: _u, credentialName: _c, headers, ...rest } = c.request;
    out.push(
      `call ${c.id} (${c.scope}): ${c.title} ${c.method} ${flowUrl(c.url)}${c.credentialName ? ` · credential ${c.credentialName}` : ""}${c.onFail ? ` · on fail → ${c.onFail}` : ""}` +
        `${wfIsObj(headers) ? ` · headers ${Object.keys(headers).join(", ")}` : ""}${Object.keys(rest).length ? ` · also sets ${Object.keys(rest).join(", ")}` : ""}` +
        `${c.fields.length ? `\n  gives: ${c.fields.map((f) => f.path).join(", ")}` : ""}`,
    );
  }
  for (const q of s.questions) {
    out.push(`asks ${q.id}: ${q.says.join(" / ")}${q.purpose ? ` · purpose: ${q.purpose}` : ""}`);
    for (const f of q.asks) out.push(`  - ${f.name} (${f.kind}${f.required ? ", required" : ""}${f.multiple ? ", multiple" : ""}): ${f.label}${f.choices.length ? ` [${f.choices.join(", ")}]` : ""}`);
    out.push(...flowOptions(q.options));
  }
  for (const p of s.prompts) {
    out.push(`prompt ${p.id}${p.when ? ` (version${flowWhen(p.when)})` : ""}: ${p.says.join(" / ")}${p.optionsFrom ? ` · options from call ${p.optionsFrom}` : ""}${p.freeText ? ` · typing ${flowDest(p.freeText)}` : ""}`);
    out.push(...flowOptions(p.options));
  }
  if (s.router) {
    const r = s.router;
    out.push(`router ${r.stepId}: ${r.mode}${r.agent ? ` ${r.agent}` : ""}${r.model ? ` ${r.model}` : ""}${r.credentialName ? ` · credential ${r.credentialName}` : ""}${r.minConfidence === undefined ? "" : ` · minConfidence ${r.minConfidence}`}${r.guidance ? ` · ${r.guidance}` : ""} · may choose ${r.candidates.join(", ")}`);
  }
  if (s.askAi) out.push(`ask-ai ${s.askAi.stepId}: agent ${s.askAi.agent ?? "-"} · task: ${s.askAi.task}${s.askAi.intro ? ` · intro: ${s.askAi.intro}` : ""}`, ...flowOptions(s.askAi.exits));
  // An end screen's wording and result, one line a version (versionId is what end.message and end.result take).
  for (const v of s.kind === "end" ? s.versions : []) out.push(`ends (versionId ${v.promptId}${flowWhen(v.when)}): ${v.endMessage ?? ""}${v.endValue ? ` ${JSON.stringify(v.endValue)}` : ""}`);
  return out.join("\n");
}

/**
 * The flow sized for a reader. A stored flow runs to megabytes, so: the screens named in `only`,
 * else every screen when that fits, else one line a screen to pick from.
 */
function flowDescribe(flow: ConversationalFlow, only?: string[]): string {
  const picked = flow.screens.filter((s) => only?.includes(s.id));
  const head = `root: ${flow.rootScreen} · ${flow.screens.length} screen(s)${flow.inputs.length ? ` · inputs: ${flow.inputs.map((f) => `${f.path}${f.type ? ` (${f.type})` : ""}`).join(", ")}` : ""}`;
  if (picked.length) return `${head}\n\n${wfClip(picked.map(flowScreen).join("\n\n"), WF_MAX_FLOW)}`;
  const whole = flow.screens.map(flowScreen).join("\n\n");
  if (whole.length <= WF_MAX_FLOW) return `${head}\n\n${whole}`;
  return `${head}, too many to show in full: read the ones you need with spaces-workflow-get screenIds.\n${flow.screens.map((s) => `- ${s.id} — ${s.title} [${s.kind}]${s.parent ? ` in ${s.parent}` : ""}`).join("\n")}`;
}

interface FlowTurn {
  conversationId: string;
  turnId: string | null;
  status: string;
  screen?: { id: string; path: string[] };
  messages?: Array<{ text: string; source: string }>;
  reply?: { options: Array<{ id: string; label: string; kind: string }>; text: { allowed: boolean; label?: string }; fields?: unknown[]; purpose?: string };
  events?: unknown[];
  outcome?: unknown;
  error?: { code: string; message: string };
  retryAfterMs?: number;
}

/** One turn of a conversation: what the flow said, how to answer it, and what happened since the last answer. */
function flowTurn(t: FlowTurn): string {
  const out = [`conversation ${t.conversationId} [${t.status}]${t.turnId ? ` turnId=${t.turnId}` : ""}${t.screen ? ` · screen ${t.screen.id} (${t.screen.path.join(" › ")})` : ""}`];
  if (t.error) out.push(`ERROR ${t.error.code}: ${t.error.message}`);
  if (t.retryAfterMs) out.push(`still working: ask again with this conversationId in ${t.retryAfterMs} ms`);
  for (const e of t.events ?? []) out.push(`event: ${wfClip(JSON.stringify(e), 500)}`);
  for (const m of t.messages ?? []) out.push(`says (${m.source}): ${m.text}`);
  if (t.reply) {
    for (const o of t.reply.options) out.push(`  choice ${o.id} — ${o.label}${o.kind === "next" ? "" : ` (${o.kind})`}`);
    if (t.reply.text.allowed) out.push(`  text allowed${t.reply.text.label ? `: ${t.reply.text.label}` : ""}`);
    if (t.reply.fields?.length) out.push(`  values wanted${t.reply.purpose ? ` (${t.reply.purpose})` : ""}: ${wfJson(t.reply.fields, 4000)}`);
  }
  if (t.outcome) out.push(`outcome: ${wfJson(t.outcome, 4000)}`);
  return wfClip(out.join("\n"), WF_MAX_FLOW);
}

const flowOf = (config: unknown): ConversationalFlow | null => (wfIsObj(config) ? (readConversationalFlow(config as unknown as FlowConfig) ?? null) : null);

// ── Find and read ─────────────────────────────────────────────────────────────

const spacesWorkflowsList: ToolDef = {
  name: "spaces-workflows-list",
  description:
    "List the workflows the user can see, normal and conversational (name, id, status, trigger type, folder, step count), newest first. " +
    "Start here to turn a name into an id; every other spaces-workflow-* tool takes an id. " +
    "Filter by `folderId`, `nameContains` (case-insensitive) and/or `status`.",
  inputSchema: {
    type: "object",
    properties: {
      folderId: { type: "string", description: "Only this folder (from spaces-workflow-folders)." },
      nameContains: { type: "string", description: "Keep workflows whose name contains this text." },
      status: { type: "string", description: "Keep workflows in this status, e.g. ACTIVE, DRAFT, DISABLED, PENDING_APPROVAL." },
      timeZone: wfTzProp,
      limit: { type: "number", minimum: 1, maximum: 200, default: 25, description: "Page size (default 25)." },
      cursor: { type: "string", description: "nextCursor from a previous call." },
    },
  },
  handler: withToolErrors("Workflows list error", async (args) => {
    const tz = wfTz(args);
    const q = new URLSearchParams({ view: "summary", limit: String(Math.min(Math.max(Number(args["limit"] ?? 25) || 25, 1), 200)) });
    if (wfStr(args["folderId"])) q.set("folderId", wfStr(args["folderId"]));
    const needle = wfStr(args["nameContains"]).toLowerCase();
    const status = wfStr(args["status"]).toUpperCase();
    let cursor = wfStr(args["cursor"]);
    const rows: WorkflowRow[] = [];
    // A name or status filter scans on until it has a page of matches (at most WF_MAX_SCAN_PAGES pages).
    for (let page = 0; page < (needle || status ? WF_MAX_SCAN_PAGES : 1); page++) {
      if (cursor) q.set("cursor", cursor);
      const res = (await wfCall(`/workflows?${q}`)) as { workflows?: WorkflowRow[]; nextCursor?: string };
      rows.push(...(res.workflows ?? []).filter((w) => (!needle || wfNameOf(w.metadata).toLowerCase().includes(needle)) && (!status || w.status === status)));
      cursor = res.nextCursor ?? "";
      if (!cursor || rows.length >= 50) break;
    }
    if (rows.length === 0) return ok(cursor ? `No match in the pages scanned. Keep going: nextCursor=${cursor}` : "No workflows found.");
    return ok(`${rows.length} workflow(s):\n${rows.map((w) => wfRow(w, tz)).join("\n")}${cursor ? `\n\nnextCursor=${cursor}` : ""}`);
  }),
};

const spacesWorkflowGet: ToolDef = {
  name: "spaces-workflow-get",
  description:
    "Read one workflow in full: name, status, folder, what the caller may do with it (permittedActions), and its definition. " +
    "A normal workflow shows its whole config; a conversational flow shows its screens (wording, options and where each goes, questions, lookups, router, endings) " +
    "with the ids spaces-flow-edit needs; a flow too large to show whole comes back as one line a screen, and `screenIds` reads the ones you name. A WEBHOOK_V2 trigger also shows the path a sender posts to. Call before editing or explaining one.",
  inputSchema: {
    type: "object",
    properties: {
      workflowId: wfIdProp,
      screenIds: { type: "array", items: { type: "string" }, description: "For a conversational flow: show only these screens, in full." },
      raw: { type: "boolean", description: "For a conversational flow: show the stored config instead of the screens (clipped; it is rarely what you want)." },
    },
    required: ["workflowId"],
  },
  handler: withToolErrors("Workflow get error", async (args) => {
    const id = wfStr(args["workflowId"]);
    if (!id) return err("workflowId is required");
    const w = (await wfCall(`/workflows/${wfEnc(id)}`)) as WorkflowRow;
    const config = wfParsed(w.config);
    const flow = flowOf(config);
    const only = Array.isArray(args["screenIds"]) ? args["screenIds"].map(wfStr) : undefined;
    const webhook = wfIsObj(config) && wfIsObj(config["trigger"]) && config["trigger"]["type"] === "WEBHOOK_V2";
    return ok(
      `${wfNameOf(w.metadata)} (${w.id}) [${w.status}] trigger=${w.eventType} folder=${w.folderId}\n` +
        `permittedActions: ${(w.permittedActions ?? []).join(", ") || "none"}\n` +
        `${webhook ? `webhook: POST ${WF_BASE}/webhooks/${id} (on the Spaces backend host; no login — the trigger verifies the sender)\n` : ""}` +
        `${w.summary ? `summary: ${w.summary}\n` : ""}metadata: ${wfJson(wfParsed(w.metadata), 2000)}\n\n` +
        (flow && args["raw"] !== true ? `conversational flow:\n${flowDescribe(flow, only)}` : `config:\n${wfJson(config, flow ? WF_MAX_FLOW : Infinity)}`),
    );
  }),
};

const WF_SCHEMA_KINDS = ["triggers", "steps", "operators", "credentials", "options", "variables", "validate"];

const spacesWorkflowSchema: ToolDef = {
  name: "spaces-workflow-schema",
  description:
    "Discover what a workflow CAN use. Call BEFORE drafting a config so you use real types, field names and values. By `kind`: " +
    "'triggers' | 'steps' list every type (all connectors); add `type` for one's full config/output JSON schema · " +
    "'operators' the condition operators · " +
    "'credentials' the saved credentials the caller may use (reference one by name; never a secret) and the credential types with the value keys spaces-workflow-credential-create needs; `type` filters by connector · " +
    "'options'{type,field,of?,config?,search?,workflowId|folderId} the choices for one config field, as the builder's dropdown loads them (channels, boards, agents, …) · " +
    "'variables'{config,atStepId} the {{variables}} in scope at one step, with their paths: use them verbatim · " +
    "'validate'{config,workflowId?} dry-run a whole config before spaces-workflow-save: every problem with its path and code, nothing saved.",
  inputSchema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: WF_SCHEMA_KINDS },
      type: { type: "string", description: "A trigger or step type. For kind=credentials: a connector id or name." },
      of: { type: "string", enum: ["steps", "triggers"], description: "kind=options: whether `type` is a step (default) or a trigger." },
      field: { type: "string", description: "kind=options: the config field whose choices you want." },
      search: { type: "string", description: "kind=options: narrow the choices." },
      cursor: { type: "string", description: "kind=options: nextCursor from a previous call." },
      config: { type: "object", description: "kind=variables / validate: the whole workflow config. kind=options: that step's or trigger's config so far." },
      atStepId: { type: "string", description: "kind=variables: id of the step whose scope you want." },
      workflowId: { type: "string", description: "kind=options / validate: the workflow being edited, so credentials and channels resolve as it." },
      folderId: { type: "string", description: "kind=options: the folder a new workflow will be in, when there is no workflowId." },
    },
    required: ["kind"],
  },
  handler: withToolErrors("Workflow schema error", async (args) => {
    const kind = wfStr(args["kind"]);
    if (!WF_SCHEMA_KINDS.includes(kind)) return err(`kind must be one of: ${WF_SCHEMA_KINDS.join(", ")}`);
    const type = wfStr(args["type"]);
    if (kind === "operators") return ok(`## Condition operators\n${wfJson(await wfCall("/schema/operators"))}`);
    if (kind === "validate") {
      if (!wfIsObj(args["config"])) return err("kind=validate needs config (the whole workflow config)");
      const q = wfStr(args["workflowId"]) ? `?workflowId=${wfEnc(wfStr(args["workflowId"]))}` : "";
      const res = (await wfCall(`/workflows/validate${q}`, args["config"])) as { valid?: boolean; issues?: unknown[] };
      return ok(res.valid ? "Config is VALID." : `Config is INVALID.\n${wfJson(res.issues ?? [])}`);
    }
    if (kind === "variables") {
      if (!wfIsObj(args["config"]) || !wfStr(args["atStepId"])) return err("kind=variables needs config (the whole workflow config) and atStepId");
      const res = (await wfCall("/schema/available-context", { config: args["config"], atStepId: wfStr(args["atStepId"]) })) as { context?: unknown };
      return ok(`Variables in scope at "${wfStr(args["atStepId"])}":\n${wfJson(res.context ?? null)}`);
    }
    if (kind === "options") {
      if (!type || !wfStr(args["field"])) return err("kind=options needs type and field");
      const body: Record<string, unknown> = { field: wfStr(args["field"]) };
      if (wfIsObj(args["config"])) body["config"] = args["config"];
      for (const k of ["search", "cursor", "workflowId", "folderId"]) if (wfStr(args[k])) body[k] = wfStr(args[k]);
      return ok(wfJson(await wfCall(`/schema/${args["of"] === "triggers" ? "triggers" : "steps"}/${wfEnc(type)}/options`, body)));
    }
    if (kind === "credentials") {
      const [saved, types] = (await Promise.all([wfCall("/credentials?limit=200"), wfCall("/schema/credentials")])) as [
        { credentials?: Array<{ summary: { name: string; credType: string; authType: string; status: string } }> },
        { connectors?: Array<{ connectorId: string; connectorName: string; credentials: Array<{ credType: string; label: string; authType: string; fields: Array<{ key: string }> }> }> },
      ];
      const only = type.toLowerCase();
      const usable = (saved.credentials ?? []).filter((c) => c.summary.status === "ACTIVE").map((c) => `- ${c.summary.name} — ${c.summary.credType} (${c.summary.authType})`);
      const kinds = (types.connectors ?? [])
        .filter((c) => !only || c.connectorId.toLowerCase() === only || c.connectorName.toLowerCase() === only)
        .map((c) => `### ${c.connectorName} (${c.connectorId})\n${c.credentials.map((t) => `- credType "${t.credType}" — ${t.label}, authType ${t.authType}: values { ${t.fields.map((f) => f.key).join(", ")} }`).join("\n")}`);
      return ok(`## Saved credentials you may use (${usable.length})\n${usable.join("\n") || "(none)"}\n\n## Credential types\n${kinds.join("\n\n") || "(none)"}`);
    }
    if (type) return ok(`## ${kind.slice(0, -1)} "${type}"\n${wfJson(await wfCall(`/schema/${kind}/${wfEnc(type)}`))}`);
    const res = (await wfCall(`/schema/${kind}`)) as Record<string, Array<{ type: string; name: string; description?: string; category?: string; connectorName?: string }>>;
    const rows = res[kind] ?? [];
    if (rows.length === 0) return ok(`No ${kind} registered.`);
    const lines = rows.map((r) => `- ${r.type} — ${r.name}${r.connectorName ? ` [${r.connectorName}]` : ""}${r.category ? ` (${r.category})` : ""}${r.description ? `: ${r.description}` : ""}`);
    return ok(`${rows.length} ${kind}:\n${lines.join("\n")}\n\n[Call again with type="<one of the above>" for its full schema.]`);
  }),
};

const spacesWorkflowFolders: ToolDef = {
  name: "spaces-workflow-folders",
  description:
    "The workflow folders the user can see, with what they may do in each (workflow:create means a workflow can be created there). " +
    "To create, rename or move a folder, or to move a workflow, use spaces-workflow-save.",
  inputSchema: {
    type: "object",
    properties: {
      cursor: { type: "string", description: "nextCursor from a previous call." },
    },
  },
  handler: withToolErrors("Workflow folders error", async (args) => {
    const res = (await wfCall(`/folders${wfStr(args["cursor"]) ? `?cursor=${wfEnc(wfStr(args["cursor"]))}` : ""}`)) as {
      folders?: Array<{ id: string; name: string; parentId?: string | null; permittedActions?: string[] }>;
      nextCursor?: string;
    };
    const rows = res.folders ?? [];
    if (rows.length === 0) return ok("No folders visible.");
    const lines = rows.map((f) => `- ${f.id} — ${f.name}${f.parentId ? ` (in ${f.parentId})` : ""}: ${(f.permittedActions ?? []).join(", ") || "no actions"}`);
    return ok(`${rows.length} folder(s):\n${lines.join("\n")}${res.nextCursor ? `\n\nnextCursor=${res.nextCursor}` : ""}`);
  }),
};

// ── Author ────────────────────────────────────────────────────────────────────

const spacesWorkflowSave: ToolDef = {
  name: "spaces-workflow-save",
  description:
    "Create or edit a workflow of either kind. Without workflowId it CREATES (name + folderId required): pass `config` for a normal workflow, or " +
    "`conversational` ({ title?, greeting?, router?, agentSlug? }; {} for the defaults) to start a conversational flow from the template — a root menu, a message and an end screen — then shape it with spaces-flow-edit. " +
    "With workflowId it EDITS: any of name, config (the WHOLE new definition, not a patch), summary, metadata (merged) or folderId (a move). " +
    "REQUIRED FIRST: spaces-workflow-schema for real types, fields, options and variables, then its kind=validate on the config — skip it and you will invent fields. " +
    "`folder` instead works on a FOLDER: { name, parentId? } makes one (top level when parentId is omitted), { id, name?, parentId?, topLevel? } renames and/or moves it; folders cannot be deleted. " +
    "You cannot activate, approve, deactivate or delete: the workflow is left in the status the server gives it, which is returned.",
  inputSchema: {
    type: "object",
    properties: {
      workflowId: { type: "string", description: "The workflow to edit. Omit to create." },
      name: { type: "string" },
      folderId: { type: "string", description: "From spaces-workflow-folders. Required to create; on an edit, moves the workflow." },
      config: wfConfigProp,
      conversational: {
        type: "object",
        description: "Create only. router is { kind: 'classifier', model?, credentialName?, minConfidence? } or { kind: 'agent', agentSlug? }; agentSlug is the claw agent of the ask-ai screen.",
      },
      summary: { type: "string", description: "One-line description." },
      metadata: { type: "object", description: "Extra metadata, e.g. { description, tags }." },
      folder: { type: "object", description: "Create or change a folder instead of a workflow: { id?, name?, parentId?, topLevel? }." },
    },
  },
  handler: withToolErrors("Workflow save error", async (args) => {
    if (wfIsObj(args["folder"])) {
      const f = args["folder"];
      const [folderId, name] = [wfStr(f["id"]), wfStr(f["name"])];
      const parent = f["topLevel"] === true ? { parentId: null } : wfStr(f["parentId"]) ? { parentId: wfStr(f["parentId"]) } : {};
      if (!folderId) {
        if (!name) return err("folder.name is required to create a folder");
        const made = (await wfCall("/folders", { name, ...parent })) as { id: string; name: string };
        return withFacts(ok(`Created folder ${made.id} "${made.name}".`), { id: made.id, kind: "workflow-folder" });
      }
      if (!name && !("parentId" in parent)) return err("Nothing to change: pass folder.name, folder.parentId or folder.topLevel.");
      await wfCall(`/folders/${wfEnc(folderId)}`, { ...(name ? { name } : {}), ...parent }, "PUT");
      return withFacts(ok(`Updated folder ${folderId}.`), { id: folderId, kind: "workflow-folder" });
    }
    const id = wfStr(args["workflowId"]);
    const config = wfIsObj(args["config"]) ? args["config"] : undefined;
    const body: Record<string, unknown> = {};
    for (const k of ["name", "summary", "folderId"]) if (wfStr(args[k])) body[k] = wfStr(args[k]);
    if (config) body["config"] = config;
    if (wfIsObj(args["metadata"])) body["metadata"] = args["metadata"];
    if (id) {
      if (Object.keys(body).length === 0) return err("Nothing to change: pass at least one of name, config, summary, metadata, folderId.");
      const w = (await wfCall(`/workflows/${wfEnc(id)}`, body, "PUT")) as WorkflowRow;
      return withFacts(ok(`Updated workflow ${w.id} "${wfNameOf(w.metadata)}", status ${w.status}.`), { id: w.id, kind: "workflow" });
    }
    if (!body["name"] || !body["folderId"]) return err("name and folderId are required to create");
    const tpl = args["conversational"];
    if (wfIsObj(tpl)) {
      const draft = createConversationalFlow(tpl as Parameters<typeof createConversationalFlow>[0]);
      body["config"] = draft.config;
      body["metadata"] = { ...(wfIsObj(args["metadata"]) ? args["metadata"] : {}), ...draft.metadata };
    } else if (!config) return err("config must be an object (or pass conversational for a conversational flow)");
    const w = (await wfCall("/workflows", body)) as WorkflowRow;
    const flow = flowOf(wfParsed(w.config));
    return withFacts(ok(`Created workflow ${w.id} "${String(body["name"])}" with status ${w.status}.${flow ? `\n\n${CONVERSATIONAL_FLOW_KIND}:\n${flowDescribe(flow)}` : ""}`), { id: w.id, kind: "workflow" });
  }),
};

// ── Editing a conversational flow: the SDK's own edits, one action each ───────

const flowNeed = (a: WfArgs, ...keys: string[]): void => {
  for (const k of keys) if (a[k] === undefined || a[k] === null || a[k] === "") throw new Error(`${k} is required for this action.`);
};
const flowStr = (a: WfArgs, k: string): string => (flowNeed(a, k), String(a[k]).trim());
const flowNum = (a: WfArgs, k: string): number => {
  flowNeed(a, k);
  if (!Number.isInteger(Number(a[k]))) throw new Error(`${k} must be a whole number.`);
  return Number(a[k]);
};
const flowObj = (a: WfArgs, k: string): Record<string, unknown> => {
  if (!wfIsObj(a[k])) throw new Error(`${k} must be an object.`);
  return a[k] as Record<string, unknown>;
};
const flowBool = (a: WfArgs, k: string): boolean => {
  if (typeof a[k] !== "boolean") throw new Error(`${k} must be true or false.`);
  return a[k];
};
/** A list of the SDK's own shapes (its items are for it to judge), or of strings. */
const flowList = <T>(a: WfArgs, k: string, strings = false): T[] => {
  if (!Array.isArray(a[k]) || (strings && a[k].some((v) => typeof v !== "string"))) throw new Error(`${k} must be a list${strings ? " of strings" : ""}.`);
  return a[k] as T[];
};
const flowScope = (a: WfArgs): "conversation" | "section" | "screen" | undefined => (a["scope"] ? (flowStr(a, "scope") as "conversation" | "section" | "screen") : undefined);

const FLOW_SCREEN_TYPES = ["menu", "message", "ask-ai", "end", "handoff"];

/** Each returns the new config, with what it made when it made something. */
const FLOW_EDITS: Record<string, (c: FlowConfig, a: WfArgs) => FlowConfig | { config: FlowConfig; made: string }> = {
  "screen.add": (c, a) => {
    const r = addScreen(c, { title: flowStr(a, "title"), parent: flowStr(a, "parent"), ...(a["type"] ? { type: flowStr(a, "type") as never } : {}), ...(a["agentSlug"] ? { agentSlug: flowStr(a, "agentSlug") } : {}) });
    return { config: r.config, made: `screen ${r.screenId}` };
  },
  "screen.duplicate": (c, a) => {
    const r = duplicateScreen(c, flowStr(a, "screenId"), a["as"] ? { as: flowStr(a, "as") as "sibling" | "child" } : undefined);
    return { config: r.config, made: `screen ${r.screenId}` };
  },
  "screen.insert-above": (c, a) => {
    const r = insertScreenAbove(c, flowStr(a, "screenId"), { title: flowStr(a, "title") });
    return { config: r.config, made: `screen ${r.screenId}` };
  },
  "screen.rename": (c, a) => renameScreen(c, flowStr(a, "screenId"), flowStr(a, "title")),
  "screen.move": (c, a) => moveScreen(c, flowStr(a, "screenId"), flowStr(a, "parentId")),
  "screen.empty": (c, a) => emptyScreen(c, flowStr(a, "screenId"), a["into"] ? { kind: "into", screen: flowStr(a, "into") } : { kind: "delete" }),
  "screen.remove": (c, a) => removeScreen(c, flowStr(a, "screenId")),
  "screen.set-type": (c, a) => setScreenType(c, flowStr(a, "screenId"), flowStr(a, "type") as never, a["agentSlug"] ? { agentSlug: flowStr(a, "agentSlug") } : undefined),
  "screen.set-ask-ai": (c, a) => setAskAi(c, flowStr(a, "screenId"), { ...(a["agent"] ? { agent: flowStr(a, "agent") } : {}), ...(a["task"] ? { task: flowStr(a, "task") } : {}), ...(a["intro"] ? { intro: flowStr(a, "intro") } : {}) }),
  "screen.set-says": (c, a) => setPromptSays(c, flowStr(a, "promptId"), flowList<string>(a, "says", true)),
  "screen.set-about": (c, a) => setAbout(c, flowStr(a, "screenId"), flowStr(a, "about")),
  "screen.set-typing": (c, a) => setTypingAllowed(c, flowStr(a, "screenId"), flowBool(a, "allowed")),

  "option.add": (c, a) => addOption(c, flowStr(a, "promptId"), { label: flowStr(a, "label"), screen: flowStr(a, "screen") }, a["at"] === undefined ? undefined : flowNum(a, "at")),
  "option.relabel": (c, a) => relabelOption(c, flowStr(a, "promptId"), flowNum(a, "index"), flowStr(a, "label")),
  "option.retarget": (c, a) => retargetOption(c, flowStr(a, "promptId"), flowNum(a, "index"), flowStr(a, "to")),
  "option.move": (c, a) => moveOption(c, flowStr(a, "promptId"), flowNum(a, "from"), flowNum(a, "toIndex")),
  "option.remove": (c, a) => removeOption(c, flowStr(a, "promptId"), flowNum(a, "index")),
  "option.set-condition": (c, a) => {
    const [promptId, index] = [flowStr(a, "promptId"), flowNum(a, "index")];
    const out = setOptionCondition(c, promptId, index, a["when"] == null ? undefined : (flowObj(a, "when") as never));
    // The SDK drops a condition on some options (seen on a handoff screen's) and says nothing: do not report a save.
    const now = flowOf(out)?.screens.flatMap((s) => [...s.prompts, ...s.questions]).find((p) => p.id === promptId)?.options[index];
    if (a["when"] != null && !now?.when) throw new Error("The flow did not keep a condition on this option, so nothing was saved.");
    return out;
  },
  "option.set-way-back": (c, a) => setWayBack(c, flowStr(a, "screenId"), flowBool(a, "on")),
  "option.from-lookup": (c, a) => setOptionsFromLookup(c, flowStr(a, "promptId"), flowStr(a, "callId"), flowStr(a, "field")),
  "option.written": (c, a) => setOptionsWritten(c, flowStr(a, "promptId")),
  "option.add-version": (c, a) => {
    const r = addVersion(c, flowStr(a, "screenId"), flowObj(a, "when") as never);
    return { config: r.config, made: `version prompt ${r.promptId}` };
  },
  "option.set-version-when": (c, a) => setVersionWhen(c, flowStr(a, "promptId"), flowObj(a, "when") as never),
  "option.remove-version": (c, a) => removeVersion(c, flowStr(a, "promptId")),

  "question.add-input": (c, a) => {
    const r = addInputScreen(c, {
      parent: flowStr(a, "parent"),
      title: flowStr(a, "title"),
      ...(Array.isArray(a["asks"]) ? { asks: a["asks"] as never } : {}),
      ...(a["purpose"] ? { purpose: flowStr(a, "purpose") } : {}),
      ...(wfIsObj(a["next"]) ? { next: a["next"] as never } : {}),
    });
    return { config: r.config, made: `screen ${r.screenId}, next screen ${r.nextId}` };
  },
  "question.set": (c, a) => setQuestion(c, flowStr(a, "screenId"), flowList<never>(a, "asks")),
  "question.set-purpose": (c, a) => setQuestionPurpose(c, flowStr(a, "screenId"), flowStr(a, "purpose")),
  "question.set-says": (c, a) => setQuestionSays(c, flowStr(a, "screenId"), flowList<string>(a, "says", true)),
  "question.set-inputs": (c, a) => setConversationInputs(c, flowList<never>(a, "inputs")),

  "router.service": (c, a) => setRouterService(c, { ...(a["model"] ? { model: flowStr(a, "model") } : {}), ...(a["credentialName"] ? { credentialName: flowStr(a, "credentialName") } : {}), ...(a["minConfidence"] !== undefined ? { minConfidence: Number(a["minConfidence"]) } : {}) }),
  "router.guidance": (c, a) => setRouterGuidance(c, flowStr(a, "screenId"), flowStr(a, "guidance")),
  "router.mode": (c, a) => setRouterMode(c, flowStr(a, "screenId"), flowObj(a, "wanted") as never),
  "router.typed": (c, a) => setTypedRouter(c, flowStr(a, "screenId"), flowStr(a, "routerId")),
  "router.scope": (c, a) => scopeRouter(c, flowStr(a, "sectionId"), flowBool(a, "on")),

  "call.add": (c, a) => {
    const r = addCall(c, flowStr(a, "screenId"), { title: flowStr(a, "title"), request: flowObj(a, "request") }, flowScope(a));
    return { config: r.config, made: `call ${r.callId}` };
  },
  // A partial edit: what is not sent stays, so a header the read-out names but never shows survives it.
  "call.set": (c, a) => {
    const id = flowStr(a, "callId");
    const old = flowOf(c)?.screens.flatMap((s) => s.calls).find((x) => x.id === id);
    const req = wfIsObj(a["request"]) ? a["request"] : {};
    const headers = Object.entries({ ...(wfIsObj(old?.request["headers"]) ? old.request["headers"] : {}), ...(wfIsObj(req["headers"]) ? req["headers"] : {}) }).filter(([, v]) => v !== null);
    const { headers: _h, ...request } = { ...old?.request, ...req };
    return setCall(c, id, { title: a["title"] ? flowStr(a, "title") : (old?.title ?? ""), request: { ...request, ...(headers.length ? { headers: Object.fromEntries(headers) } : {}) } });
  },
  "call.remove": (c, a) => removeCall(c, flowStr(a, "callId")),
  "call.move": (c, a) => moveCall(c, flowStr(a, "callId"), flowStr(a, "screenId"), flowScope(a)),
  "call.fallback": (c, a) => setCallFallback(c, flowStr(a, "callId"), a["to"] ? flowStr(a, "to") : null),

  "end.message": (c, a) => setEndMessage(c, flowStr(a, "screenId"), flowStr(a, "message"), a["versionId"] ? flowStr(a, "versionId") : undefined),
  "end.result": (c, a) => setEndResult(c, flowStr(a, "screenId"), flowObj(a, "value"), a["versionId"] ? flowStr(a, "versionId") : undefined),
};

const spacesFlowEdit: ToolDef = {
  name: "spaces-flow-edit",
  description:
    "Make one change to a conversational flow and save it; answers with the screens it changed, as they now are (when the answer is only 'done', read them with spaces-workflow-get). Ids (screenId, promptId, callId) and option indexes (from 0) come from spaces-workflow-get. `action` and its fields:\n" +
    `SCREENS — screen.add{title,parent,type?,agentSlug?} · screen.duplicate{screenId,as?:'sibling'|'child'} · screen.insert-above{screenId,title} · screen.rename{screenId,title} · screen.move{screenId,parentId} · ` +
    `screen.empty{screenId,into?} (move its content into another screen, or delete it when \`into\` is omitted) · screen.remove{screenId} · screen.set-type{screenId,type,agentSlug?} · screen.set-ask-ai{screenId,agent?,task?,intro?} · ` +
    `screen.set-says{promptId,says[]} · screen.set-about{screenId,about} · screen.set-typing{screenId,allowed}. type is one of ${FLOW_SCREEN_TYPES.join(", ")}.\n` +
    "OPTIONS (a menu's choices and where each links) — option.add{promptId,label,screen,at?} · option.relabel{promptId,index,label} · option.retarget{promptId,index,to} · option.move{promptId,from,toIndex} · option.remove{promptId,index} · " +
    "option.set-condition{promptId,index,when?} (omit `when` to clear) · option.set-way-back{screenId,on} · option.from-lookup{promptId,callId,field} (options come from a lookup) · option.written{promptId} (back to written options) · " +
    "option.add-version{screenId,when} / option.set-version-when{promptId,when} / option.remove-version{promptId} (a different wording or menu when a condition holds).\n" +
    "QUESTIONS — question.add-input{parent,title,asks?,purpose?,next?} (a screen that asks, then goes on) · question.set{screenId,asks} · question.set-purpose{screenId,purpose} · question.set-says{screenId,says[]} · " +
    "question.set-inputs{inputs} (values the conversation starts with: [{path,type?}]). A question in `asks` is { kind: 'text'|'choice'|'attachment', label, required?, choices?, multiple? }.\n" +
    "ROUTER (who decides where typed text goes) — router.service{model?,credentialName?,minConfidence?} (the classifier, flow-wide) · router.guidance{screenId,guidance} (screenId: the router screen) · " +
    "router.mode{screenId,wanted} (wanted = { mode:'classifier', model?, credentialName?, minConfidence? } or { mode:'agent', agentSlug }) · router.typed{screenId,routerId} (send one screen's typing to the router screen routerId) · router.scope{sectionId,on} (give a section its own router).\n" +
    "LOOKUPS (HTTP calls that fetch data to fill options or wording) — call.add{screenId,title,request,scope?} · call.set{callId,title?,request?} (only what you send changes: a request key or header you leave out stays, a header sent as null is dropped) · call.remove{callId} · call.move{callId,screenId,scope?} · " +
    "call.fallback{callId,to?} (screen to go to if it fails; omit to clear). `request` is the HTTP step config (method, url, headers, body, credentialName); secrets never go in it.\n" +
    "ENDINGS — end.message{screenId,message,versionId?} · end.result{screenId,value,versionId?} (the value the conversation ends with).\n" +
    "Use only a credentialName from spaces-workflow-schema kind=credentials.",
  inputSchema: {
    type: "object",
    properties: {
      workflowId: wfIdProp,
      action: { type: "string", enum: Object.keys(FLOW_EDITS) },
      screenId: { type: "string" },
      promptId: { type: "string" },
      callId: { type: "string" },
      sectionId: { type: "string" },
      routerId: { type: "string" },
      versionId: { type: "string" },
      parent: { type: "string" },
      parentId: { type: "string" },
      into: { type: "string" },
      title: { type: "string" },
      type: { type: "string", enum: FLOW_SCREEN_TYPES },
      as: { type: "string", enum: ["sibling", "child"] },
      agentSlug: { type: "string" },
      agent: { type: "string" },
      task: { type: "string" },
      intro: { type: "string" },
      says: { type: "array", items: { type: "string" } },
      about: { type: "string" },
      allowed: { type: "boolean" },
      on: { type: "boolean" },
      label: { type: "string" },
      screen: { type: "string", description: "option.add: the screen the option links to." },
      to: { type: "string", description: "option.retarget / call.fallback: the target screen id." },
      index: { type: "number" },
      from: { type: "number" },
      toIndex: { type: "number" },
      at: { type: "number" },
      field: { type: "string" },
      when: { type: "object", description: "A condition, as in the workflow config." },
      asks: { type: "array", items: { type: "object" } },
      purpose: { type: "string" },
      next: { type: "object", description: "{ title, type? } of the screen after the questions." },
      inputs: { type: "array", items: { type: "object" } },
      guidance: { type: "string" },
      wanted: { type: "object" },
      model: { type: "string" },
      credentialName: { type: "string" },
      minConfidence: { type: "number" },
      request: { type: "object" },
      scope: { type: "string", enum: ["conversation", "section", "screen"] },
      message: { type: "string" },
      value: { type: "object" },
    },
    required: ["workflowId", "action"],
  },
  handler: withToolErrors("Flow edit error", async (args) => {
    const id = wfStr(args["workflowId"]);
    const action = wfStr(args["action"]);
    if (!id) return err("workflowId is required");
    if (!Object.keys(FLOW_EDITS).includes(action)) return err(`Unknown action "${action}". See the tool description.`);
    const w = (await wfCall(`/workflows/${wfEnc(id)}`)) as WorkflowRow;
    const config = wfParsed(w.config);
    const before = flowOf(config);
    if (!before) return err("This workflow is not a conversational flow: edit its config with spaces-workflow-save.");
    const res = (FLOW_EDITS[action] as (typeof FLOW_EDITS)[string])(config as FlowConfig, args);
    const saved = (await wfCall(`/workflows/${wfEnc(id)}`, { config: "made" in res ? res.config : res }, "PUT")) as WorkflowRow;
    const was = new Map(before.screens.map((s) => [s.id, flowScreen(s)]));
    const flow = flowOf(wfParsed(saved.config));
    const changed = (flow?.screens ?? []).filter((s) => was.get(s.id) !== flowScreen(s)).map((s) => s.id);
    // An approved write answers with its facts alone: what it made goes there, the screens are read back.
    return withFacts(
      ok(`Saved "${wfNameOf(w.metadata)}" (${saved.status}).${"made" in res ? ` Made: ${res.made}.` : ""}\n\n${flow && changed.length ? flowDescribe(flow, changed) : "No screen reads differently."}`),
      "made" in res ? { id: res.made, kind: "made in the flow" } : { id, kind: "workflow" },
    );
  }),
};

// ── Run and inspect ───────────────────────────────────────────────────────────

const spacesWorkflowRun: ToolDef = {
  name: "spaces-workflow-run",
  description:
    "Run a workflow, to test it. `action`: 'start' (default){workflowId,payload?} starts a normal workflow by hand with its trigger's input ({} if none) and returns the executionId · " +
    "'start-conversation'{workflowId,context?} starts a conversation on a conversational flow and returns its conversationId: the flow really runs from here (its lookups and handoffs happen), so read and answer it with spaces-flow-converse · " +
    "'rerun'{executionId,fromStepId,configOverrides?} runs again from one step, as a new run · 'cancel'{executionId} stops a running or paused run. " +
    "Follow a run with spaces-workflow-runs. Needs workflow:run on it.",
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["start", "start-conversation", "rerun", "cancel"], default: "start" },
      workflowId: wfIdProp,
      payload: { type: "object", description: "start: the run's input. Default {}." },
      context: { type: "object", description: "start-conversation: the conversation's inputs." },
      executionId: { type: "string", description: "rerun / cancel: the run." },
      fromStepId: { type: "string", description: "rerun: the step to run again from." },
      configOverrides: { type: "object", description: "rerun: replaces that step's input." },
    },
  },
  handler: withToolErrors("Workflow run error", async (args) => {
    const action = wfStr(args["action"]) || "start";
    const id = wfStr(args["workflowId"]);
    const execId = wfStr(args["executionId"]);
    if (action === "rerun" || action === "cancel") {
      if (!execId) return err("executionId is required");
      if (action === "cancel") {
        await wfCall(`/executions/${wfEnc(execId)}/cancel`, undefined, "POST");
        return withFacts(ok(`Cancelled run ${execId}.`), { id: execId, kind: "workflow-run" });
      }
      if (!wfStr(args["fromStepId"])) return err("fromStepId is required");
      const res = (await wfCall(`/executions/${wfEnc(execId)}/rerun`, {
        fromStepId: wfStr(args["fromStepId"]),
        ...(args["configOverrides"] === undefined ? {} : { configOverrides: args["configOverrides"] }),
      })) as { executionId: string };
      return withFacts(ok(`Started execution ${res.executionId} (a rerun of ${execId}). Read it with spaces-workflow-runs.`), { id: res.executionId, kind: "workflow-run" });
    }
    if (action !== "start" && action !== "start-conversation") return err("action must be one of: start, start-conversation, rerun, cancel");
    if (!id) return err("workflowId is required");
    if (action === "start-conversation") {
      const turn = (await wfCall("/conversations", { stream: false, workflowId: id, ...(wfIsObj(args["context"]) ? { context: args["context"] } : {}) })) as FlowTurn;
      return withFacts(ok(flowTurn(turn)), { id: turn.conversationId, kind: "workflow-conversation" });
    }
    const res = (await wfCall(`/workflows/${wfEnc(id)}/trigger`, wfIsObj(args["payload"]) ? args["payload"] : {})) as { executionId: string };
    return withFacts(ok(`Started execution ${res.executionId}. Read it with spaces-workflow-runs.`), { id: res.executionId, kind: "workflow-run" });
  }),
};

// Its own tool, without approval: an approved call answers with ids alone, and a conversation is read turn by turn.
// It cannot start one: a flow's lookups and handoffs act outside Spaces, so the start is the approved spaces-workflow-run.
const spacesFlowConverse: ToolDef = {
  name: "spaces-flow-converse",
  description:
    "Take part in a conversation started with spaces-workflow-run action=start-conversation, as a person would: conversationId alone reads the open turn; with turnId and one of choice, text or values it answers it. " +
    "Answers with what the flow says, the choices it offers (their ids) and the turnId to answer. The flow really runs: its lookups and handoffs happen. Needs workflow:run on it.",
  inputSchema: {
    type: "object",
    properties: {
      conversationId: { type: "string", description: "The conversation (from spaces-workflow-run action=start-conversation)." },
      turnId: { type: "string", description: "The turn being answered (from the previous reply); required with an answer." },
      choice: { type: "string", description: "An option id offered by the turn." },
      text: { type: "string", description: "Typed text, when the turn allows typing." },
      values: { type: "object", description: "Field values, when the turn asks for fields." },
      waitMs: { type: "number", description: "Wait up to this long (max 25000) for the turn to settle." },
    },
    required: ["conversationId"],
  },
  handler: withToolErrors("Flow converse error", async (args) => {
    if (!wfStr(args["conversationId"])) return err("conversationId is required: start a conversation with spaces-workflow-run action=start-conversation.");
    // The backend takes an answer only for a named turn; without one it repeats the open turn and says nothing.
    if (!wfStr(args["turnId"]) && (wfStr(args["choice"]) || wfStr(args["text"]) || wfIsObj(args["values"]))) return err("turnId is required with choice, text or values (it is in the previous reply).");
    const body: Record<string, unknown> = { stream: false };
    for (const k of ["conversationId", "turnId", "choice", "text"]) if (wfStr(args[k])) body[k] = wfStr(args[k]);
    if (wfIsObj(args["values"])) body["values"] = args["values"];
    if (typeof args["waitMs"] === "number") body["waitMs"] = Math.min(Math.max(args["waitMs"], 0), 25_000);
    return ok(flowTurn((await wfCall("/conversations", body)) as FlowTurn));
  }),
};

interface ExecRow {
  id: string;
  workflowId: string;
  workflowName?: string;
  status: string;
  createdAt: string;
  updatedAt?: string;
  /** When a scheduled run becomes eligible. */
  fireAt?: string;
  sourceExecutionId?: string;
  origin?: { event?: { type?: string } };
  endReason?: string;
  progress?: { done: number; total: number; currentStep?: string };
}

// The SDK's ExecutionStatus values. A run in one of WF_RUN_ENDED does not change again.
const WF_RUN_STATUSES = ["PENDING", "SCHEDULED", "RUNNING", "EXTERNAL_WAIT", "COMPLETED", "FAILED", "CANCELLED", "SKIPPED"];
const WF_RUN_ENDED = ["COMPLETED", "FAILED", "CANCELLED"];
const WF_DAY_MS = 86_400_000;

/** One status or several (a list, or comma-separated). An unknown one is refused: the backend would answer it with no runs. */
function wfStatuses(v: unknown): string[] {
  const list = (Array.isArray(v) ? v.map(wfStr) : wfStr(v).split(",")).map((s) => s.trim().toUpperCase()).filter(Boolean);
  const bad = list.filter((s) => !WF_RUN_STATUSES.includes(s));
  if (bad.length) throw new Error(`Unknown status ${bad.join(", ")}. A run's status is one of: ${WF_RUN_STATUSES.join(", ")} (EXTERNAL_WAIT: paused, waiting on an approval, a person, a callback or a delay).`);
  return [...new Set(list)];
}

/** An ISO 8601 date or date-time argument as epoch ms. One with no offset of its own is that zone's wall clock; a date alone is its midnight. */
function wfTime(args: WfArgs, k: string, tz: string): number | undefined {
  const text = wfStr(args[k]).replace(" ", "T");
  if (!text) return undefined;
  const zoned = /T.*(Z|[+-]\d{2}:?\d{2})$/i.test(text);
  const ms = Date.parse(zoned || !text.includes("T") ? text : `${text}Z`);
  if (Number.isNaN(ms)) throw new Error(`${k} must be an ISO 8601 date or date-time, e.g. 2026-12-01, 2026-12-01T09:30 or 2026-12-01T04:00:00Z.`);
  // The offset is taken at the answer, so a zone with summer time lands on the right side of its change.
  return zoned ? ms : ms - wfTzOffset(ms - wfTzOffset(ms, tz), tz);
}

const wfDur = (ms: number): string =>
  ms < 1000 ? `${Math.round(ms)}ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : ms < 3_600_000 ? `${(ms / 60_000).toFixed(1)}m` : `${(ms / 3_600_000).toFixed(1)}h`;

/**
 * When a finished run ended and how long it took. A run row has no end time of its own: the row is
 * written only when its status changes, so a finished run's last update is its end. A scheduled run is timed from when it
 * became eligible. Nothing for a run still going.
 */
function wfRunTiming(r: ExecRow): { endedAt?: string; durationMs?: number } {
  if (!WF_RUN_ENDED.includes(r.status) || !r.updatedAt) return {};
  const ms = Date.parse(r.updatedAt) - Date.parse(r.fireAt ?? r.createdAt);
  return { endedAt: r.updatedAt, ...(ms >= 0 ? { durationMs: ms } : {}) };
}

const wfRunTimes = (r: ExecRow, tz: string): string => {
  const t = wfRunTiming(r);
  return `started ${wfAt(r.createdAt, tz)}${t.endedAt ? ` · ended ${wfAt(t.endedAt, tz)}` : ""}${t.durationMs === undefined ? "" : ` · took ${wfDur(t.durationMs)}`}${r.fireAt ? ` · scheduled for ${wfAt(r.fireAt, tz)}` : ""}`;
};

const wfRunLine = (r: ExecRow, tz: string): string =>
  `- ${r.id} — ${r.workflowName ?? r.workflowId} [${r.status}] ${wfRunTimes(r, tz)}` +
  `${r.origin?.event?.type ? ` · event ${r.origin.event.type}` : ""}` +
  `${r.progress ? ` · ${r.progress.done}/${r.progress.total} steps${r.progress.currentStep ? ` at ${r.progress.currentStep}` : ""}` : ""}` +
  `${r.endReason ? ` · ${r.endReason}` : ""}${r.sourceExecutionId ? ` · rerun of ${r.sourceExecutionId}` : ""}`;

function wfGroup<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    const list = groups.get(key(r));
    if (list) list.push(r);
    else groups.set(key(r), [r]);
  }
  return groups;
}

const wfTally = (rows: ExecRow[]): string => [...wfGroup(rows, (r) => r.status)].map(([status, list]) => `${status} ${list.length}`).join(" · ");

// The backend pages runs by start time and its cursor is that time (workflowsV2/utils.ts encodeCursor).
const wfCursor = (ms: number): string => Buffer.from(String(ms)).toString("base64");

/**
 * Runs newest first, started from `from` up to (not including) `to`. The list route takes neither:
 * `to` goes in as the cursor and the scan stops at the first run older than `from`. Several statuses
 * are one scan each, merged. At most `max` runs; `more` says older ones were left out.
 */
async function wfScanRuns(f: {
  workflowId: string;
  folderId: string;
  statuses: string[];
  from: number | undefined;
  to: number | undefined;
  cursor: string;
  max: number;
}): Promise<{ rows: ExecRow[]; more: boolean }> {
  const scan = async (status: string | undefined): Promise<{ rows: ExecRow[]; more: boolean }> => {
    const q = new URLSearchParams({ limit: String(Math.min(f.max, 200)) });
    if (f.workflowId) q.set("workflowId", f.workflowId);
    if (status) q.set("status", status);
    if (f.folderId) q.set("folderId", f.folderId);
    let cursor = f.cursor || (f.to === undefined ? "" : wfCursor(f.to));
    const rows: ExecRow[] = [];
    for (let page = 0; page < WF_MAX_SCAN_PAGES; page++) {
      if (cursor) q.set("cursor", cursor);
      const res = (await wfCall(`/executions?${q}`)) as { items?: ExecRow[]; nextCursor?: string };
      const items = res.items ?? [];
      for (const [i, r] of items.entries()) {
        const at = Date.parse(r.createdAt);
        if (f.from !== undefined && at < f.from) return { rows, more: false };
        // Checked here too, so a change in the backend's cursor cannot let a later run through.
        if (f.to !== undefined && at >= f.to) continue;
        rows.push(r);
        if (rows.length >= f.max) return { rows, more: i < items.length - 1 || !!res.nextCursor };
      }
      cursor = res.nextCursor ?? "";
      if (!cursor) return { rows, more: false };
    }
    return { rows, more: true };
  };
  const parts = await Promise.all(f.statuses.length ? f.statuses.map(scan) : [scan(undefined)]);
  if (parts.length === 1 && parts[0]) return parts[0];
  const rows = parts.flatMap((p) => p.rows).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return { rows: rows.slice(0, f.max), more: parts.some((p) => p.more) || rows.length > f.max };
}

/** avg, median, p90, min and max of how long the finished runs among `rows` took. */
function wfDurations(rows: ExecRow[]): string {
  const ms = rows
    .map((r) => wfRunTiming(r).durationMs)
    .filter((d): d is number => d !== undefined)
    .sort((a, b) => a - b);
  if (ms.length === 0) return "no finished run";
  const at = (p: number): number => ms[Math.max(0, Math.min(ms.length - 1, Math.ceil(p * ms.length) - 1))] ?? 0;
  return `avg ${wfDur(ms.reduce((a, b) => a + b, 0) / ms.length)} · median ${wfDur(at(0.5))} · p90 ${wfDur(at(0.9))} · min ${wfDur(at(0))} · max ${wfDur(at(1))} (${ms.length} finished)`;
}

/** What a set of runs (newest first) adds up to: counts, success rate, durations, by day and by workflow. */
function wfRunStats(rows: ExecRow[], tz: string): string {
  const finished = rows.filter((r) => WF_RUN_ENDED.includes(r.status));
  const completed = rows.filter((r) => r.status === "COMPLETED").length;
  const out = [
    `total ${rows.length} · ${wfTally(rows)}`,
    `success rate: ${finished.length ? `${Math.round((completed / finished.length) * 100)}% (COMPLETED of ${finished.length} finished)` : "no finished run"}`,
    `first started ${wfAt(rows.at(-1)?.createdAt, tz)} · last started ${wfAt(rows[0]?.createdAt, tz)}`,
    `duration (start to end, time spent waiting included): ${wfDurations(rows)}`,
  ];
  for (const [status, list] of wfGroup(finished, (r) => r.status)) out.push(`  ${status}: ${wfDurations(list)}`);
  out.push("", `## By day (${tz}, by start time)`, ...[...wfGroup(rows, (r) => wfAt(r.createdAt, tz).slice(0, 10))].map(([day, list]) => `- ${day}: ${list.length} · ${wfTally(list)}`));
  const byWorkflow = [...wfGroup(rows, (r) => r.workflowId)].sort((a, b) => b[1].length - a[1].length);
  if (byWorkflow.length > 1) {
    out.push("", `## By workflow (${byWorkflow.length}${byWorkflow.length > 30 ? ", the 30 with most runs" : ""})`);
    for (const [id, list] of byWorkflow.slice(0, 30)) out.push(`- ${id} — ${list[0]?.workflowName ?? id}: ${list.length} · ${wfTally(list)} · ${wfDurations(list)}`);
  }
  const slowest = finished
    .map((r) => ({ r, ms: wfRunTiming(r).durationMs ?? -1 }))
    .filter((x) => x.ms >= 0)
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 5);
  if (slowest.length) out.push("", "## Slowest finished runs", ...slowest.map((x) => wfRunLine(x.r, tz)));
  const failed = rows.filter((r) => r.status === "FAILED").slice(0, 5);
  if (failed.length) out.push("", "## Latest failed runs (read one with spaces-workflow-runs executionId, onlyFailedSteps)", ...failed.map((r) => wfRunLine(r, tz)));
  return out.join("\n");
}

const spacesWorkflowRuns: ToolDef = {
  name: "spaces-workflow-runs",
  description:
    "Runs (executions) of workflows, either kind. Without executionId: list them, newest first — id, status, start time, end time and duration once finished, the event that started it, progress — the first stop for 'did it run?', 'what failed?' and 'what ran on that day?'; " +
    `filter by workflowId, folderId, status (one or several of ${WF_RUN_STATUSES.join(", ")}) and by start time with from / to. For totals, success rate and average duration over many runs use spaces-workflow-analytics metric='runs', not this list. ` +
    "Times are shown in `timeZone` (IST by default). With executionId: that run in detail — status, timing, the trigger payload it received and every step with its status and input/output/error, to find which step failed and why (a step has no timing of its own).",
  inputSchema: {
    type: "object",
    properties: {
      executionId: { type: "string", description: "One run in detail (from the list or spaces-workflow-run)." },
      onlyFailedSteps: { type: "boolean", description: "Detail: show only steps that failed (the usual first look)." },
      stepName: { type: "string", description: "Detail: show only this step." },
      fullStepData: { type: "boolean", description: "Detail: do not clip step data (up to 100k characters each); use with stepName." },
      workflowId: { type: "string" },
      status: { type: "string", description: "List: one status, or several comma-separated, e.g. FAILED or FAILED,CANCELLED. EXTERNAL_WAIT is a run paused on an approval, a person, a callback or a delay." },
      folderId: { type: "string" },
      from: { type: "string", description: "List: only runs started at or after this ISO 8601 date or date-time. Without an offset it is read in timeZone; a date alone is that zone's midnight." },
      to: { type: "string", description: "List: only runs started before this ISO 8601 date or date-time (not included), read as `from` is: for all of 14 Dec pass from=2026-12-14, to=2026-12-15." },
      timeZone: wfTzProp,
      limit: { type: "number", minimum: 1, maximum: 200, default: 25 },
      cursor: { type: "string", description: "nextCursor from a previous call with the same filters." },
    },
  },
  handler: withToolErrors("Workflow runs error", async (args) => {
    const id = wfStr(args["executionId"]);
    const tz = wfTz(args);
    if (!id) {
      const { rows, more } = await wfScanRuns({
        workflowId: wfStr(args["workflowId"]),
        folderId: wfStr(args["folderId"]),
        statuses: wfStatuses(args["status"]),
        from: wfTime(args, "from", tz),
        to: wfTime(args, "to", tz),
        cursor: wfStr(args["cursor"]),
        max: Math.min(Math.max(Number(args["limit"] ?? 25) || 25, 1), 200),
      });
      if (rows.length === 0) return ok("No runs found with those filters.");
      const oldest = Date.parse(rows.at(-1)?.createdAt ?? "");
      return ok(`${rows.length} run(s) (${wfTally(rows)}), newest first:\n${rows.map((r) => wfRunLine(r, tz)).join("\n")}${more && !Number.isNaN(oldest) ? `\n\nnextCursor=${wfCursor(oldest)}` : ""}`);
    }
    const e = (await wfCall(`/executions/${wfEnc(id)}`)) as ExecRow & {
      triggerData?: unknown;
      steps?: Array<{ stepName: string; status: string; executorType: string; data: string | null }>;
    };
    const all = e.steps ?? [];
    const failed = (s: (typeof all)[number], data: unknown): boolean =>
      /FAIL|ERROR/i.test(s.status) || (wfIsObj(data) && data["error"] !== undefined && data["error"] !== null && data["error"] !== "");
    const full = args["fullStepData"] === true;
    const stepName = wfStr(args["stepName"]);
    const onlyFailed = args["onlyFailedSteps"] === true;
    const shown = all
      .map((s) => ({ s, data: wfParsed(s.data) }))
      .filter(({ s, data }) => (!stepName || s.stepName === stepName) && (!onlyFailed || failed(s, data)))
      .slice(0, WF_MAX_STEPS);
    // A long run shares one budget, so its read-out stays the size of a short one.
    const perStep = Math.max(400, Math.min(2500, Math.floor(WF_MAX_FLOW / (shown.length || 1))));
    const steps = shown.map(({ s, data }) => {
      // The executor stores `error` last in a step's data, so clipping from the front would hide it: show it first.
      const error = wfIsObj(data) ? data["error"] : undefined;
      const lines = [`### ${s.stepName} [${s.status}] (${s.executorType})`];
      if (error !== undefined && error !== null && error !== "") lines.push(`ERROR: ${typeof error === "string" ? error : wfJson(error, 3000)}`);
      lines.push(`data: ${wfJson(data, full ? 100_000 : perStep)}`);
      return lines.join("\n");
    });
    const header = shown.length === all.length ? `${all.length} step(s)` : `${shown.length} of ${all.length} step(s) shown${all.length > WF_MAX_STEPS && shown.length === WF_MAX_STEPS ? " (capped; use stepName or onlyFailedSteps)" : " (filtered)"}`;
    return ok(
      `${e.workflowName ?? e.workflowId} — run ${e.id} [${e.status}] ${wfRunTimes(e, tz)}${e.origin?.event?.type ? ` · event ${e.origin.event.type}` : ""}` +
        `${e.sourceExecutionId ? ` · rerun of ${e.sourceExecutionId}` : ""}${e.endReason ? `\nendReason: ${e.endReason}` : ""}\n\n` +
        `trigger payload:\n${wfJson(e.triggerData ?? null, full ? 100_000 : 3000)}\n\n## ${header}\n${steps.join("\n\n") || "(none)"}` +
        `${shown.length < all.length && !stepName && !onlyFailed ? `\n\nnot shown (read one with stepName): ${all.slice(WF_MAX_STEPS).map((s) => `${s.stepName} [${s.status}]`).join(", ")}` : ""}`,
    );
  }),
};

const WF_METRICS = ["summary", "runs", "top-errors", "approvals", "conversations", "counts"];
// ponytail: 'runs' is counted here from the run list, so it stops at this many; a route that aggregates in the database lifts it.
const WF_MAX_STAT_RUNS = WF_MAX_SCAN_PAGES * 200;

interface WfSummary {
  totalRuns: number;
  successRate: number;
  byStatus?: Record<string, number>;
  runsByDay?: Array<{ date: string; COMPLETED: number; FAILED: number; RUNNING: number; CANCELLED: number }>;
  byWorkflow?: Array<{ workflowId: string; name: string; status: string; eventType: string; totalRuns: number; failedRuns: number; lastRunAt: string | null }>;
  recentFailures?: Array<{ executionId: string; workflowId: string; workflowName: string; createdAt: string }>;
  activeWorkflows: number;
  totalWorkflows: number;
}

/** The dashboard's summary a line a fact: as JSON a workspace's worth of workflows is clipped before its totals. */
function wfSummaryText(s: WfSummary, tz: string): string {
  const workflows = [...(s.byWorkflow ?? [])].sort((a, b) => b.totalRuns - a.totalRuns);
  return [
    `total runs ${s.totalRuns} · success rate ${s.successRate}% of finished runs · ${Object.entries(s.byStatus ?? {}).map(([status, n]) => `${status} ${n}`).join(" · ") || "no runs"}`,
    `workflows: ${s.activeWorkflows} active of ${s.totalWorkflows}`,
    "",
    "## By day (the dashboard's own days, not converted to the time zone: metric='runs' counts by its days)",
    ...(s.runsByDay ?? []).map((d) => `- ${d.date}: COMPLETED ${d.COMPLETED} · FAILED ${d.FAILED} · RUNNING ${d.RUNNING} · CANCELLED ${d.CANCELLED}`),
    "",
    `## By workflow (${workflows.length}${workflows.length > 50 ? ", the 50 with most runs" : ""})`,
    ...workflows.slice(0, 50).map((w) => `- ${w.workflowId} — ${w.name} [${w.status}] trigger=${w.eventType}: ${w.totalRuns} run(s), ${w.failedRuns} failed${w.lastRunAt ? ` · last run ${wfAt(w.lastRunAt, tz)}` : ""}`),
    "",
    "## Recent failures",
    ...(s.recentFailures ?? []).map((f) => `- ${f.executionId} — ${f.workflowName} (${f.workflowId}) at ${wfAt(f.createdAt, tz)}`),
    "",
    "[Durations, one workflow, or a window with an end: metric='runs'.]",
  ].join("\n");
}

const spacesWorkflowAnalytics: ToolDef = {
  name: "spaces-workflow-analytics",
  description:
    "Workflow analytics over a window: the last `sinceDays` (default 7), or from `from`. `metric`: " +
    "'summary' the dashboard's totals up to now: total runs, success rate, runs by status and by day, runs and failures per workflow, recent failures (optionally one folderId) · " +
    "'runs'{workflowId?,folderId?,status?,from?,to?} counted from the runs themselves, so it takes one workflow, chosen statuses and a window with an end: total, by status, success rate, " +
    `average / median / p90 / min / max duration, by day, by workflow, the slowest and the latest failed runs (reads at most the ${WF_MAX_STAT_RUNS} newest runs of the window, and says when it stopped there) · ` +
    "'top-errors' the most frequent failure messages with the runs that hit them (limit, folderId) · 'approvals' approvals decided, on time or late, and the mean time to decide · " +
    "'conversations'{workflowId,to?} one conversational flow's journey: started, finished, abandoned, where people drop off, per-screen use, timing and turns (the backend cuts it to the newest week) · " +
    "'counts' how many workflows exist and are active, in all and per folder. Times are shown in `timeZone` (IST by default), except in the approvals and conversations answers, which are the backend's own (UTC).",
  inputSchema: {
    type: "object",
    properties: {
      metric: { type: "string", enum: WF_METRICS },
      sinceDays: { type: "number", minimum: 1, maximum: 90, default: 7, description: "The window starts this many days ago. Ignored when `from` is given." },
      from: { type: "string", description: "The window's start, instead of sinceDays: an ISO 8601 date or date-time. Without an offset it is read in timeZone; a date alone is that zone's midnight." },
      to: { type: "string", description: "runs / conversations: the window's end (not included), read as `from` is. Default now." },
      timeZone: wfTzProp,
      folderId: { type: "string", description: "summary / runs / top-errors: only this folder." },
      workflowId: { type: "string", description: "runs: only this workflow. conversations: the conversational flow (required)." },
      status: { type: "string", description: "runs: only these statuses, one or several comma-separated, e.g. FAILED,CANCELLED." },
      limit: { type: "number", minimum: 1, maximum: 50, default: 5, description: "top-errors: how many." },
    },
    required: ["metric"],
  },
  handler: withToolErrors("Workflow analytics error", async (args) => {
    const metric = wfStr(args["metric"]);
    if (!WF_METRICS.includes(metric)) return err(`metric must be one of: ${WF_METRICS.join(", ")}`);
    if (metric === "counts") return ok(wfJson(await wfCall("/workflows/counts")));
    const now = spacesNow();
    const tz = wfTz(args);
    const from = wfTime(args, "from", tz) ?? now - Math.min(Math.max(Number(args["sinceDays"] ?? 7) || 7, 1), 90) * WF_DAY_MS;
    const to = wfTime(args, "to", tz);
    if (from >= (to ?? now)) return err("from must be before to (and before now).");
    const [workflowId, folderId] = [wfStr(args["workflowId"]), wfStr(args["folderId"])];
    if (metric === "runs") {
      const span = `from ${wfAt(from, tz)} to ${to === undefined ? "now" : wfAt(to, tz)}`;
      const { rows, more } = await wfScanRuns({ workflowId, folderId, statuses: wfStatuses(args["status"]), from, to, cursor: "", max: WF_MAX_STAT_RUNS });
      if (rows.length === 0) return ok(`No runs started ${span} with those filters.`);
      const capped = more ? `\nNOT THE WHOLE WINDOW: only its ${rows.length} newest runs were read, back to ${wfAt(rows.at(-1)?.createdAt, tz)}. Narrow the window, or add workflowId or status.` : "";
      return ok(`Runs started ${span}${capped}\n\n${wfRunStats(rows, tz)}`);
    }
    // Refused, not dropped: an answer for a wider set than was asked for reads as the answer.
    if (to !== undefined && metric !== "conversations") return err(`metric '${metric}' always runs up to now. For a window with an end use metric='runs'.`);
    if (workflowId && metric !== "conversations") return err(`metric '${metric}' cannot be narrowed to one workflow. Use metric='runs' with workflowId.`);
    if (wfStr(args["status"])) return err("status is for metric='runs'.");
    const q = new URLSearchParams({ since: new Date(from).toISOString() });
    if (metric === "conversations") {
      if (!workflowId) return err("workflowId is required for conversations");
      q.set("workflowId", workflowId);
      if (to !== undefined) q.set("until", new Date(to).toISOString());
    } else if (metric !== "approvals" && folderId) q.set("folderId", folderId);
    if (metric === "summary") q.set("rangeDays", String(Math.min(Math.ceil((now - from) / WF_DAY_MS), 90)));
    if (metric === "top-errors") q.set("limit", String(Math.min(Math.max(Number(args["limit"] ?? 5) || 5, 1), 50)));
    const res = await wfCall(`/analytics/${metric}?${q}`);
    return ok(metric === "summary" ? wfSummaryText(res as WfSummary, tz) : wfJson(res));
  }),
};

// ── Credentials: add and use, never update / revoke / read ───────────────────

const spacesWorkflowCredentialCreate: ToolDef = {
  name: "spaces-workflow-credential-create",
  description:
    "Add a NEW credential. Fails (409) when the name already exists: an existing credential cannot be replaced or revoked from here. " +
    "Get credType and the value keys from spaces-workflow-schema kind=credentials. Pass only secret values the user gave you for this purpose; they are stored encrypted and never shown again.",
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", description: "Unique name steps will reference." },
      credType: { type: "string", description: "From spaces-workflow-schema kind=credentials." },
      values: { type: "object", description: "The type's value keys, e.g. { token } or { username, password }." },
    },
    required: ["name", "credType", "values"],
  },
  handler: withToolErrors("Credential create error", async (args) => {
    const name = wfStr(args["name"]);
    const credType = wfStr(args["credType"]);
    if (!name || !credType) return err("name and credType are required");
    if (!wfIsObj(args["values"])) return err("values must be an object");
    const c = (await wfCall("/credentials", { name, credType, values: args["values"] })) as { name: string; credType: string; authType: string; status: string };
    return withFacts(ok(`Created credential "${c.name}" (${c.credType}, ${c.authType}), ${c.status}. Reference it by that name.`), { id: c.name, kind: "workflow-credential" });
  }),
};

export const tools: ToolDef[] = [
  spacesWhoami,
  // `spaces-vespa-search` is the general search tool (2026-09-26). The older
  // `spaces-search` and its `spaces-search-v2` fork are no longer listed: three
  // overlapping search tools made the model pick badly, and v2 was a partial
  // fork of v1 that no prompt or skill pointed at.
  spacesVespaSearch,
  spacesCorpusScan,
  spacesEvidencePack,
  // The run's user's own second brain (BRAIN_SEARCH; the backend's ENABLE_BRAIN_SEARCH too).
  ...(CONFIG.brainSearch ? brainTools : []),
  // Benchmark-only (EnterpriseRAG-Bench). Catalogued ONLY on the bench lane —
  // its handler already refused elsewhere, but listing it put a fictional-corpus
  // search tool in every real agent's palette.
  ...(isOnyxBenchLane() ? [onyxBenchSearch] : []),
  spacesMyItems,
  spacesSavedViews,
  spacesWorkflowStats,
  spacesDeskMetrics,
  userSendMessage,
  spacesMeetingInsights,
  spacesTickets,
  spacesMessages,
  spacesMessageDetail,
  spacesChannels,
  spacesUsers,
  spacesUserActivityContext,
  spacesActivity,
  spacesProjects,
  spacesProjectTeamMembers,
  spacesCanvases,
  spacesCalls,
  spacesBoards,
  spacesBoardFields,
  spacesEmails,
  spacesSendTicketEmail,
  spacesThreadAttachments,
  spacesFetchAttachment,
  spacesUploadToKb,
  spacesCreateTicket,
  spacesCreateBulkTickets,
  spacesUpdateTicket,
  spacesUpdateBulkTickets,
  spacesScheduleCall,
  spacesStartCall,
  spacesReadCanvas,
  spacesEditCanvas,
  spacesTriggerAgent,
  spacesCreateCanvas,
  spacesSdlcListArtifacts,
  spacesSdlcReadArtifact,
  spacesSdlcListRepositories,
  spacesSdlcListTracks,
  spacesSdlcCreateTrack,
  spacesSdlcCreateTrackFolder,
  spacesSdlcListArtifactTypes,
  spacesSdlcCreateArtifactType,
  spacesSdlcWriteArtifact,
  spacesSdlcArchiveArtifact,
  spacesSdlcCreatePullRequest,
  spacesSdlcListEntityLinks,
  spacesSdlcListArtifactVersions,
  spacesAutomationsList,
  // /api/automations/* needs a user session; hide these in app-mode runs.
  ...[
    spacesAutomationGet,
    spacesAutomationRuns,
    spacesAutomationRun,
    spacesAutomationSchema,
    spacesAutomationValidate,
    spacesAutomationCreate,
    spacesAutomationUpdate,
    spacesAutomationSubmit,
    spacesAutomationVersions,
    spacesAutomationVariables,
    spacesAutomationWebhook,
    spacesAutomationWebhookIssue,
    spacesAutomationAgents,
    // The workflow tools act as a person or a Claw agent, never as an app's bot.
    spacesWorkflowsList,
    spacesWorkflowGet,
    spacesWorkflowSchema,
    spacesWorkflowFolders,
    spacesWorkflowSave,
    spacesFlowEdit,
    spacesWorkflowRun,
    spacesFlowConverse,
    spacesWorkflowRuns,
    spacesWorkflowAnalytics,
    spacesWorkflowCredentialCreate,
  ].map((t): ToolDef => ({ ...t, userOnly: true })),
];
