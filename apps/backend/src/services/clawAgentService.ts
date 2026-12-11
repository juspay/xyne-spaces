/**
 * Claw Agent Service
 * Encapsulates all interactions with the xyne-claw-auth backend.
 * Provides methods for running agents, managing conversations, handling actions,
 * downloading attachments, and listing agents in a channel.
 */
import { config } from '@/config/env';
import { clawUserTokenHeader } from '@/services/clawUserToken';
import { logger } from '@/utils/logger';
import { serviceAuthHeaders } from '@/claw/serviceAuth';
import { spacesCanSign } from '@/claw/jwt';
import { clawDelegationHeaders } from '@/services/clawDelegationToken';
import { db } from '@/database/client';
import type { Response } from 'express';
import { randomUUID } from 'crypto';
import { sendWebhookNotification } from '@/apps/core/eventSubscriptionUtils';
import { attachXyneAiFlowToken } from '@/apps/core/flowToken';
import { BaseAppEvent, AppEventType } from '@/apps/types';
import { decrypt } from '@/services/encryptionService';
import { orgLLMCredentialService } from '@/services/orgLLMCredentialService';
import { OrgLLMServiceAccountPurpose } from '@xyne/shared';
import { Agent } from 'undici';
import { z } from 'zod';
import { approvedActionInstructions, type ClawApprovedAction } from '@/services/clawApprovedAction';
import type { CmdkAnswerContext } from '@/services/cmdkAnswer/context';
import { externalBody, isEgressGatewayOn, sendExternal, type SealedText } from '@/services/encryption/egress';
import { holdsSealed, sealedTextValue } from '@/services/llm/sealedPrompt';

// A brief run streams nothing while the model composes; undici's default 300s
// bodyTimeout would sever this pipe mid-run. The AbortSignal below stays the
// real clock. Mirrors streamDispatcher in claw-auth's consume-claw-stream.ts.
const briefStreamDispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0, connectTimeout: 10_000 });


/** Claw agent that answers the cmd+K AI overview in one turn (claw-auth provisions it). */
export const CMDK_ANSWER_AGENT_SLUG = 'cmdk-answer';

export interface ClawRunRequest {
  userId: string;
  approvedAction?: ClawApprovedAction;
  /**
   * Verified Spaces workspace for this raw, workspace-scoped user id. Claw
   * uses it with x-spaces-user-id to resolve the exact surface identity.
   */
  spacesWorkspaceId?: string;
  userName: string;
  userEmail: string;
  query: string;
  agentSlug: string;
  provider: string;
  conversationId: string;
  channelId: string;
  canvasIds?: string[];
  ticketIds?: string[];
  callIds?: string[];
  // The canvas the assistant was opened from / a selection was made in, keyed
  // by its canonical id (the id in the /chat/canvas/<canvasId> URL — the same
  // id spaces-read-canvas takes). Forwarded so claw-auth can explain it as
  // attached context; separate from `canvasIds` (picker canvases, keyed by cuid).
  canvasId?: string;
  attachedContext?: Array<{
    // 'collection' / 'folder' / 'file' carry KB picks from the ask-ai v2
    // picker. claw-auth's resolveSection emits a prompt block that points
    // the agent at kb-list-files / kb-search / kb-read-file with the right
    // id — a 'folder' id is NOT pre-expanded to its files here, claw-auth
    // resolves it itself at Vespa-query time.
    type:
      | 'channel'
      | 'ticket'
      | 'canvas'
      | 'call'
      | 'activity'
      | 'collection'
      | 'folder'
      | 'file'
      | 'message'
      | 'user'
      | 'attachment'
      | string;
    id: string;
    title: string;
    threadId?: string;
    canvasRole?: 'call-notes' | 'call-summary';
    eventName?: string;
    eventCategory?: string;
    timestamp?: string;
    metadata?: Record<string, unknown>;
    relatedData?: Record<string, unknown>;
  }>;
  attachments?: Array<{
    id?: string;
    data?: string;
    mimeType: string;
    filename?: string;
    downloadUrl?: string;
    width?: number;
    height?: number;
  }>;
  messageAttachmentIds?: string[];
  webSearchEnabled: boolean;
  deepResearchEnabled: boolean;
  /** Single search + single answer pass instead of the full agentic tool
   *  loop — see xyne-claw-auth's run-stream.ts POST / instant branch. */
  instant?: boolean;
  /** cmd+K AI overview: the palette tab claw searches before answering (its `agentConfig.answerScope`). */
  answerScope?: string;
  /** cmd+K AI overview: the searches claw answers from, run here as the user (its `agentConfig.answerContext`). */
  answerContext?: CmdkAnswerContext;
  researchContext?: { type: string; id?: string; name: string } | null;
  createCanvasEnabled: boolean;
  sessionId?: string;
  dataSourceId?: string;
  draftId?: string;
  focusedComponentId?: string;
  /** Generate contextual next-question chips for this response. Ask AI v2
   *  enables this explicitly for every agent slug. */
  generateFollowUpSuggestions?: boolean;
  /** Name the conversation from its opening exchange. False for asks that
   *  never reach the chat list — cmd+K answers and the compose subject
   *  helper — where the title is a completion nobody can ever see. */
  generateTitle?: boolean;
  // Per-run schema/draft context for dashboard-ai — goes out via
  // additionalInstructions so it is fresh each run instead of accumulating
  // in the conversation history.
  // Plain (dashboard-ai), or with sealed parts (SDLC linked context, a selected artifact's title)
  // kept apart until the run is sent.
  dashboardContext?: string | SealedText;
  // Branching: the dashboard already composes JAF/v1 calls with these names;
  // we forward them through to claw-auth's /run/stream which understands the
  // same tree model. `parentMessageId` is the v1-shared name — see the
  // controller for how it's overloaded across flows.
  isRegenerate?: boolean;
  isEditUserMessage?: boolean;
  parentMessageId?: string;
  parentAssistantMessageId?: string;
  editedUserMessageId?: string;
  /** Per-run provider/model pin from the Ask AI model picker. Built in the
   *  controller from a validated model id — never accepted as raw agentConfig,
   *  which would let a crafted request rewrite the agent's tools config.
   *  claw-auth re-validates and no-ops the pin if it can't serve it. */
  providerOverride?: { provider: string; model?: string };
  /** Per-message thinking level (composer dropdown). Forwarded to claw-auth's
   *  /run/stream, which merges it over the agent's modelSettings for this run.
   *  Absent = agent default. */
  thinkingLevel?: 'off' | 'minimal' | 'low' | 'medium' | 'high';
  speed?: 'fast' | 'standard';
  studioMode?: 'design';
  sandboxMode?: 'local' | 'remote' | 'container';
  designArtifactAttachmentId?: string;
  designSelection?: unknown;
  pageSelection?: unknown;
  openItems?: unknown;
}

export interface ClawRunStreamResult {
  success: boolean;
  sessionId?: string;
  error?: string;
}

/** A model the agent's LiteLLM key can serve. `name` is claw's label, which is
 *  the raw model id today — the picker maps it to a friendlier label. */
export interface ClawAgentModel {
  id: string;
  /** People-facing name ("Sonnet 4.5") — claw-auth's model catalog. */
  name: string;
  /** What the model is good for, when claw-auth's catalog knows. */
  description?: string;
  provider?: 'local-harness';
  harness?: string;
  deviceName?: string;
  recommended?: boolean;
}

export interface AccessibleClawAgent {
  slug: string;
  name: string;
  color: string;
  description?: string;
  tools?: string[];
  skills?: string[];
  subagents?: string[];
  /** Knowledge Base scoping mode for this agent.
   *  "COLLECTIONS" — explicit allowlist in `collections`.
   *  "USER"        — inherits the calling user's full spaces KB at runtime.
   *  See xyne-claw-auth Prisma schema (`Agent.kbScope`). */
  kbScope?: 'COLLECTIONS' | 'USER';
  /** Per-agent KB grants (only meaningful when kbScope==="COLLECTIONS").
   *  `collectionId`     — the grant's immediate-parent collection id as stored
   *                       in claw-auth. CAN be a sub-folder (not a root). Used
   *                       by the ask-ai picker's in-collection drill-down to
   *                       gate which sub-folders / files render.
   *  `fileId === null`  — whole-collection grant on `collectionId`.
   *  `fileId` set       — single-file grant; the file lives in `collectionId`.
   *  `rootCollectionId` — resolved root for `collectionId` (the ROOT of the
   *                       collection tree this grant belongs to). The ask-ai
   *                       top-level picker only lists root collections, so
   *                       filtering happens on this field. Equal to
   *                       `collectionId` when the grant is on a root. */
  collections?: Array<{
    collectionId: string;
    fileId: string | null;
    rootCollectionId: string;
  }>;
  /** From claw-auth's `agent.config.instantAgent` (see agents.ts's
   *  lightAgentProjection). When true, every chat request to this agent
   *  always runs the single-search/single-answer instant KB path — the
   *  askAI composer shows a locked "Instant" indicator instead of its
   *  normal per-message toggle for such agents, and never for others. */
  instantAgent?: boolean;
  /** The agent's Spaces bot user in this workspace — the user its channel
   *  messages are posted as, so the dashboard draws the same avatar. */
  botUserId?: string;
}

/** One row of the chat history (claw-auth lib/multi-agent-chat.ts). */
export interface ClawConversationSummary {
  /** Unique per row: the conversation id, or `<id>:<agent>` for a per-agent row. */
  rowId: string;
  conversationId: string;
  title: string;
  titleGenerated?: boolean;
  pinned?: boolean;
  messageCount: number;
  lastMessageAt: string;
  /** The agent to open and continue the conversation with. */
  agentSlug: string;
  /** Every agent that answered, in first-use order. */
  agentSlugs: string[];
  /** The chat project this conversation sits in for this user, null when
   *  unfiled. Absent on claw-auth builds older than XYNE-66809. */
  projectId?: string | null;
}

/** `conversation` = every agent's turns in a direct chat (claw-auth opt-in);
 *  omitted = only the requested agent's turns, as before. */
export type ClawConversationScope = 'conversation';

function scopeQuery(scope?: ClawConversationScope): string {
  return scope === 'conversation' ? '?scope=conversation' : '';
}

export interface ClawMessagesResponse {
  success: boolean;
  data: unknown;
  toolInvocations?: unknown[];
  invocationsByMsgId?: Record<string, unknown[]>;
  /** Branching-safe debugger pairing: assistantMessageId → AgentRun.sessionId.
   *  Lets the dashboard pin "Debug this response" to the run that produced
   *  the clicked message instead of routing by chronological turn index
   *  (which doesn't survive sibling branches). */
  runByMsgId?: Record<string, string>;
  /** assistantMessageId → { rating, comment } for the run that produced it.
   *  Lets the ask-ai v2 surfaces seed 👍/👎 thumb state on reload. */
  ratingByMsgId?: Record<string, { rating: 'up' | 'down' | null; comment: string | null }>;
}

export interface ClawDebugArtifactBundle {
  conversationId: string;
  debugDir?: string;
  debugSession: Record<string, unknown> | null;
  debugEvents: Record<string, unknown>[] | null;
  runs: Array<{ fileName: string; data: Record<string, unknown> }>;
  subagents: Array<{ fileName: string; data: Record<string, unknown> }>;
  followUpDiagnostics?: FollowUpDiagnostic[];
  /** Runs in the whole conversation vs. the runs on this page — xyne-claw caps
   *  the page (default 25) and claw-auth restates both after its per-user ACL,
   *  so the debugger can say "showing N of M" and page with `before`. */
  totalRuns?: number;
  truncated?: boolean;
  /** Non-fatal read problems (evicted PVC dir, unreadable GCS object, ignored
   *  cursor). Surfaced so a partial trace never reads as "the agent did
   *  nothing". Passed through verbatim — never summarised or dropped here. */
  warnings?: string[];
}

export interface FollowUpDiagnostic {
  sessionId: string;
  startedAt: string;
  completedAt?: string;
  runStatus: string;
  outcome: string;
  enabled?: boolean;
  enabledByV2Flag?: boolean;
  answerLength?: number;
  generationInput?: string;
  conversationMessageCount?: number;
  agentContextProvided?: boolean;
  agentContextName?: string;
  agentContextDescription?: string;
  generationSource?: string;
  generationModel?: string;
  generationStartedAt?: string;
  generationCompletedAt?: string;
  generationDurationMs?: number;
  failureCode?: string;
  failureMessage?: string;
  httpStatus?: number;
  suggestionCount: number;
  persistedRecorder: boolean;
  suggestions: string[];
}

export interface ClawActionApprovalResult {
  success: boolean;
  data?: { content: string };
  error?: string;
}

export interface ClawFeedbackPayload {
  traceId: string;
  value: 'LIKE' | 'DISLIKE';
}

// ============================================================================
// S2S (server-to-server) helpers for backend-initiated claw runs
// ============================================================================

export interface S2SClawAgent {
  id: string;
  slug: string;
  name: string;
  description: string;
  enabled: boolean;
  isDefault: boolean;
  color: string;
  spacesAppId?: string | null;
  spacesAppUserId?: string | null;
  ownerUserId?: string | null;
  /** Set on a user-scoped list: ownerUserId is a Claw id, which Spaces cannot compare. */
  ownedByScopeUser?: boolean;
  /** What routing reads to pick it for a channel question nobody tagged: the owner's text or the generated card. */
  proactivity?: { description: string | null } | null;
}

export interface S2SRunAgentRequest {
  sessionId?: string;
  agentSlug: string;
  /** The task; sealed parts (message bodies, a ticket's text) stay apart until the run is sent. */
  task: string | SealedText;
  userId: string;
  userName: string;
  userEmail: string;
  spacesWorkspaceId?: string;
  spacesOrgId?: string;
  spacesOrgMemberId?: string;
  callbackUrl: string;
  callbackSecret?: string;
  conversationId?: string;
  channelId?: string;
  ticketIds?: string[];
  webSearchEnabled?: boolean;
  context?: string;
  workspaceId?: string;
  executionProfile?: 'sdlc';
  sdlcContext?: Record<string, unknown>;
  allowWriteInReadOnlyJob?: boolean;
}

export interface S2SRunAgentResponse {
  success: boolean;
  sessionId?: string;
  error?: string;
}

export interface S2SClawRunStatus {
  sessionId: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  result?: string | null;
  error?: string | null;
}

export interface ConversationInsight {
  reasoning: string | null;
  content: string | null;
  toolInvocations: unknown[];
}

// ============================================================================
// Internal helpers
// ============================================================================

export function getClawBaseUrl(): string {
  return config.xyneClaw.authUrl;
}

/**
 * claw-auth's route for a run Spaces starts on its own (POST /webhook/automation): signed as
 * Spaces, the run is the agent's own. Built from the same base as the automation callback URL.
 */
function getS2SAutomationUrl(): string {
  const url = new URL(config.xyneClaw.clawAuthCallbackUrlAutomation);
  const pathname = url.pathname.replace(/\/+$/, '');
  const webhookMarker = '/webhook';
  const webhookIndex = pathname.indexOf(webhookMarker);
  const webhookRoot =
    webhookIndex >= 0 ? pathname.slice(0, webhookIndex + webhookMarker.length) : pathname;
  url.pathname = `${webhookRoot}/automation`;
  return url.toString();
}

/** Proves Spaces is calling claw-auth (signed service assertion, no shared key). */
function clawServiceHeaders(method: string, url: string): Record<string, string> {
  return serviceAuthHeaders('xyne-claw-auth', method, url);
}

export interface SynthesizedSpeechResult {
  audioBase64: string;
  mimeType: string;
}

export async function synthesizeSpeech(payload: {
  text: string;
  voice?: string;
}): Promise<SynthesizedSpeechResult> {
  const url = `${getClawBaseUrl()}/claw/api/v1/internal/tts`;
  const response = await clawFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...clawServiceHeaders('POST', url) },
    body: JSON.stringify({ text: payload.text, ...(payload.voice ? { voice: payload.voice } : {}) }),
  });
  if (!response.ok) {
    const errorText = await response.text();
    logger.error(`[ClawAgentService] tts failed: ${response.status} ${errorText}`);
    throw new Error('TTS synthesis failed');
  }
  const json = (await response.json()) as {
    success: boolean;
    data?: SynthesizedSpeechResult;
    error?: string;
  };
  if (!json.success || !json.data) {
    throw new Error(json.error || 'TTS synthesis failed');
  }
  return json.data;
}

function inferMimeType(filename: string | undefined, existingMimeType: string): string {
  if (existingMimeType && existingMimeType !== 'application/octet-stream') {
    return existingMimeType;
  }
  if (!filename) return 'application/octet-stream';
  const ext = filename.split('.').pop()?.toLowerCase();
  const mimeMap: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    bmp: 'image/bmp',
    txt: 'text/plain',
    md: 'text/markdown',
    json: 'application/json',
    js: 'application/javascript',
    ts: 'application/typescript',
    py: 'text/x-python',
    html: 'text/html',
    css: 'text/css',
    pdf: 'application/pdf',
  };
  return mimeMap[ext || ''] || 'application/octet-stream';
}

function extractCookieHeader(req: { headers?: { cookie?: string } }): Record<string, string> {
  const cookie = req.headers?.cookie;
  return cookie ? { Cookie: cookie } : {};
}

/**
 * Carries claw-auth's status code so a controller can answer 404 as 404.
 * Without it every upstream failure flattens to 503 and a caller cannot tell
 * "this project is not yours" from "claw-auth is down".
 */
export class ClawRequestError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = 'ClawRequestError';
  }
}

/** claw-auth answers `{ success: false, error }`; fall back to null when the
 *  body is not that shape (a proxy error page, say). */
function clawErrorMessage(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    return typeof parsed.error === 'string' && parsed.error ? parsed.error : null;
  } catch {
    return null;
  }
}

function extractUserIdHeader(
  userId: string,
  workspaceId?: string,
  /**
   * What the delegation token this request carries is FOR (its `prp` claim).
   *
   * claw-auth checks it per route (lib/delegation-purpose.ts) so a token minted
   * to start a chat turn is not equally good on every other route that accepts
   * delegation. Left off where no purpose contract is defined yet — claw-auth
   * logs those rather than refusing them, so omitting it is honest about the gap
   * instead of inventing a purpose.
   */
  purpose?: string
): Record<string, string> {
  // `userId` is the raw, workspace-scoped Spaces user id. Keep the legacy
  // x-user-id header for older Claw deployments, and send the explicit source
  // identity for Claw versions that canonicalize it at the auth boundary.
  // The workspace completes the compound Spaces surface identity and prevents
  // a canonicalizer from guessing a membership for a multi-workspace person.
  // Only the signed delegation token names the user to claw-auth (it strips any
  // inbound x-user-id); the plain headers are informational.
  return {
    'x-user-id': userId,
    'x-spaces-user-id': userId,
    ...(workspaceId ? { 'x-spaces-workspace-id': workspaceId } : {}),
    // The delegation token is bound to the request it rides on, so clawFetch mints it.
    [DELEGATION_FOR]: JSON.stringify({ userId, workspaceId, purpose }),
  };
}

/** Marks headers whose delegation token clawFetch mints; never sent. */
const DELEGATION_FOR = 'x-claw-delegation-for';
/** The DELEGATION_FOR value extractUserIdHeader writes. */
const DelegationFor = z.object({
  userId: z.string(),
  workspaceId: z.string().optional(),
  purpose: z.string().optional(),
});

/**
 * fetch for claw-auth calls: headers from extractUserIdHeader get a delegation
 * token for this exact request (method, path, body), which claw-auth accepts once.
 * Without Spaces' signing key Claw isn't called at all (fail closed).
 */
function clawFetch(url: string, init: RequestInit = {}): Promise<globalThis.Response> {
  if (!spacesCanSign()) {
    return Promise.reject(new Error('Spaces signing key not configured (CLAW_DELEGATION_PRIVATE_KEY); cannot call xyne-claw-auth'));
  }
  const headers = { ...((init.headers ?? {}) as Record<string, string>) };
  const pending = headers[DELEGATION_FOR];
  if (pending === undefined) return fetch(url, init);
  delete headers[DELEGATION_FOR];
  const { userId, workspaceId, purpose } = DelegationFor.parse(JSON.parse(pending));
  const body = init.body;
  if (body != null && typeof body !== 'string' && !(body instanceof Uint8Array)) {
    throw new Error('[ClawAgentService] a claw-auth call with a user carries a string or byte body');
  }
  Object.assign(
    headers,
    clawDelegationHeaders(userId, { method: init.method ?? 'GET', url, body }, workspaceId, purpose)
  );
  return fetch(url, { ...init, headers });
}

// ============================================================================
// Channel agent listing
// ============================================================================


// ============================================================================
// Run / stream
// ============================================================================

/**
 * Normalize the dashboard's attachments payload into the `{fileName, mimeType,
 * data}` shape that claw-auth (GCS persistence) and claw (ingestAttachments →
 * `.context/` + `## Attached Files` advertisement) both expect. All
 * attachments — images, text, pdf, xlsx, docx, etc. — go through this single
 * channel so they're persisted AND surfaced to the agent. Do NOT split text
 * files out into a separate `contextFiles` payload: that bypassed claw-auth's
 * GCS persistence (leaving `attachments: []` on reload) and duplicated files
 * in claw (which also derives context files from `attachments`).
 */
function normalizeAttachmentsForRun(
  attachments?: ClawRunRequest['attachments']
): Array<{ fileName: string; mimeType: string; data: string }> {
  if (!attachments?.length) return [];
  const result: Array<{ fileName: string; mimeType: string; data: string }> = [];
  for (const att of attachments) {
    if (!att.data) continue;
    result.push({
      fileName: att.filename || 'attachment',
      mimeType: inferMimeType(att.filename, att.mimeType),
      data: att.data,
    });
  }
  return result;
}

/**
 * Build the additional instructions block for the claw agent based on feature flags.
 */
// NOTE: Attached context (channels/tickets/canvases/calls/KB items the user
// picks via the "@" menu) is intentionally NOT described here. claw-auth
// resolves those items to fresh data and injects a dedicated "# Attached
// context" block into `context` (see agentChatContextService.buildAttachedContextPayload).
// Routing them through additionalInstructions instead would bury them under a
// "## Additional Instructions" heading and duplicate that block.
function buildAdditionalInstructions(req: ClawRunRequest): SealedText | undefined {
  const parts: (string | SealedText)[] = [];

  if (req.approvedAction) {
    parts.push(approvedActionInstructions(req.approvedAction));
  }

  if (req.researchContext) {
    parts.push(
      `You have access to the query-codebase and review-pull-request tools for codebase analysis. ` +
        `The user has selected "${req.researchContext.name}" ${req.researchContext.type} for research. ` +
        `Use these tools when the user asks about code, repositories, technical implementation, or needs a PR review.`
    );
  }
  if (req.createCanvasEnabled) {
    parts.push(
      `You MUST create a canvas document with your response using the spaces-create-canvas tool (available in the spaces subagent). ` +
        `After completing your analysis, call spaces-create-canvas with a descriptive title and your complete response formatted in markdown. ` +
        `After the tool returns, include the canvas URL in your response so the user can click on it. ` +
        `This is MANDATORY - the user requires the output in a canvas document with a clickable link.`
    );
  }
  if (req.webSearchEnabled) {
    parts.push(
      `The user has enabled web search. You have access to the web-search tool to find current information from the internet. ` +
        `Use it when the user asks about recent events, current data, or any topic requiring up-to-date information beyond your training data.`
    );
  }
  if (req.deepResearchEnabled) {
    parts.push(
      `The user has enabled deep research. You have access to the deep-research tool for comprehensive multi-step research. ` +
        `Use it for complex research questions that require thorough investigation, multiple sources, and a detailed report. ` +
        `This tool takes 1-10 minutes to complete and generates a comprehensive report.`
    );
  }
  if (req.dashboardContext) {
    parts.push(req.dashboardContext);
  }

  return parts.length > 0
    ? parts.flatMap((part, index) => [...(index > 0 ? ['\n\n'] : []), ...(typeof part === 'string' ? [part] : part)])
    : undefined;
}

/**
 * A run's text field as one JSON value: plain text when it holds no sealed part, else one box
 * (joinText compose), since the egress gateway opens only whole values.
 */
async function runTextValue(text: string | SealedText, workspaceId: string | undefined, field: string) {
  if (typeof text === 'string') return text;
  if (!holdsSealed(text)) return text.join('');
  if (!workspaceId) throw new Error(`[ClawAgentService] ${field} holds sealed text but the run names no workspace`);
  return sealedTextValue(text, { workspaceId });
}

/** Forwarded from the browser to claw-auth: its transit key, and its device's signature approving the run. */
const CLAW_TRANSIT_KEY_HEADER = 'x-claw-transit-key';
const CLAW_DEVICE_SIGNATURE_HEADER = 'x-claw-device-signature';
/** One header value of sane size (claw-auth's lib/transit.ts parses it fully). */
const BrowserRunHeaderValue = z.string().min(1).max(4096).optional().catch(undefined);
/** The browser's transit headers: each forwarded when it is one non-empty value. */
const TransitRequestHeaders = z.object({
  [CLAW_TRANSIT_KEY_HEADER]: BrowserRunHeaderValue,
  [CLAW_DEVICE_SIGNATURE_HEADER]: BrowserRunHeaderValue,
});

/**
 * The browser's transit key and device signature from an incoming request, to relay with a run
 * start: claw-auth hands the signature to its data plane, which starts the run only with it.
 * Only these two headers, each a single string of sane length.
 */
export function browserRunHeaders(
  headers: Record<string, string | string[] | undefined> | undefined
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(TransitRequestHeaders.parse(headers ?? {})).filter(
      (e): e is [string, string] => e[1] !== undefined
    )
  );
}
/** claw-auth's `meta` event, as a transit browser needs it to open history. */
/** A transit run's citation tokens on claw-auth's `done` event. */
const ClawCitationTokens = z.object({ citationTokens: z.array(z.string()) });

/**
 * Stream a claw agent run to the provided Express Response (SSE).
 *
 * An optional AbortSignal lets the caller tear down the upstream fetch when
 * the dashboard's SSE connection drops (or it explicitly cancels mid-run).
 * Without it, claw-auth would keep its own connection to claw open while
 * we hold the SSE socket on res — wasting work and leaving partial state
 * un-persisted because the `done` callback never reaches us.
 */
export async function runClawAgentStream(
  req: { headers?: { cookie?: string } & Record<string, string | string[] | undefined>; user?: { id: string; workspaceId: string; memberId: string } },
  res: Response,
  request: ClawRunRequest,
  opts: {
    signal?: AbortSignal;
    /** Forward debugger frames (`debug_event`, `debug_artifacts_ready`). The
     *  dashboard draws them; SDK callers have no debugger, so it passes false. */
    includeDebug?: boolean;
    /** How long to hold for late follow-ups after a followUpsPending done.
     *  Tests shrink it; production keeps the default. */
    followUpsWaitMs?: number;
  } = {}
): Promise<ClawRunStreamResult> {
  const includeDebug = opts.includeDebug !== false;
  // Flipped to the canonical v2 run-start: POST /claw/api/v2/runs, answer on
  // the T-08 events stream. The frames this function WRITES are unchanged
  // (clawAgentServiceV2Stream.test.ts pins the translation). Identity travels
  // only as the delegation credential (purpose 'chat'); `instant` and the
  // agentConfig webSearch/deepResearch echoes are dropped as proven dead. One
  // behavior change on purpose: a dropped dashboard connection no longer tears
  // down the run — the answer persists server-side; explicit cancel still cancels.
  const clawConversationId = request.sessionId || `chat-${randomUUID()}`;

  logger.info(`[ClawAgentService] v2 run-start for ${request.agentSlug}`, {
    userId: request.userId,
    conversationId: clawConversationId,
  });

  const normalizedAttachments = normalizeAttachmentsForRun(request.attachments);
  // Sealed parts (SDLC context, artifact titles) resolve to one value here —
  // the v2 door takes a plain string (delegation-gated additionalInstructions).
  const additionalInstructionsText = buildAdditionalInstructions(request);
  const additionalInstructions = additionalInstructionsText
    ? await runTextValue(additionalInstructionsText, request.spacesWorkspaceId, 'additionalInstructions')
    : undefined;

  // Branching: same split the legacy payload performed (one parentMessageId
  // slot, interpreted per isRegenerate).
  const parentUserMessageId = request.isRegenerate ? request.parentMessageId : undefined;
  const parentAssistantMessageId =
    request.parentAssistantMessageId ??
    (!request.isRegenerate ? request.parentMessageId : undefined);

  const payload: Record<string, unknown> = {
    agent: request.agentSlug,
    input: { text: request.query },
    conversation: { id: clawConversationId },
    source: { type: 'chat' },
    ...(request.provider && { provider: request.provider }),
    ...(request.providerOverride && { providerOverride: request.providerOverride }),
    ...(request.channelId && { channelId: request.channelId }),
    ...(request.canvasIds?.length && { canvasIds: request.canvasIds }),
    ...(request.ticketIds?.length && { ticketIds: request.ticketIds }),
    ...(request.callIds?.length && { callIds: request.callIds }),
    ...(request.attachedContext?.length && { attachedContext: request.attachedContext }),
    ...(normalizedAttachments.length > 0 && { attachments: normalizedAttachments }),
    ...(request.webSearchEnabled && { webSearchEnabled: true }),
    ...(request.deepResearchEnabled && { deepResearchEnabled: true }),
    ...(request.researchContext && { researchContext: request.researchContext }),
    ...(request.thinkingLevel && { thinkingLevel: request.thinkingLevel }),
    ...(request.speed && { speed: request.speed }),
    ...(request.studioMode && { studioMode: request.studioMode }),
    ...(request.sandboxMode && { sandboxMode: request.sandboxMode }),
    ...(request.designArtifactAttachmentId && {
      designArtifactAttachmentId: request.designArtifactAttachmentId,
    }),
    ...(request.designSelection !== undefined && { designSelection: request.designSelection }),
    ...(request.pageSelection !== undefined && { pageSelection: request.pageSelection }),
    ...(request.openItems !== undefined && { openItems: request.openItems }),
    // The cmd+K / surface scalars, as the NAMED fields the canonical path turns
    // into the server-built agentConfig entries claw reads. The client-built
    // agentConfig object is gone — v2 refuses it.
    ...(request.answerScope && { answerScope: request.answerScope }),
    ...(request.answerContext && { answerContext: request.answerContext }),
    ...(config.xyneAiExtended.url && { extendedAiUrl: config.xyneAiExtended.url }),
    ...(request.conversationId && { spacesConversationId: request.conversationId }),
    ...(request.canvasId && { canvasId: request.canvasId }),
    ...(request.dataSourceId && { dataSourceId: request.dataSourceId }),
    ...(request.draftId && { draftId: request.draftId }),
    ...(request.focusedComponentId && { focusedComponentId: request.focusedComponentId }),
    ...(additionalInstructions && { additionalInstructions }),
    ...(request.generateFollowUpSuggestions === true && { generateFollowUpSuggestions: true }),
    ...(request.generateTitle === false && { generateTitle: false }),
    ...(request.isRegenerate && { isRegenerate: true }),
    ...(request.isEditUserMessage && { isEditUserMessage: true }),
    ...(parentUserMessageId && { parentUserMessageId }),
    ...(parentAssistantMessageId && { parentAssistantMessageId }),
    ...(request.editedUserMessageId && { editedUserMessageId: request.editedUserMessageId }),
  };

  const cookieHeader = extractCookieHeader(req);
  // The debugger must become visible when this request starts, not after
  // claw-auth has accepted the run. The later `start` event still supplies the
  // trace id.
  if (includeDebug) {
    res.write(
      `data: ${JSON.stringify({
        type: 'debug_event',
        debugEvent: {
          seq: 1,
          at: new Date().toISOString(),
          kind: 'session_start',
          data: {
            conversationId: clawConversationId,
            agentSlug: request.agentSlug,
            userId: request.userId,
            provider: request.provider,
            task: request.query,
          },
        },
      })}\n\n`
    );
    if (typeof (res as any).flush === 'function') (res as any).flush();
  }

  // Transit: deltas and tool cards then pass through here as ciphertext and markers.
  const transitHeader = browserRunHeaders(req.headers);
  const transitKey = transitHeader[CLAW_TRANSIT_KEY_HEADER];

  // The events stream opens BEFORE the start (a brand-new conversation passes
  // the ACL as `absent`), so no frame can fall between the 202 and the
  // subscription — a gap the single legacy SSE never had.
  const eventsAbort = new AbortController();
  const onCallerAbort = () => eventsAbort.abort();
  if (opts.signal) {
    if (opts.signal.aborted) eventsAbort.abort();
    else opts.signal.addEventListener('abort', onCallerAbort, { once: true });
  }
  const eventsUrl = `${getClawBaseUrl()}/claw/api/v2/conversations/${encodeURIComponent(clawConversationId)}/events`;
  const openEvents = (lastEventId?: string) =>
    clawFetch(eventsUrl, {
      method: 'GET',
      headers: {
        Accept: 'text/event-stream',
        ...cookieHeader,
        ...extractUserIdHeader(request.userId, request.spacesWorkspaceId, 'chat'),
        // The token Claw calls /internal/claw/user/... with, as this user.
        ...clawUserTokenHeader(req.user),
        ...(lastEventId ? { 'Last-Event-ID': lastEventId } : {}),
      },
      signal: eventsAbort.signal,
    });

  let eventsResponse: globalThis.Response;
  try {
    eventsResponse = await openEvents();
    if (!eventsResponse.ok || !eventsResponse.body) {
      const errorText = await eventsResponse.text().catch(() => '');
      throw new Error(`xyne-claw events stream returned ${eventsResponse.status}: ${errorText}`);
    }

    const startUrl = `${getClawBaseUrl()}/claw/api/v2/runs`;
    const startResponse = await clawFetch(startUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...cookieHeader,
        ...extractUserIdHeader(request.userId, request.spacesWorkspaceId, 'chat'),
        ...clawUserTokenHeader(req.user),
        ...transitHeader,
      },
      // A sealed value goes as the value it holds (the text, while nothing is encrypted).
      body: externalBody(payload),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    if (!startResponse.ok) {
      const errorText = await startResponse.text();
      throw new Error(`xyne-claw returned ${startResponse.status}: ${errorText}`);
    }
    const accepted = (await startResponse.json()) as {
      data?: { runId?: string; conversationId?: string; userMessageId?: string; assistantMessageId?: string };
    };
    const runId = accepted.data?.runId;
    const acceptedUserMessageId = accepted.data?.userMessageId;
    const assistantMessageId = accepted.data?.assistantMessageId;

    // A transit browser opens this conversation's history by agent and conversation.
    if (transitKey) {
      res.write(
        `data: ${JSON.stringify({ type: 'transit_meta', agentSlug: request.agentSlug, conversationId: clawConversationId })}\n\n`
      );
    }
    res.write(
      `data: ${JSON.stringify({ type: 'start', sessionId: clawConversationId, traceId: runId })}\n\n`
    );
    if (typeof (res as any).flush === 'function') (res as any).flush();

    const flush = () => {
      if (typeof (res as any).flush === 'function') (res as any).flush();
    };
    const emit = (frame: Record<string, unknown>) => {
      res.write(`data: ${JSON.stringify(frame)}\n\n`);
      flush();
    };
    /** chunks → one downstream frame per thinking/text fragment, partId intact. */
    const emitDeltaFrames = (
      kind: 'text' | 'reasoning',
      data: { delta?: unknown; chunks?: Array<{ type?: string; partId?: string; delta?: string }> }
    ) => {
      if (Array.isArray(data.chunks) && data.chunks.length > 0) {
        for (const chunk of data.chunks) {
          if (typeof chunk?.delta !== 'string' || !chunk.delta) continue;
          if (chunk.type === 'reasoning') {
            emit({ type: 'reasoning_delta', reasoningDelta: chunk.delta, ...(chunk.partId ? { partId: chunk.partId } : {}) });
          } else {
            emit({ type: 'delta', content: chunk.delta, ...(chunk.partId ? { partId: chunk.partId } : {}) });
          }
        }
        return;
      }
      if (typeof data.delta !== 'string' || !data.delta) return;
      if (kind === 'reasoning') emit({ type: 'reasoning_delta', reasoningDelta: data.delta });
      else emit({ type: 'delta', content: data.delta });
    };

    let eventCount = 0;
    let lastEventId: string | undefined;
    let completed = false;
    let awaitingFollowUps = false;
    // The legacy stream held past `done` while follow-ups generated; cap the
    // equivalent wait so a lost late callback cannot hold this response forever.
    let followUpsDeadline: ReturnType<typeof setTimeout> | undefined;

    readLoop: for (;;) {
      const reader = eventsResponse.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let eventType = '';
      let eventData = '';
      let reauth = false;
      try {
        for (;;) {
          if (opts.signal?.aborted) break readLoop;
          const { done: streamDone, value } = await reader.read();
          if (streamDone) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (trimmed.startsWith('id:')) {
              lastEventId = trimmed.slice(3).trim();
              continue;
            }
            if (trimmed.startsWith('event:')) {
              eventType = trimmed.slice(6).trim();
              continue;
            }
            if (trimmed.startsWith('data:')) {
              eventData = trimmed.slice(5).trim();
              continue;
            }
            if (trimmed !== '') continue;
            // Blank line: the frame is complete.
            if (!eventType || !eventData) {
              eventType = '';
              eventData = '';
              continue;
            }
            let parsed: Record<string, unknown>;
            try {
              parsed = JSON.parse(eventData) as Record<string, unknown>;
            } catch {
              logger.warn('[ClawAgentService] Failed to parse v2 SSE data:', eventData);
              eventType = '';
              eventData = '';
              continue;
            }
            eventCount++;
            const frameType = eventType;
            eventType = '';
            eventData = '';

            if (frameType === 'open' || frameType === 'snapshot' || frameType === 'label') {
              // `open`/`snapshot` are the viewer bootstrap; `label` frames the
              // legacy client also received and never forwarded.
              continue;
            }
            if (frameType === 'text') {
              emitDeltaFrames('text', parsed as { delta?: unknown; chunks?: [] });
            } else if (frameType === 'reasoning') {
              emitDeltaFrames('reasoning', parsed as { delta?: unknown; chunks?: [] });
            } else if (frameType === 'tool') {
              emit({ type: 'tool_invocation', toolInvocation: (parsed as { toolInvocation?: unknown }).toolInvocation });
            } else if (frameType === 'plan') {
              emit({
                type: 'plan',
                todos: (parsed as { todos?: unknown }).todos,
                ...((parsed as { title?: unknown }).title ? { title: (parsed as { title?: unknown }).title } : {}),
              });
            } else if (frameType === 'attachment') {
              emit({ type: 'attachment', attachment: (parsed as { attachment?: unknown }).attachment });
            } else if (frameType === 'ui_flow') {
              emit({ type: 'ui_flow', flow: attachXyneAiFlowToken((parsed as { flow?: unknown }).flow, request.userId) });
            } else if (frameType === 'debug') {
              const debugEvent = (parsed as { debugEvent?: { kind?: string } }).debugEvent;
              if (includeDebug && debugEvent?.kind !== 'session_start') {
                emit({ type: 'debug_event', debugEvent });
              }
            } else if (frameType === 'follow_ups') {
              const msgId = (parsed as { messageId?: unknown }).messageId;
              if (assistantMessageId && typeof msgId === 'string' && msgId !== assistantMessageId) continue;
              emit({
                type: 'follow_ups',
                followUpSuggestions: (parsed as { suggestions?: unknown }).suggestions,
                ...(typeof msgId === 'string' ? { messageId: msgId } : {}),
              });
              if (awaitingFollowUps) break readLoop;
            } else if (frameType === 'done') {
              const d = parsed as Record<string, unknown>;
              // Conversation-scoped stream: only OUR turn's finalization ends it.
              if (assistantMessageId && typeof d['messageId'] === 'string' && d['messageId'] !== assistantMessageId) {
                continue;
              }
              const followUpSuggestions = Array.isArray(d['followUpSuggestions']) ? (d['followUpSuggestions'] as unknown[]) : undefined;
              logger.info('[follow-ups] forwarding completion', {
                conversationId: clawConversationId,
                received: followUpSuggestions?.length ?? 0,
              });
              emit({
                type: 'complete',
                sessionId: clawConversationId,
                content: d['content'],
                status: d['status'],
                ...(d['messageId'] || assistantMessageId ? { messageId: d['messageId'] ?? assistantMessageId } : {}),
                // Regenerates create no user message; the 202 is the authority.
                ...(acceptedUserMessageId ? { userMessageId: acceptedUserMessageId } : {}),
                ...(d['parentId'] ? { parentId: d['parentId'] } : {}),
                ...(Array.isArray(d['attachments']) && (d['attachments'] as unknown[]).length ? { attachments: d['attachments'] } : {}),
                ...(Array.isArray(d['pendingActions']) && (d['pendingActions'] as unknown[]).length ? { pendingActions: d['pendingActions'] } : {}),
                ...(followUpSuggestions?.length ? { followUpSuggestions } : {}),
                ...(d['followUpsPending'] === true ? { followUpsPending: true } : {}),
                ...(Array.isArray(d['parts']) ? { parts: d['parts'] } : {}),
                ...ClawCitationTokens.safeParse(d).data,
              });
              completed = true;
              if (d['followUpsPending'] === true && !followUpSuggestions?.length) {
                awaitingFollowUps = true;
                followUpsDeadline = setTimeout(() => eventsAbort.abort(), opts.followUpsWaitMs ?? 90_000);
                continue;
              }
              break readLoop;
            } else if (frameType === 'error') {
              emit({ type: 'error', error: (parsed as { error?: unknown }).error || 'Unknown error' });
              if ((parsed as { fatal?: unknown }).fatal === true) break readLoop;
            } else if (frameType === 'reauth') {
              reauth = true;
              break;
            } else {
              logger.warn(`[ClawAgentService] Unknown v2 SSE event type: ${frameType}`);
            }
          }
          if (reauth) break;
        }
      } catch (err) {
        // Our own teardown (the follow-ups deadline, or the caller's abort
        // propagated onto eventsAbort) rejects the pending read — that is a
        // clean end, not a stream failure. Anything else still throws.
        if (!eventsAbort.signal.aborted) throw err;
      } finally {
        try {
          reader.releaseLock();
        } catch {
          /* already released */
        }
      }
      if (reauth && !opts.signal?.aborted) {
        // T-08 caps a stream's lifetime; Last-Event-ID resumes with nothing lost.
        eventsResponse = await openEvents(lastEventId);
        if (!eventsResponse.ok || !eventsResponse.body) break;
        continue;
      }
      break;
    }

    if (followUpsDeadline) clearTimeout(followUpsDeadline);
    if (opts.signal?.aborted && !completed) {
      logger.info(`[ClawAgentService] Stream aborted by caller (events=${eventCount})`);
      return { success: false, sessionId: clawConversationId, error: 'aborted' };
    }
    logger.info(`[ClawAgentService] Stream complete, events=${eventCount}`);
    return { success: true, sessionId: clawConversationId };
  } finally {
    eventsAbort.abort();
    if (opts.signal) opts.signal.removeEventListener('abort', onCallerAbort);
  }
}

/**
 * Cancel an in-flight claw agent run by sessionId.
 *
 * Forwards to claw-auth's `/run/stream/cancel`, which validates ownership and
 * calls claw's `/run/:sessionId/cancel`. Claw aborts the run's AbortController,
 * the agent loop throws RunCancelledError, and the resulting `done` frame with
 * status="cancelled" carries the partial assistant text + tool invocations so
 * the message store gets the in-flight state instead of nothing.
 */
export async function cancelClawAgentRun(
  req: { headers?: { cookie?: string } },
  userId: string,
  sessionId: string,
  workspaceId?: string
): Promise<{ success: boolean; status: string; error?: string }> {
  const url = `${getClawBaseUrl()}/claw/api/v1/run/stream/cancel`;
  try {
    const response = await clawFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...extractUserIdHeader(userId, workspaceId),
        ...extractCookieHeader(req),
      },
      body: JSON.stringify({ sessionId }),
    });
    const json = (await response.json().catch(() => ({}))) as {
      success?: boolean;
      data?: { status?: string };
      error?: string;
    };
    if (!response.ok || !json.success) {
      const error = json.error ?? `Cancel failed: HTTP ${response.status}`;
      logger.warn(`[ClawAgentService] cancelClawAgentRun ${sessionId}: ${error}`);
      return { success: false, status: 'unknown', error };
    }
    return { success: true, status: json.data?.status ?? 'cancelled' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`[ClawAgentService] cancelClawAgentRun ${sessionId} failed: ${msg}`);
    return { success: false, status: 'unknown', error: msg };
  }
}

// ============================================================================
// Conversations
// ============================================================================

// Raw agent structure from xyne-claw-auth API
interface RawClawAgent {
  slug: string;
  name: string;
  color?: string;
  description?: string;
  config?: {
    tools?: {
      subagents?: string[];
    };
  };
  tools?: Array<{
    id: string;
    agentId: string;
    toolId: string;
    permission: string;
    tool?: { name: string; slug?: string; description?: string; source?: string };
  }>;
  skills?: Array<{
    id: string;
    agentId: string;
    skillId: string;
    skill?: { name: string; slug?: string; label?: string };
  }>;
  /** Claw-auth's `INCLUDE_TOOLS_SKILLS` always loads collections + kbScope. */
  kbScope?: string;
  collections?: Array<{ id: string; agentId: string; collectionId: string; fileId: string | null }>;
  /** Top-level in the light-list response (agents.ts's lightAgentProjection
   *  derives it from config.instantAgent, but doesn't expose config itself). */
  instantAgent?: boolean;
  /** The Spaces app and the bot user claw-auth recorded when installing it. */
  spacesAppId?: string | null;
  spacesAppUserId?: string | null;
}

/**
 * Each agent's bot user in this workspace, by Spaces app id. Every workspace
 * install mints its own bot user, so claw-auth's single `spacesAppUserId` is
 * right only for the workspace it was installed from.
 */
async function botUsersByAppId(
  appIds: string[],
  workspaceId: string | undefined
): Promise<Map<string, string>> {
  if (!workspaceId || appIds.length === 0) return new Map();
  try {
    const installs = await db.installedApps.findMany({
      where: { appId: { in: appIds }, workspaceId },
      select: { appId: true, userId: true },
    });
    return new Map(installs.map((install) => [install.appId, install.userId]));
  } catch (err) {
    logger.error('[ClawAgentService] bot user lookup failed:', err);
    return new Map();
  }
}

export async function listAccessibleClawAgents(req: {
  headers?: { cookie?: string };
  userId: string;
  workspaceId?: string;
}): Promise<{ success: boolean; data: AccessibleClawAgent[] }> {
  const url = `${getClawBaseUrl()}/claw/api/v1/agents?userId=${encodeURIComponent(req.userId)}`;
  const response = await clawFetch(url, {
    headers: {
      ...extractUserIdHeader(req.userId),
      ...extractCookieHeader(req),
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    logger.error(`[ClawAgentService] listAccessibleAgents failed: ${response.status} ${errorText}`);
    throw new Error('Failed to fetch accessible agents');
  }

  const result = (await response.json()) as { success: boolean; data: RawClawAgent[] };

  // Resolve every grant's collectionId to its ROOT collection id. Claw-auth
  // stores the file's IMMEDIATE parent collection — which can be a sub-folder.
  // The dashboard's ask-ai picker only lists ROOT collections (Zero's
  // scopedCollections filters parentId IS NULL), so without this resolution a
  // sub-folder grant never matches anything in the picker. One batched query
  // covers every grant across every agent.
  const allGrantCollectionIds = new Set<string>();
  for (const a of result.data) {
    for (const c of a.collections ?? []) {
      if (c.collectionId) allGrantCollectionIds.add(c.collectionId);
    }
  }
  const rootByCollectionId = new Map<string, string>();
  if (allGrantCollectionIds.size > 0) {
    const rows = await db.collection.findMany({
      where: { id: { in: Array.from(allGrantCollectionIds) } },
      select: { id: true, rootCollectionId: true },
    });
    for (const r of rows) {
      // For a row that IS a root, rootCollectionId is null — its own id is the root.
      rootByCollectionId.set(r.id, r.rootCollectionId ?? r.id);
    }
  }

  const botUserByAppId = await botUsersByAppId(
    result.data.map((agent) => agent.spacesAppId).filter((id): id is string => Boolean(id)),
    req.workspaceId
  );

  // Transform raw agent data to extract tool/skill/subagent names from nested structures
  const transformedData: AccessibleClawAgent[] = result.data.map((agent) => {
    const botUserId =
      (agent.spacesAppId ? botUserByAppId.get(agent.spacesAppId) : undefined) ??
      agent.spacesAppUserId ??
      undefined;
    return {
      slug: agent.slug,
      name: agent.name,
      color: agent.color || '#6366f1',
      description: agent.description,
      // Extract tool slugs from nested AgentTool -> Tool structure (matches xyne-claw dashboard)
      tools: agent.tools
        ?.map((at) => at.tool?.slug || at.tool?.name || at.toolId)
        .filter((n): n is string => Boolean(n)),
      // Extract skill names from nested AgentSkill -> Skill structure
      skills: agent.skills
        ?.map((as) => as.skill?.name || as.skill?.label || as.skillId)
        .filter((n): n is string => Boolean(n)),
      // Subagents are stored in agent.config.tools.subagents (matches xyne-claw dashboard)
      subagents: agent.config?.tools?.subagents ?? [],
      // KB scoping — passed through so the dashboard's ask-ai v2 context
      // picker can filter the collections list to what the agent can read.
      // Anything other than the two known literals normalizes to COLLECTIONS
      // (the safe default).
      kbScope: agent.kbScope === 'USER' ? 'USER' : 'COLLECTIONS',
      // Keep `collectionId` as the original (the file's IMMEDIATE parent
      // collection — possibly a sub-folder) AND surface a resolved
      // `rootCollectionId`. The top-level picker filters on root; the
      // in-collection drill-down (sub-folders / files) needs the immediate
      // parent to know which folders contain a granted file. Unknown ids
      // fall back to the raw id — they still won't match anything but at
      // least they don't get silently dropped from the wire response.
      collections: (agent.collections ?? []).map((c) => ({
        collectionId: c.collectionId,
        fileId: c.fileId,
        rootCollectionId: rootByCollectionId.get(c.collectionId) ?? c.collectionId,
      })),
      instantAgent: agent.instantAgent === true,
      ...(botUserId ? { botUserId } : {}),
    };
  });

  return { success: true, data: transformedData };
}

/**
 * Models the Ask AI composer's model picker can offer for this agent.
 *
 * Two sources, in order:
 * 1. The AGENT's shared (admin-set) LiteLLM credential — claw-auth lists them
 *    off that key's own /v1/models. Picks from this list pin provider
 *    "litellm" (they ride the agent credential). The key is never exposed.
 * 2. When the agent has no such credential (the normal production case — Ask
 *    AI runs on the keyless platform "spaces" provider), fall back to the
 *    workspace's allowed model list: the `models` table rows synced daily from
 *    LiteLLM (modelSyncService), with the org LLM credential's defaultModel as
 *    the "Recommended" label. Picks from this list pin provider "spaces",
 *    which claw-auth applies through the agent's modelSettings.model.
 *
 * `pinProvider` tells the composer which providerOverride.provider a pick must
 * be sent with — a "litellm" pin silently no-ops for agents without the
 * credential, and vice versa a "spaces" pin would bypass an agent's own key.
 */
export async function warmClawAgent(
  req: { headers?: { cookie?: string }; userId: string },
  agentSlug: string
): Promise<void> {
  const url = `${getClawBaseUrl()}/claw/api/v1/agent-warm/${encodeURIComponent(agentSlug)}`;
  const response = await clawFetch(url, {
    method: 'POST',
    headers: {
      ...clawServiceHeaders('POST', url),
      ...extractUserIdHeader(req.userId),
      ...extractCookieHeader(req),
    },
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok && response.status !== 404) {
    logger.warn(`[ClawAgentService] agent warm-up returned ${response.status}`);
  }
}

export async function listClawAgentModels(
  req: { headers?: { cookie?: string }; userId: string },
  agentSlug?: string,
  workspaceId?: string
): Promise<{
  success: boolean;
  data: ClawAgentModel[];
  defaultModel: string | null;
  pinProvider: 'litellm' | 'spaces';
  recommendedId?: string;
  /** `defaultModel`'s people-facing name. */
  defaultModelName?: string | null;
}> {
  const slug = agentSlug || 'ask-ai';
  const url = `${getClawBaseUrl()}/claw/api/v1/agent-chat/${encodeURIComponent(slug)}/litellm-models`;
  try {
    const response = await clawFetch(url, {
      headers: {
        ...clawServiceHeaders('GET', url),
        ...extractUserIdHeader(req.userId),
        ...extractCookieHeader(req),
      },
    });
    if (response.ok) {
      const result = (await response.json()) as {
        success: boolean;
        data: ClawAgentModel[];
        defaultModel?: string | null;
        pinProvider?: 'litellm' | 'spaces';
        recommendedId?: string;
        defaultModelName?: string | null;
      };
      if (result.success && (result.data ?? []).length > 0) {
        return {
          success: true,
          data: result.data,
          defaultModel: result.defaultModel ?? null,
          defaultModelName: result.defaultModelName ?? null,
          // claw-auth says which provider a pick must pin: "litellm" when the
          // list came off the agent's own credential, "spaces" when it fell
          // back to the platform allowed list. Old claw-auth omits the field
          // and only ever served the credential list — default "litellm".
          pinProvider: result.pinProvider ?? 'litellm',
          ...(result.recommendedId ? { recommendedId: result.recommendedId } : {}),
        };
      }
      if (result.success) {
        // Deliberate empty answer (no credential AND no platform list on the
        // claw side) — the workspace's synced allowed list may still serve.
        return listWorkspaceAllowedModels(workspaceId);
      }
    } else {
      const errorText = await response.text();
      logger.error(`[ClawAgentService] listAgentModels claw-auth leg failed: ${response.status} ${errorText}`);
    }
  } catch (err) {
    logger.error('[ClawAgentService] listAgentModels claw-auth leg error:', err);
  }
  // Transport failure / 5xx: we cannot know whether the agent has its own
  // LiteLLM credential, so offering the platform list here would let a pick
  // bypass that key ("spaces" pins outrank it). Hide the picker instead.
  return { success: true, data: [], defaultModel: null, pinProvider: 'litellm' };
}

/**
 * Platform fallback for the model picker: the workspace's allowed LiteLLM
 * models from the `models` table (synced daily by modelSyncService) plus the
 * org LLM credential's defaultModel. Fail-soft — a missing sync or credential
 * yields an empty list / null default, and the picker simply hides.
 */
async function listWorkspaceAllowedModels(workspaceId?: string): Promise<{
  success: boolean;
  data: ClawAgentModel[];
  defaultModel: string | null;
  pinProvider: 'spaces';
}> {
  let data: ClawAgentModel[] = [];
  let defaultModel: string | null = null;
  const effectiveWorkspaceId = workspaceId ?? config.defaultWorkspaceId;
  try {
    const rows = await db.model.findMany({
      // The models table is workspace-scoped; without the filter this would
      // leak another workspace's allowed list.
      where: { provider: 'litellm-api', workspaceId: effectiveWorkspaceId },
      select: { name: true },
      orderBy: { name: 'asc' },
    });
    data = rows.map((r) => ({ id: r.name, name: r.name }));
  } catch (err) {
    logger.error('[ClawAgentService] listWorkspaceAllowedModels db error:', err);
  }
  try {
    const credential = await orgLLMCredentialService.getCredentialByWorkspaceId(
      effectiveWorkspaceId,
      OrgLLMServiceAccountPurpose.DEFAULT,
    );
    // The sync strips claude/gemini from the table; a default naming a model
    // that is not in the menu could never be re-selected once un-picked.
    const candidate = credential?.defaultModel ?? null;
    defaultModel = candidate && data.some((m) => m.id === candidate) ? candidate : null;
  } catch (err) {
    logger.error('[ClawAgentService] listWorkspaceAllowedModels credential error:', err);
  }
  return { success: true, data, defaultModel, pinProvider: 'spaces' };
}

export interface ClawConversationListQuery {
  /** Keep only the conversations this agent answered in. */
  agentSlug?: string;
  /** Title search. */
  q?: string;
  /** Rows per page (claw-auth default 50, max 100). */
  limit?: string;
  /** `nextCursor` of the previous page. */
  cursor?: string;
  /** A chat project id to list, or the literal `none` for unfiled chats.
   *  Filtered inside claw-auth's query, so paging stays correct. */
  projectId?: string;
  /** One agent's whole list, unpaged — what dashboard builds from before
   *  allAgents=1 expect. Needs `agentSlug`. */
  fullAgentList?: boolean;
}

export interface ClawConversationListResponse {
  success: boolean;
  data: ClawConversationSummary[];
  /** Pass back as `cursor` for the next page; null on the last one. */
  nextCursor?: string | null;
  /** Every agent in the history with its conversation count. */
  agents?: Array<{ slug: string; count: number }>;
  /** Chats per project for the sidebar, keyed by project id. NOT narrowed by
   *  `projectId` — every project's total, while one of them is open. */
  projectCounts?: Record<string, number>;
}

/** The user's chat history (claw-auth lib/multi-agent-chat.ts). */
export async function listClawConversations(
  req: { headers?: { cookie?: string }; userId: string },
  query: ClawConversationListQuery = {}
): Promise<ClawConversationListResponse> {
  const params = new URLSearchParams({ userId: req.userId });
  let path = '/claw/api/v1/agent-chat/conversations';
  if (query.fullAgentList && query.agentSlug) {
    path = `/claw/api/v1/agent-chat/${encodeURIComponent(query.agentSlug)}/conversations`;
  } else {
    for (const key of ['agentSlug', 'q', 'limit', 'cursor', 'projectId'] as const) {
      const value = query[key];
      if (value) params.set(key, value);
    }
  }
  const response = await clawFetch(`${getClawBaseUrl()}${path}?${params.toString()}`, {
    headers: {
      ...extractUserIdHeader(req.userId),
      ...extractCookieHeader(req),
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    logger.error(`[ClawAgentService] listConversations failed: ${response.status} ${errorText}`);
    // Carries the status so an unknown `?projectId=` surfaces as 404 rather
    // than an outage. A plain Error here made the controller's ClawRequestError
    // branch unreachable and every failure read as 503.
    throw new ClawRequestError(
      clawErrorMessage(errorText) ?? 'Failed to fetch conversations',
      response.status
    );
  }

  return (await response.json()) as ClawConversationListResponse;
}

export async function getClawConversationMessages(
  req: { headers?: { cookie?: string }; userId: string },
  convId: string,
  agentSlug?: string,
  scope?: ClawConversationScope
): Promise<ClawMessagesResponse> {
  const slug = agentSlug || 'ask-ai';
  const url = `${getClawBaseUrl()}/claw/api/v1/agent-chat/${encodeURIComponent(slug)}/chat/${encodeURIComponent(convId)}/messages${scopeQuery(scope)}`;
  const response = await clawFetch(url, {
    headers: {
      ...extractUserIdHeader(req.userId),
      ...extractCookieHeader(req),
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    logger.error(`[ClawAgentService] getMessages failed: ${response.status} ${errorText}`);
    throw new Error('Failed to fetch messages');
  }

  return (await response.json()) as ClawMessagesResponse;
}

export async function listClawConversationArtifacts(
  req: { headers?: { cookie?: string }; userId: string },
  convId: string
): Promise<{ success: boolean; artifacts: unknown[] }> {
  const url = `${getClawBaseUrl()}/claw/api/v1/conversation-artifacts?conversationId=${encodeURIComponent(convId)}`;
  const response = await clawFetch(url, {
    headers: {
      ...extractUserIdHeader(req.userId),
      ...extractCookieHeader(req),
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    logger.error(`[ClawAgentService] listConversationArtifacts failed: ${response.status} ${errorText}`);
    throw new Error('Failed to fetch conversation artifacts');
  }

  return (await response.json()) as { success: boolean; artifacts: unknown[] };
}

export async function getClawConversationArtifact(
  req: { headers?: { cookie?: string }; userId: string },
  artifactId: string
): Promise<{ success: boolean; artifact: unknown }> {
  const url = `${getClawBaseUrl()}/claw/api/v1/conversation-artifacts/${encodeURIComponent(artifactId)}`;
  const response = await clawFetch(url, {
    headers: {
      ...extractUserIdHeader(req.userId),
      ...extractCookieHeader(req),
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    logger.error(`[ClawAgentService] getConversationArtifact failed: ${response.status} ${errorText}`);
    throw new Error('Failed to fetch artifact');
  }

  return (await response.json()) as { success: boolean; artifact: unknown };
}

export async function clawArtifactComments(
  req: { headers?: { cookie?: string }; userId: string },
  artifactId: string,
): Promise<unknown> {
  const url = `${getClawBaseUrl()}/claw/api/v1/conversation-artifacts/${encodeURIComponent(artifactId)}/comments`;
  const response = await clawFetch(url, {
    headers: { ...extractUserIdHeader(req.userId), ...extractCookieHeader(req) },
  });
  if (!response.ok) {
    const errorText = await response.text();
    logger.error(`[ClawAgentService] artifactComments failed: ${response.status} ${errorText}`);
    throw new Error('Failed to list artifact comments');
  }
  return response.json();
}

export async function addClawArtifactComment(
  req: { headers?: { cookie?: string }; userId: string },
  artifactId: string,
  payload: { body: string; anchor?: unknown },
): Promise<unknown> {
  const url = `${getClawBaseUrl()}/claw/api/v1/conversation-artifacts/${encodeURIComponent(artifactId)}/comments`;
  const response = await clawFetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...extractUserIdHeader(req.userId),
      ...extractCookieHeader(req),
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const errorText = await response.text();
    logger.error(`[ClawAgentService] addArtifactComment failed: ${response.status} ${errorText}`);
    throw new Error('Failed to add the comment');
  }
  return response.json();
}

export async function resolveClawArtifactComment(
  req: { headers?: { cookie?: string }; userId: string },
  artifactId: string,
  commentId: string,
  resolved: boolean,
): Promise<unknown> {
  const url = `${getClawBaseUrl()}/claw/api/v1/conversation-artifacts/${encodeURIComponent(artifactId)}/comments/${encodeURIComponent(commentId)}`;
  const response = await clawFetch(url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      ...extractUserIdHeader(req.userId),
      ...extractCookieHeader(req),
    },
    body: JSON.stringify({ resolved }),
  });
  if (!response.ok) {
    const errorText = await response.text();
    logger.error(`[ClawAgentService] resolveArtifactComment failed: ${response.status} ${errorText}`);
    throw new Error('Failed to update the comment');
  }
  return response.json();
}

export async function updateClawConversationArtifact(
  req: { headers?: { cookie?: string }; userId: string },
  artifactId: string,
  patch: { title?: string; pinned?: boolean; status?: string }
): Promise<{ success: boolean; artifact: unknown }> {
  const url = `${getClawBaseUrl()}/claw/api/v1/conversation-artifacts/${encodeURIComponent(artifactId)}`;
  const response = await clawFetch(url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      ...extractUserIdHeader(req.userId),
      ...extractCookieHeader(req),
    },
    body: JSON.stringify(patch),
  });

  if (!response.ok) {
    const errorText = await response.text();
    logger.error(`[ClawAgentService] updateConversationArtifact failed: ${response.status} ${errorText}`);
    throw new Error('Failed to update artifact');
  }

  return (await response.json()) as { success: boolean; artifact: unknown };
}

/**
 * Rate the claw AgentRun that produced an assistant message (👍/👎 + optional
 * comment) by proxying to claw-auth's POST /runs/by-message/:chatMessageId/rate.
 * Persists to agent_runs.rating so ask-ai v2 feedback shows in the claw metrics
 * SentimentPanel and survives reload. `chatMessageId` is the assistant message
 * id — known the instant a turn completes (no dependency on the later /messages
 * refetch that carries the run sessionId). Ownership is enforced on claw-auth.
 */
export async function rateClawRun(
  req: { headers?: { cookie?: string }; userId: string },
  chatMessageId: string,
  rating: 'up' | 'down',
  comment?: string | null
): Promise<{ success: boolean }> {
  const url = `${getClawBaseUrl()}/claw/api/v1/runs/by-message/${encodeURIComponent(chatMessageId)}/rate`;
  const response = await clawFetch(url, {
    method: 'POST',
    headers: {
      // eslint-disable-next-line @typescript-eslint/naming-convention
      'Content-Type': 'application/json',
      ...extractUserIdHeader(req.userId),
      ...extractCookieHeader(req),
    },
    body: JSON.stringify({ rating, ...(comment != null ? { comment } : {}) }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    logger.error(`[ClawAgentService] rateRun failed: ${response.status} ${errorText}`);
    throw new Error('Failed to rate run');
  }

  return (await response.json()) as { success: boolean };
}

/**
 * Proxy claw-auth's live SSE (GET /agent-chat/:slug/chat/:convId/live) VERBATIM
 * to the dashboard, so a Spaces AI tab that reloaded mid-run can re-attach and
 * stream the in-flight answer (snapshot + delta/reasoning/invocation/label/done).
 * Frames are already well-formed `event: <type>\ndata: <json>\n\n` — no re-mapping,
 * just byte passthrough. On upstream 404 (feature flag off / not found) we emit a
 * `live-disabled` frame so the client silently falls back to the static transcript.
 */
export async function streamClawConversationLive(
  req: { headers?: { cookie?: string }; userId: string },
  res: Response,
  convId: string,
  agentSlug = 'ask-ai',
  opts: { signal?: AbortSignal; scope?: ClawConversationScope } = {}
): Promise<void> {
  const url = `${getClawBaseUrl()}/claw/api/v1/agent-chat/${encodeURIComponent(agentSlug)}/chat/${encodeURIComponent(convId)}/live${scopeQuery(opts.scope)}`;
  const upstream = await clawFetch(url, {
    headers: {
      Accept: 'text/event-stream',
      ...extractUserIdHeader(req.userId),
      ...extractCookieHeader(req),
    },
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  if (upstream.status === 404) {
    if (!res.writableEnded) res.write(`event: live-disabled\ndata: {}\n\n`);
    return;
  }
  if (!upstream.ok || !upstream.body) return;
  const reader = (upstream.body as unknown as ReadableStream<Uint8Array>).getReader();
  try {
    for (;;) {
      if (opts.signal?.aborted) break;
      const { done, value } = await reader.read();
      if (done) break;
      if (res.writableEnded) break;
      if (value) {
        res.write(Buffer.from(value));
        if (typeof (res as unknown as { flush?: () => void }).flush === 'function')
          (res as unknown as { flush: () => void }).flush();
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
}

export async function deleteClawConversation(
  req: { headers?: { cookie?: string }; userId: string },
  convId: string,
  agentSlug?: string
): Promise<{ success: boolean; data: { deleted: number } }> {
  const slug = agentSlug || 'ask-ai';
  const url = `${getClawBaseUrl()}/claw/api/v1/agent-chat/${encodeURIComponent(slug)}/chat/${encodeURIComponent(convId)}`;
  const response = await clawFetch(url, {
    method: 'DELETE',
    headers: {
      ...extractUserIdHeader(req.userId),
      ...extractCookieHeader(req),
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    logger.error(`[ClawAgentService] deleteConversation failed: ${response.status} ${errorText}`);
    throw new Error('Failed to delete conversation');
  }

  return (await response.json()) as { success: boolean; data: { deleted: number } };
}

/**
 * Saves turns the dashboard answered itself (Buddy acting on screen) into a
 * direct chat as finished messages, so they show in the history. No run.
 */
export async function saveClawConversationNotes(
  req: { headers?: { cookie?: string }; userId: string },
  convId: string,
  turns: Array<{ request: string; reply: string }>,
  agentSlug?: string,
  parentId?: string
): Promise<{
  success: boolean;
  conversationId: string;
  parentId: string | null;
  messageIds: string[];
}> {
  const slug = agentSlug || 'ask-ai';
  const url = `${getClawBaseUrl()}/claw/api/v1/agent-chat/${encodeURIComponent(slug)}/chat/${encodeURIComponent(convId)}/notes`;
  const response = await clawFetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...extractUserIdHeader(req.userId),
      ...extractCookieHeader(req),
    },
    body: JSON.stringify({ turns, ...(parentId ? { parentId } : {}) }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    logger.error(`[ClawAgentService] saveNotes failed: ${response.status} ${errorText}`);
    throw new ClawNotesError(response.status);
  }

  return (await response.json()) as {
    success: boolean;
    conversationId: string;
    parentId: string | null;
    messageIds: string[];
  };
}

/** claw-auth's status for a refused save: 409 while a reply still runs, so the caller saves again later. */
export class ClawNotesError extends Error {
  constructor(readonly status: number) {
    super('Failed to save notes');
  }
}

export async function patchClawConversation(
  req: { headers?: { cookie?: string }; userId: string },
  convId: string,
  // `projectId: null` unfiles the chat and MUST survive serialization, so it is
  // an explicit null rather than an omitted key.
  patch: { title?: string; pinned?: boolean; projectId?: string | null },
  agentSlug?: string
): Promise<{
  success: boolean;
  data: { title: string | null; pinned: boolean; projectId?: string | null };
}> {
  const slug = agentSlug || 'ask-ai';
  const url = `${getClawBaseUrl()}/claw/api/v1/agent-chat/${encodeURIComponent(slug)}/chat/${encodeURIComponent(convId)}`;
  const response = await clawFetch(url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      ...extractUserIdHeader(req.userId),
      ...extractCookieHeader(req),
    },
    body: JSON.stringify(patch),
  });

  if (!response.ok) {
    const errorText = await response.text();
    logger.error(`[ClawAgentService] patchConversation failed: ${response.status} ${errorText}`);
    // A 404 here is either the conversation or, when moving, the project —
    // claw-auth deliberately does not distinguish them, so pass its wording
    // through rather than asserting which one it was.
    throw new ClawRequestError(
      response.status === 404
        ? clawErrorMessage(errorText) ?? 'Conversation not found'
        : 'Failed to update conversation',
      response.status
    );
  }

  return (await response.json()) as {
    success: boolean;
    data: { title: string | null; pinned: boolean; projectId?: string | null };
  };
}

// ---------------------------------------------------------------------------
// Chat projects (claw-auth routes/chat-projects.ts; see
// apps/xyne-claw-auth/docs/chat-projects-api.md for the contract)
//
// Every call forwards the caller's identity headers and cookie exactly as the
// conversation routes do. claw-auth answers 404 both for "no such project" and
// "not yours", deliberately — these functions preserve that rather than
// inventing a 403.
// ---------------------------------------------------------------------------

export interface ClawChatProject {
  id: string;
  ownerUserId: string;
  orgId: string;
  name: string;
  icon: string | null;
  instructions: string;
  instructionsEnabled: boolean;
  spacesProjectId: string | null;
  defaultAgentSlug: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  /** Present on list, create and get. */
  chatCount?: number;
  /** Present on get only. */
  conversationIds?: string[];
}

export interface ClawChatProjectInput {
  name?: string;
  icon?: string | null;
  instructions?: string;
  instructionsEnabled?: boolean;
  spacesProjectId?: string | null;
  defaultAgentSlug?: string | null;
}

const CHAT_PROJECTS_PATH = '/claw/api/v1/agent-chat/chat/projects';

/** One hop to claw-auth, with its status preserved on failure. */
async function clawProjectRequest<T>(
  req: { headers?: { cookie?: string }; userId: string },
  path: string,
  init: { method: string; body?: unknown },
  failure: string
): Promise<T> {
  const response = await clawFetch(`${getClawBaseUrl()}${path}`, {
    method: init.method,
    headers: {
      ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...extractUserIdHeader(req.userId),
      ...extractCookieHeader(req),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    logger.error(`[ClawAgentService] ${failure} failed: ${response.status} ${errorText}`);
    throw new ClawRequestError(clawErrorMessage(errorText) ?? failure, response.status);
  }

  return (await response.json()) as T;
}

export async function listClawChatProjects(req: {
  headers?: { cookie?: string };
  userId: string;
}): Promise<{ success: boolean; data: ClawChatProject[] }> {
  return clawProjectRequest(req, CHAT_PROJECTS_PATH, { method: 'GET' }, 'Failed to list projects');
}

export async function createClawChatProject(
  req: { headers?: { cookie?: string }; userId: string },
  input: ClawChatProjectInput
): Promise<{ success: boolean; data: ClawChatProject }> {
  return clawProjectRequest(
    req,
    CHAT_PROJECTS_PATH,
    { method: 'POST', body: input },
    'Failed to create project'
  );
}

export async function getClawChatProject(
  req: { headers?: { cookie?: string }; userId: string },
  projectId: string
): Promise<{ success: boolean; data: ClawChatProject }> {
  return clawProjectRequest(
    req,
    `${CHAT_PROJECTS_PATH}/${encodeURIComponent(projectId)}`,
    { method: 'GET' },
    'Failed to fetch project'
  );
}

export async function updateClawChatProject(
  req: { headers?: { cookie?: string }; userId: string },
  projectId: string,
  input: ClawChatProjectInput
): Promise<{ success: boolean; data: ClawChatProject }> {
  return clawProjectRequest(
    req,
    `${CHAT_PROJECTS_PATH}/${encodeURIComponent(projectId)}`,
    { method: 'PATCH', body: input },
    'Failed to update project'
  );
}

export async function deleteClawChatProject(
  req: { headers?: { cookie?: string }; userId: string },
  projectId: string
): Promise<{ success: boolean; data: { id: string; deleted: boolean } }> {
  return clawProjectRequest(
    req,
    `${CHAT_PROJECTS_PATH}/${encodeURIComponent(projectId)}`,
    { method: 'DELETE' },
    'Failed to delete project'
  );
}

export async function reorderClawChatProjects(
  req: { headers?: { cookie?: string }; userId: string },
  projectIds: string[]
): Promise<{ success: boolean; data: { reordered: number } }> {
  return clawProjectRequest(
    req,
    `${CHAT_PROJECTS_PATH}/reorder`,
    { method: 'PUT', body: { projectIds } },
    'Failed to reorder projects'
  );
}

const DESIGN_SHARES_PATH = '/claw/api/v1/design-shares';

export interface ClawDesignShare {
  id: string;
  title: string;
  attachmentId: string;
  conversationId: string;
  sharePath: string;
  expiresAt: string | null;
  revokedAt: string | null;
  viewCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ClawDesignShareInput {
  attachmentId: string;
  conversationId: string;
  title?: string;
}

export async function publishClawDesignShare(
  req: { headers?: { cookie?: string }; userId: string },
  input: ClawDesignShareInput
): Promise<{ success: boolean; data: ClawDesignShare }> {
  return clawProjectRequest(
    req,
    DESIGN_SHARES_PATH,
    { method: 'POST', body: { ...input, expiresInDays: null } },
    'Failed to publish design'
  );
}

export async function getClawDesignShare(
  req: { headers?: { cookie?: string }; userId: string },
  conversationId: string
): Promise<{ success: boolean; data: ClawDesignShare | null }> {
  return clawProjectRequest(
    req,
    `${DESIGN_SHARES_PATH}/conversation/${encodeURIComponent(conversationId)}`,
    { method: 'GET' },
    'Failed to load design share'
  );
}

export async function revokeClawDesignShare(
  req: { headers?: { cookie?: string }; userId: string },
  shareId: string
): Promise<{ success: boolean }> {
  return clawProjectRequest(
    req,
    `${DESIGN_SHARES_PATH}/${encodeURIComponent(shareId)}`,
    { method: 'DELETE' },
    'Failed to revoke design share'
  );
}

/**
 * Ceiling for the debug-bundle proxy hop. claw-auth already bounds its own hop
 * to xyne-claw at 45s, so anything slower than this is a stalled connection,
 * not a slow read — and without a signal here a stall pinned the request (and
 * the dashboard's spinner) forever, since the browser client sets no timeout.
 */
const DEBUG_BUNDLE_TIMEOUT_MS = (() => {
  const override = Number(config.xyneClaw.debugProxyTimeoutMs);
  // A non-numeric override would make AbortSignal.timeout throw on every call,
  // so an unusable value falls back rather than breaking the endpoint.
  return Number.isFinite(override) && override > 0 ? override : 60_000;
})();

export async function getClawDebugArtifacts(
  req: { headers?: { cookie?: string }; userId: string },
  convId: string,
  agentSlug?: string,
  // xyne-claw caps the run page and pages it with a `before` runId cursor;
  // claw-auth forwards both. Forward them here too, otherwise `truncated`
  // reaches the debugger with no way to ask for the withheld runs.
  paging?: { limit?: string; before?: string }
): Promise<{ success: boolean; data: ClawDebugArtifactBundle }> {
  const slug = agentSlug || 'ask-ai';
  const query = new URLSearchParams();
  if (paging?.limit) query.set('limit', paging.limit);
  if (paging?.before) query.set('before', paging.before);
  const queryString = query.toString();
  const suffix = queryString ? `?${queryString}` : '';
  const url = `${getClawBaseUrl()}/claw/api/v1/agent-chat/${encodeURIComponent(slug)}/chat/${encodeURIComponent(convId)}/debug${suffix}`;
  // Qualified: bare `Response` resolves to express's in this module.
  let response: globalThis.Response;
  try {
    response = await clawFetch(url, {
      headers: {
        ...clawServiceHeaders('GET', url),
        ...extractUserIdHeader(req.userId),
        ...extractCookieHeader(req),
      },
      signal: AbortSignal.timeout(DEBUG_BUNDLE_TIMEOUT_MS),
    });
  } catch (error) {
    // An abort surfaces as a DOMException whose message ("The operation was
    // aborted due to timeout") tells the debugger nothing about which hop died.
    logger.error(
      `[ClawAgentService] getDebugArtifacts fetch failed: ${error instanceof Error ? error.message : String(error)}`
    );
    throw new Error('Failed to fetch debug artifacts');
  }

  if (!response.ok) {
    const errorText = await response.text();
    logger.error(`[ClawAgentService] getDebugArtifacts failed: ${response.status} ${errorText}`);
    throw new Error(
      response.status === 404 ? 'Debug artifacts not found' : 'Failed to fetch debug artifacts'
    );
  }

  // Deliberately an unfiltered pass-through: the bundle's event payloads carry
  // fields this service has no schema for (blob refs, `<field>UnchangedFromSeq`
  // back-references, folded llm_request/llm_response params). Re-mapping keys
  // here would silently blank panels in the debugger every time claw's trace
  // format grows a field.
  return (await response.json()) as { success: boolean; data: ClawDebugArtifactBundle };
}

// ============================================================================
// Actions
// ============================================================================

/** A refusal claw-auth answered with a 4xx (proof missing or rejected, action invalid): its status stays. */
export class ClawActionRefusedError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = 'ClawActionRefusedError';
  }
}

export async function approveClawAction(
  req: { headers?: { cookie?: string }; userId: string },
  payload: {
    sessionId?: string;
    actionId?: string;
    approved?: boolean;
    params?: Record<string, unknown>;
    serverType?: string;
    tool?: string;
    signature?: string;
    /** The Claw user the action was issued for, as claw-auth signed it (not the Spaces id). */
    issuedUserId?: string;
    /** The agent that proposed the action; its approve route runs the write. Defaults to Ask AI. */
    agentSlug?: string;
    subagentId?: string;
    /** The browser's device signature over the tool call (packages/xyne-claw-shared/browser/device.ts toolSignature). */
    deviceSignature?: string;
  }
): Promise<ClawActionApprovalResult> {
  const agentSlug = payload.agentSlug || 'ask-ai';
  const url = `${getClawBaseUrl()}/claw/api/v1/agent-chat/${encodeURIComponent(agentSlug)}/chat/approve-action`;
  const pendingAction: Record<string, unknown> = {
    serverType: payload.serverType || 'xyne-spaces',
    tool: payload.tool || 'unknown',
    params: payload.params || {},
    // As claw-auth issued it: the HMAC covers it, and claw-auth matches it to this session's Claw
    // user (or recovers it from the stored action when the client did not carry it).
    ...(payload.issuedUserId ? { userId: payload.issuedUserId } : {}),
    signature: payload.signature || '',
    ...(payload.subagentId ? { subagentId: payload.subagentId } : {}),
  };

  const response = await clawFetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...extractUserIdHeader(req.userId),
      ...extractCookieHeader(req),
    },
    body: JSON.stringify({
      pendingAction,
      conversationId: payload.sessionId,
      approved: payload.approved !== false,
      ...(payload.deviceSignature ? { deviceSignature: payload.deviceSignature } : {}),
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    logger.error(`[ClawAgentService] approve-action failed: ${response.status} ${errorText}`);

    let errorMessage = 'Failed to execute action';
    try {
      const upstreamError = JSON.parse(errorText) as { error?: string; message?: string };
      errorMessage = upstreamError.error ?? upstreamError.message ?? errorText;
    } catch {
      errorMessage = errorText.length > 200 ? `${errorText.slice(0, 200)}...` : errorText;
    }

    if (response.status >= 400 && response.status < 500) throw new ClawActionRefusedError(errorMessage, response.status);
    throw new Error(errorMessage);
  }

  return (await response.json()) as ClawActionApprovalResult;
}

// ============================================================================
// Attachments
// ============================================================================

export async function downloadClawAttachment(
  req: { headers?: { cookie?: string }; userId: string },
  attachmentId: string
): Promise<{
  buffer: Buffer;
  contentType: string;
  contentDisposition: string | null;
  contentLength: string | null;
}> {
  const url = `${getClawBaseUrl()}/claw/api/v1/agent-chat/attachments/${attachmentId}/download`;
  logger.info(`[ClawAgentService] Downloading attachment: ${attachmentId}`);

  const response = await clawFetch(url, {
    headers: {
      ...extractUserIdHeader(req.userId),
      ...extractCookieHeader(req),
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    logger.error(`[ClawAgentService] Download failed: ${response.status} ${errorText}`);
    throw new Error('Failed to download attachment');
  }

  const arrayBuffer = await response.arrayBuffer();
  return {
    buffer: Buffer.from(arrayBuffer),
    contentType: response.headers.get('content-type') || 'application/octet-stream',
    contentDisposition: response.headers.get('content-disposition'),
    contentLength: response.headers.get('content-length'),
  };
}

/**
 * Extract the agent slug from an installed Claw app's webhook URL. Modern URLs
 * carry `/webhook/<slug>`; older installs only have the slug as the last
 * `/claw/` path segment, so both forms must resolve or a legacy agent goes
 * missing from whichever caller checks only one.
 */
export function agentSlugFromWebhookUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const webhookMatch = url.match(/\/webhook\/([^/?#]+)/);
  if (webhookMatch) return webhookMatch[1] ?? null;
  const pathAfterClaw = url.split('/claw/')[1];
  if (pathAfterClaw) {
    const segments = pathAfterClaw.split('/').filter((s) => s.length > 0);
    return segments[segments.length - 1] ?? null;
  }
  return null;
}

/** List enabled Claw agents via S2S (used by email auto-draft agent picker). */
export async function listS2SClawAgents(): Promise<S2SClawAgent[]> {
  const url = `${getClawBaseUrl()}/claw/api/v1/agents`;
  let res: globalThis.Response;
  try {
    res = await clawFetch(url, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json', ...clawServiceHeaders('GET', url) },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new Error(
      `[ClawAgentService] listS2SClawAgents: failed to reach claw-auth at ${url}: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (!res.ok) {
    const body = await safeReadText(res);
    throw new Error(`[ClawAgentService] listS2SClawAgents: HTTP ${res.status} — ${body}`);
  }

  const json = (await res.json()) as { success: boolean; data?: S2SClawAgent[]; error?: string };
  if (!json.success || !Array.isArray(json.data)) {
    throw new Error(
      `[ClawAgentService] listS2SClawAgents: bad response shape — ${JSON.stringify(json)}`
    );
  }
  return json.data.filter((a) => a.enabled);
}

/** The skills a user can see: global ones and their own personal ones. */
export async function listS2SClawSkills(
  userId: string,
  workspaceId?: string
): Promise<Array<{ id: string; scope: string; ownerUserId: string | null }>> {
  const url = `${getClawBaseUrl()}/claw/api/v1/skills?userId=${encodeURIComponent(userId)}`;
  const res = await clawFetch(url, {
    // The pinned user scopes the list to their org.
    headers: {
      'Content-Type': 'application/json',
      ...clawServiceHeaders('GET', url),
      ...extractUserIdHeader(userId, workspaceId),
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`[ClawAgentService] listS2SClawSkills: HTTP ${res.status} — ${await safeReadText(res)}`);
  }
  const json = (await res.json()) as {
    data?: Array<{ id: string; scope: string; ownerUserId: string | null }>;
  };
  return json.data ?? [];
}

/**
 * The AGENT-vs-APP lookup could not give a definite answer. installApp must fail
 * rather than guess: a user's type is set once, so a wrong guess is permanent.
 * (Message deliberately avoids "not found" — the install controller maps that to 404.)
 */
export class ClawAgentLookupError extends Error {
  constructor(reason: string) {
    super(`Could not determine whether this app is a Claw agent: ${reason}`);
    this.name = 'ClawAgentLookupError';
  }
}

/**
 * Whether a Claw agent is published as this Spaces app. Asks claw-auth, which
 * owns the agent↔app link, via its internal by-spaces-app lookup — unfiltered by
 * visibility/org/enabled, unlike listS2SClawAgents (which would miss personal and
 * disabled agents). Authenticated with Spaces' signed service assertion.
 * Returns true/false only on a well-formed answer; every other outcome throws
 * ClawAgentLookupError. With Claw off (XYNE_CLAW_ENABLED=false: a stack with no
 * claw-auth) no app can be a Claw agent, so the answer is false without asking.
 */
export async function isSpacesAppClawAgent(spacesAppId: string): Promise<boolean> {
  if (!config.xyneClaw.enabled) return false;
  const url = `${getClawBaseUrl()}/claw/api/v1/internal/agents/by-spaces-app/${encodeURIComponent(spacesAppId)}`;
  let headers: Record<string, string>;
  try {
    headers = clawServiceHeaders('GET', url);
  } catch (err) {
    throw new ClawAgentLookupError(err instanceof Error ? err.message : String(err));
  }
  let res: globalThis.Response;
  try {
    // Above claw-auth's own DB retry budget, so a slow-but-healthy answer isn't cut off.
    res = await clawFetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(15_000) });
  } catch (err) {
    throw new ClawAgentLookupError(`claw-auth unreachable (${err instanceof Error ? err.message : String(err)})`);
  }
  if (!res.ok) throw new ClawAgentLookupError(`claw-auth answered HTTP ${res.status}`);
  const json = (await res.json().catch(() => null)) as { success?: unknown; data?: { isAgent?: unknown } } | null;
  if (!json || json.success !== true || typeof json.data?.isAgent !== 'boolean') {
    throw new ClawAgentLookupError('claw-auth returned an unexpected response');
  }
  return json.data.isAgent;
}

/**
 * A slug that names no agent this caller can reach.
 *
 * Distinct from the generic failures around it because the caller's fix is
 * different: not "retry", but "pick a slug from `listAgents`". An HTTP surface
 * maps this to 404 rather than letting it surface as an unexplained 500.
 */
export class ClawAgentNotAvailableError extends Error {
  constructor(readonly agentSlug: string) {
    super(`Agent "${agentSlug}" is not available to this user.`);
    this.name = 'ClawAgentNotAvailableError';
  }
}

/**
 * The agent exists and is visible, but cannot be dispatched yet: dispatch goes
 * through the agent's Spaces app, and a newly created agent has none until its
 * app is created and installed.
 */
export class ClawAgentNotInstalledError extends Error {
  constructor(readonly agentSlug: string) {
    super(
      `Agent "${agentSlug}" has no Spaces app yet, so it cannot be dispatched. Create and install its app ` +
        'from the agent\'s page in Claw first.'
    );
    this.name = 'ClawAgentNotInstalledError';
  }
}

/** Identity a scoped Claw call acts as. Every field comes from the verified session. */
export interface ScopedClawIdentity {
  /** Spaces user id — claw-auth resolves visibility against this. */
  userId: string;
  /** Org the caller belongs to. Sent as `x-org-id`; without it claw-auth cannot
   *  narrow the roster to one org and the same agent surfaces once per org. */
  orgId?: string;
  workspaceId?: string;
  /** Forwarded when the caller had one. Absent under bearer auth, which is why
   *  `orgId` is passed explicitly rather than left to claw-auth to derive. */
  cookie?: string;
}

/**
 * Agents this specific user can reach, rather than every agent that exists.
 *
 * The difference from `listS2SClawAgents` is one query parameter, and it is the
 * whole point: `?userId=` makes claw-auth's `listVisible` return global ∪ owned
 * ∪ shared for that user, so private agents appear and other orgs' agents do
 * not. Without it the caller gets the unscoped roster — the same agent repeated
 * once per org, and dispatches that fail later because the chosen agent has no
 * app installed in the caller's workspace.
 *
 * `x-org-id` completes the narrowing. The dashboard gets it for free because it
 * forwards a session cookie and claw-auth's `requireAuth` derives the org from
 * it; a bearer-authenticated caller has no cookie, so the org is sent directly.
 *
 * Returns the same `S2SClawAgent` shape as the unscoped list — claw-auth's
 * default `light` projection carries `spacesAppId` and `spacesAppUserId`, so a
 * dispatch can still resolve its install from this result.
 */
export async function listScopedClawAgents(
  identity: ScopedClawIdentity,
): Promise<S2SClawAgent[]> {
  const url = `${getClawBaseUrl()}/claw/api/v1/agents?userId=${encodeURIComponent(identity.userId)}`;
  const res = await clawFetch(url, {
    headers: {
      ...clawServiceHeaders('GET', url),
      ...extractUserIdHeader(identity.userId, identity.workspaceId),
      ...(identity.orgId ? { 'x-org-id': identity.orgId } : {}),
      ...(identity.cookie ? { Cookie: identity.cookie } : {}),
    },
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    const body = await safeReadText(res);
    throw new Error(`[ClawAgentService] listScopedClawAgents: HTTP ${res.status} — ${body}`);
  }

  const json = (await res.json()) as { success: boolean; data?: S2SClawAgent[]; error?: string };
  if (!json.success || !Array.isArray(json.data)) {
    throw new Error(
      `[ClawAgentService] listScopedClawAgents: bad response shape — ${JSON.stringify(json)}`
    );
  }
  return json.data.filter((a) => a.enabled);
}

/**
 * Dispatch a run as a specific user, resolving the agent from that user's own
 * roster.
 *
 * Identical to `runS2SClawAgent` in everything after the lookup — same webhook,
 * same signature, same `{ sessionId }` — and different in the one place that
 * matters: the agent is resolved through `listScopedClawAgents`, so a slug can
 * only ever match an agent this user can actually reach. Picking from the
 * unscoped roster is what let a dispatch select an agent whose Spaces app is
 * installed in a different workspace, which then failed at the signing-secret
 * lookup with an error that named neither cause.
 */
export async function runScopedClawAgent(
  req: S2SRunAgentRequest & { identity: ScopedClawIdentity },
): Promise<S2SRunAgentResponse> {
  const agents = await listScopedClawAgents(req.identity);
  const agent = agents.find((candidate) => candidate.slug === req.agentSlug);
  if (!agent) {
    throw new ClawAgentNotAvailableError(req.agentSlug);
  }
  if (!agent.spacesAppId) {
    throw new ClawAgentNotInstalledError(req.agentSlug);
  }
  // Dispatched with the agent object already resolved, not by slug again: going
  // back through the unscoped lookup could match a different agent of the same
  // slug in another org, which is the bug this function exists to close.
  return dispatchClawAgent(req, agent.spacesAppId, 'runScopedClawAgent');
}

/** Run a claw agent via S2S (non-streaming, callback-based). Mirrors legacy clawClient.runAgent(). */
export async function runS2SClawAgent(req: S2SRunAgentRequest): Promise<S2SRunAgentResponse> {
  const agent = (await listS2SClawAgents()).find((candidate) => candidate.slug === req.agentSlug);
  if (!agent?.spacesAppId) {
    throw new Error(
      `[ClawAgentService] runS2SClawAgent: agent "${req.agentSlug}" has no registered Spaces app`
    );
  }
  return dispatchClawAgent(req, agent.spacesAppId, 'runS2SClawAgent');
}

/**
 * Post one run to claw-auth's /webhook/automation, signed with Spaces' service assertion.
 *
 * The half of a dispatch that does not depend on how the agent was found, so
 * the scoped and unscoped entry points share it byte for byte and can only
 * differ in which agent they resolve. `caller` only names the function in error
 * messages, so a failure says which path produced it. claw-auth runs it as the
 * agent's own run (lib/agent-owned-run.ts): the agent must be added to the
 * workspace, and no person's identity rides along.
 */
async function dispatchClawAgent(
  req: S2SRunAgentRequest,
  _spacesAppId: string,
  caller: string,
): Promise<S2SRunAgentResponse> {
  const workspaceId = req.workspaceId ?? req.spacesWorkspaceId;
  if (!workspaceId) {
    throw new Error(`[ClawAgentService] ${caller}: a workspace is required to run agent "${req.agentSlug}"`);
  }
  const url = getS2SAutomationUrl();
  const sessionId = req.sessionId ?? randomUUID();
  const task = await runTextValue(req.task, workspaceId, 'task');
  const payload = {
    sessionId,
    agentSlug: req.agentSlug,
    task,
    userId: req.userId,
    spacesWorkspaceId: req.spacesWorkspaceId,
    spacesOrgId: req.spacesOrgId,
    spacesOrgMemberId: req.spacesOrgMemberId,
    userName: req.userName,
    userEmail: req.userEmail,
    callbackUrl: req.callbackUrl,
    ...(req.callbackSecret ? { callbackSecret: req.callbackSecret } : {}),
    ...(req.conversationId ? { conversationId: req.conversationId } : {}),
    ...(req.channelId ? { channelId: req.channelId } : {}),
    ...(req.context ? { context: req.context } : {}),
    workspaceId,
    ...(req.executionProfile ? { executionProfile: req.executionProfile } : {}),
    ...(req.sdlcContext ? { sdlcContext: req.sdlcContext } : {}),
    ...(req.allowWriteInReadOnlyJob ? { allowWriteInReadOnlyJob: true } : {}),
  };
  if (isEgressGatewayOn() && typeof task !== 'string') {
    // A sealed task is opened only by the egress gateway (claw-spaces target).
    let delivered: Awaited<ReturnType<typeof sendExternal>>;
    try {
      delivered = await sendExternal({
        operation: `claw:${caller}`,
        inCluster: true,
        direct: { url, headers: { 'X-Source': 'XyneSpaces', ...clawServiceHeaders('POST', url) } },
        body: payload,
        workspaceId,
        timeoutMs: 30_000,
      });
    } catch (err) {
      throw new Error(
        `[ClawAgentService] ${caller}: failed to reach claw-auth webhook through the egress gateway: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    const delivery = (delivered.body ?? {}) as S2SRunAgentResponse;
    if (delivered.status < 200 || delivered.status >= 300 || !delivery.success) {
      throw new Error(
        `[ClawAgentService] ${caller}: webhook rejected the run (HTTP ${delivered.status}, error=${delivery.error ?? 'unknown'})`
      );
    }
    return { success: true, sessionId: delivery.sessionId ?? sessionId };
  }
  // A sealed value goes as the value it holds (the text, while nothing is encrypted).
  const body = externalBody(payload);
  let res: globalThis.Response;
  try {
    res = await clawFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Source': 'XyneSpaces',
        ...clawServiceHeaders('POST', url),
      },
      body,
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw new Error(
      `[ClawAgentService] ${caller}: failed to reach claw-auth webhook at ${url}: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const json = (await res.json().catch(() => ({}))) as S2SRunAgentResponse;
  if (!res.ok || !json.success) {
    throw new Error(
      `[ClawAgentService] ${caller}: webhook rejected the run (HTTP ${res.status}, error=${json.error ?? 'unknown'})`
    );
  }
  return { success: true, sessionId: json.sessionId ?? sessionId };
}

/**
 * Revoke every Claw device and delegation of the user (logout, deactivation): their browsers'
 * device keys stop starting runs and opening history at once (Claw's data plane, devices.rs).
 */
export async function revokeClawDevices(userId: string, workspaceId?: string): Promise<void> {
  const url = `${getClawBaseUrl()}/claw/api/v1/devices/revoke`;
  const response = await clawFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extractUserIdHeader(userId, workspaceId) },
    body: JSON.stringify({ all: true }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`claw-auth devices/revoke: HTTP ${response.status}`);
}

/** Cancel a callback-driven S2S run as its durable owner. */
export async function cancelS2SClawRun(
  sessionId: string,
  userId: string
): Promise<{ success: boolean; status: string; error?: string }> {
  const url = `${getClawBaseUrl()}/claw/api/v1/internal/run/${encodeURIComponent(sessionId)}/cancel`;
  try {
    const response = await clawFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...clawServiceHeaders('POST', url),
        ...extractUserIdHeader(userId),
      },
      signal: AbortSignal.timeout(15_000),
    });
    const payload = (await response.json().catch(() => ({}))) as {
      success?: boolean;
      status?: string;
      error?: string;
    };
    if (!response.ok || !payload.success) {
      return {
        success: false,
        status: payload.status ?? 'unknown',
        error: payload.error ?? `Cancel failed: HTTP ${response.status}`,
      };
    }
    return { success: true, status: payload.status ?? 'cancelled' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error(`[ClawAgentService] cancelS2SClawRun ${sessionId} failed: ${message}`);
    return { success: false, status: 'unknown', error: message };
  }
}

export async function getS2SClawRunStatus(
  sessionId: string,
  userId: string
): Promise<S2SClawRunStatus | null> {
  const url = `${getClawBaseUrl()}/claw/api/v1/runs/${encodeURIComponent(sessionId)}`;
  const response = await clawFetch(url, {
    headers: {
      ...clawServiceHeaders('GET', url),
      ...extractUserIdHeader(userId),
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    const body = await safeReadText(response);
    throw new Error(`Claw run status failed: HTTP ${response.status} — ${body}`);
  }
  const payload = (await response.json()) as {
    success?: boolean;
    data?: S2SClawRunStatus;
  };
  return payload.success && payload.data ? payload.data : null;
}

export interface AppMentionAgentRequest {
  agentSlug: string;
  task: string;
  userId: string;
  userName: string;
  conversationId: string;
  channelId: string;
  workspaceId: string;
  resultForwardUrl: string;
  /** Optional when the caller already resolved the Spaces identity. */
  spacesWorkspaceId?: string;
  spacesOrgId?: string;
  spacesOrgMemberId?: string;
}

export async function runClawAgent(req: AppMentionAgentRequest): Promise<{ dispatched: boolean }> {
  // Current Claw installations use /webhook/app/<spacesAppId>. The old
  // /webhook/<agentSlug> URL was removed from the installation flow, so the
  // webhook cannot be resolved from its URL suffix anymore. Resolve the agent
  // first and use its Spaces app user id to find the corresponding install.
  const agents = await listS2SClawAgents();
  const agent = agents.find((candidate) => candidate.slug === req.agentSlug);

  let installedApp = agent?.spacesAppUserId
    ? await db.installedApps.findFirst({
        where: {
          userId: agent.spacesAppUserId,
          user: { workspaceId: req.workspaceId },
          webhookUrl: { contains: '/claw/api/v1/webhook/' },
        },
        // Signing secret is app-level now (apps.signingSecret); the per-install column is deprecated.
        select: { webhookUrl: true, app: { select: { signingSecret: true } } },
      })
    : null;

  // Keep legacy installations working while they are being migrated.
  if (!installedApp) {
    installedApp = await db.installedApps.findFirst({
      where: {
        user: { workspaceId: req.workspaceId },
        webhookUrl: { endsWith: `/webhook/${req.agentSlug}` },
      },
      select: { webhookUrl: true, app: { select: { signingSecret: true } } },
    });
  }

  if (!installedApp?.webhookUrl) {
    logger.warn('[ClawAgentService] runClawAgent: no installed-app webhook for agent', {
      agentSlug: req.agentSlug,
      channelId: req.channelId,
      workspaceId: req.workspaceId,
      spacesAppUserId: agent?.spacesAppUserId ?? null,
    });
    return { dispatched: false };
  }
  const signingSecretEnc = installedApp.app?.signingSecret;
  if (!signingSecretEnc) {
    logger.warn('[ClawAgentService] runClawAgent: app has no signing secret', {
      agentSlug: req.agentSlug,
      channelId: req.channelId,
      workspaceId: req.workspaceId,
    });
    return { dispatched: false };
  }

  const identityContext = await resolveHeadlessAppEventIdentity(req);

  const event: BaseAppEvent = {
    eventType: AppEventType.APP_MENTION,
    payload: {
      conversationId: req.conversationId,
      messageId: randomUUID(),
      content: req.task,
      cleanContent: req.task,
      createdAt: Date.now(),
      userId: req.userId,
      senderName: req.userName,
      channelId: req.channelId,
      ...identityContext,
      metadata: { resultForwardUrl: req.resultForwardUrl },
    },
    timestamp: new Date().toISOString(),
  };
  await sendWebhookNotification(installedApp.webhookUrl, event, decrypt(signingSecretEnc));
  return { dispatched: true };
}

async function resolveHeadlessAppEventIdentity(req: AppMentionAgentRequest): Promise<{
  workspaceId: string;
  orgId: string;
  orgMemberId: string;
}> {
  // A server-initiated event has no browser cookie. Resolve from the channel
  // and actor records rather than trusting caller-supplied identity fields.
  const [actor, channel] = await Promise.all([
    db.user.findUnique({ where: { id: req.userId }, select: { orgMemberId: true } }),
    db.channel.findUnique({ where: { id: req.channelId }, select: { workspaceId: true } }),
  ]);
  const workspaceId = req.spacesWorkspaceId ?? channel?.workspaceId;
  const workspace = workspaceId
    ? await db.workspace.findUnique({ where: { id: workspaceId }, select: { orgId: true } })
    : null;
  const orgId = req.spacesOrgId ?? workspace?.orgId;
  const orgMemberId = req.spacesOrgMemberId ?? actor?.orgMemberId;
  if (!workspaceId || !orgId || !orgMemberId) {
    throw new Error(
      `[ClawAgentService] Cannot dispatch a headless Claw event without workspace, org, and org-member identity for user ${req.userId}`
    );
  }
  return {
    workspaceId,
    orgId,
    orgMemberId,
  };
}

interface ClawChatMessage {
  id: string;
  role: string;
  reasoning?: string | null;
  content?: string | null;
}

interface ClawMessagesPayload {
  success?: boolean;
  data?: ClawChatMessage[];
  toolInvocations?: unknown[];
  invocationsByMsgId?: Record<string, unknown[]>;
  icons?: Record<string, string>;
  runByMsgId?: Record<string, string>;
  ratingByMsgId?: Record<string, unknown>;
}

/** Fetch the latest assistant reasoning and tool invocations from a claw conversation. Used by email auto-draft. */
async function fetchClawChatMessages(params: {
  agentSlug: string;
  conversationId: string;
  userId: string;
  spacesWorkspaceId?: string;
}): Promise<{
  messages: ClawChatMessage[];
  invocationsByMsgId: Record<string, unknown[]>;
  raw: ClawMessagesPayload;
}> {
  const { agentSlug, conversationId, userId, spacesWorkspaceId } = params;
  const url = `${getClawBaseUrl()}/claw/api/v1/agent-chat/${encodeURIComponent(agentSlug)}/chat/${encodeURIComponent(conversationId)}/messages`;
  let res: globalThis.Response;
  try {
    res = await clawFetch(url, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...extractUserIdHeader(userId, spacesWorkspaceId),
        ...clawServiceHeaders('GET', url),
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new Error(
      `[ClawAgentService] fetchClawChatMessages: failed to reach claw-auth at ${url}: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (!res.ok) {
    const body = await safeReadText(res);
    throw new Error(`[ClawAgentService] fetchClawChatMessages: HTTP ${res.status} — ${body}`);
  }

  const json = (await res.json()) as ClawMessagesPayload;
  return {
    messages: Array.isArray(json.data) ? json.data : [],
    invocationsByMsgId: json.invocationsByMsgId ?? {},
    raw: json,
  };
}

export async function getConversationTranscript(params: {
  agentSlug: string;
  conversationId: string;
  userId: string;
  spacesWorkspaceId?: string;
}): Promise<ClawMessagesPayload> {
  const { raw } = await fetchClawChatMessages(params);
  return raw;
}

export async function forkClawConversation(params: {
  agentSlug: string;
  sourceConversationId: string;
  targetConversationId: string;
  userId: string;
  spacesWorkspaceId?: string;
}): Promise<{ success: boolean; error?: string }> {
  const { agentSlug, sourceConversationId, targetConversationId, userId, spacesWorkspaceId } =
    params;
  const url = `${getClawBaseUrl()}/claw/api/v1/agent-chat/${encodeURIComponent(agentSlug)}/chat/${encodeURIComponent(sourceConversationId)}/fork`;
  let res: globalThis.Response;
  try {
    res = await clawFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...extractUserIdHeader(userId, spacesWorkspaceId),
        ...clawServiceHeaders('POST', url),
      },
      body: JSON.stringify({ targetConversationId }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw new Error(
      `[ClawAgentService] forkClawConversation: failed to reach claw-auth at ${url}: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const json = (await res.json().catch(() => ({}))) as { success?: boolean; error?: string };
  if (!res.ok || json.success !== true) {
    return { success: false, error: json.error ?? `fork HTTP ${res.status}` };
  }
  return { success: true };
}

async function safeReadText(res: globalThis.Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return '<unreadable>';
  }
}

// ============================================================================
// Daily Brief (proxied to xyne-claw-auth; user-scoped via Cookie + x-user-id)
// ============================================================================

const DAILY_BRIEF_BASE = () => `${getClawBaseUrl()}/claw/api/v1/daily-brief`;

/** GET the user's Daily Brief config (enable flag + custom instructions). */
export async function getDailyBriefConfig(
  req: { headers?: { cookie?: string } },
  userId: string
): Promise<unknown> {
  const response = await clawFetch(`${DAILY_BRIEF_BASE()}/config`, {
    method: 'GET',
    headers: { ...extractCookieHeader(req), ...extractUserIdHeader(userId) },
  });
  if (!response.ok) {
    throw new Error(
      `[ClawAgentService] daily-brief config GET ${response.status}: ${await safeReadText(response)}`
    );
  }
  return response.json();
}

/** PUT the user's Daily Brief config ({ enabled?, instructions?, instructionsEnabled? }). */
export async function saveDailyBriefConfig(
  req: { headers?: { cookie?: string } },
  userId: string,
  body: { enabled?: boolean; instructions?: string | null; instructionsEnabled?: boolean }
): Promise<unknown> {
  const response = await clawFetch(`${DAILY_BRIEF_BASE()}/config`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...extractCookieHeader(req),
      ...extractUserIdHeader(userId),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(
      `[ClawAgentService] daily-brief config PUT ${response.status}: ${await safeReadText(response)}`
    );
  }
  return response.json();
}

/** GET the org's Daily Brief agent settings (effective slug + pickable agents). */
export async function getDailyBriefSettings(
  req: { headers?: { cookie?: string } },
  userId: string
): Promise<unknown> {
  const response = await clawFetch(`${DAILY_BRIEF_BASE()}/settings`, {
    method: 'GET',
    headers: { ...extractCookieHeader(req), ...extractUserIdHeader(userId) },
  });
  if (!response.ok) {
    throw new Error(
      `[ClawAgentService] daily-brief settings GET ${response.status}: ${await safeReadText(response)}`
    );
  }
  return response.json();
}

/** PUT the org's Daily Brief agent ({ agentSlug: string | null }). Org-admin only. */
export async function saveDailyBriefSettings(
  req: { headers?: { cookie?: string } },
  userId: string,
  body: { agentSlug?: string | null }
): Promise<{ status: number; json: unknown }> {
  const response = await clawFetch(`${DAILY_BRIEF_BASE()}/settings`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...extractCookieHeader(req),
      ...extractUserIdHeader(userId),
    },
    body: JSON.stringify(body),
  });
  // Surface 403 (not admin) / 400 (bad agent) to the caller rather than throwing.
  return { status: response.status, json: await response.json().catch(() => ({})) };
}

/** GET the user's latest (today's) stored brief. */
export async function getLatestDailyBrief(
  req: { headers?: { cookie?: string } },
  userId: string
): Promise<unknown> {
  const response = await clawFetch(`${DAILY_BRIEF_BASE()}/latest`, {
    method: 'GET',
    headers: { ...extractCookieHeader(req), ...extractUserIdHeader(userId) },
  });
  if (!response.ok) {
    throw new Error(
      `[ClawAgentService] daily-brief latest GET ${response.status}: ${await safeReadText(response)}`
    );
  }
  return response.json();
}

/** GET the user's recent briefs (history list, newest first). */
export async function getDailyBriefHistory(
  req: { headers?: { cookie?: string } },
  userId: string,
  limit?: number
): Promise<unknown> {
  const qs =
    typeof limit === 'number' && Number.isFinite(limit)
      ? `?limit=${encodeURIComponent(limit)}`
      : '';
  const response = await clawFetch(`${DAILY_BRIEF_BASE()}/history${qs}`, {
    method: 'GET',
    headers: { ...extractCookieHeader(req), ...extractUserIdHeader(userId) },
  });
  if (!response.ok) {
    throw new Error(
      `[ClawAgentService] daily-brief history GET ${response.status}: ${await safeReadText(response)}`
    );
  }
  return response.json();
}

/** GET the days the user has briefs for (date + status only — powers the date picker). */
export async function getDailyBriefDates(
  req: { headers?: { cookie?: string } },
  userId: string,
  limit?: number
): Promise<unknown> {
  const qs = typeof limit === 'number' && Number.isFinite(limit) ? `?limit=${encodeURIComponent(limit)}` : '';
  const response = await clawFetch(`${DAILY_BRIEF_BASE()}/dates${qs}`, {
    method: 'GET',
    headers: { ...extractCookieHeader(req), ...extractUserIdHeader(userId) },
  });
  if (!response.ok) {
    throw new Error(`[ClawAgentService] daily-brief dates GET ${response.status}: ${await safeReadText(response)}`);
  }
  return response.json();
}

/** GET the user's stored brief for one YYYY-MM-DD bucket. */
export async function getDailyBriefByDate(
  req: { headers?: { cookie?: string } },
  userId: string,
  date: string
): Promise<{ status: number; json: unknown }> {
  const response = await clawFetch(`${DAILY_BRIEF_BASE()}/by-date/${encodeURIComponent(date)}`, {
    method: 'GET',
    headers: { ...extractCookieHeader(req), ...extractUserIdHeader(userId) },
  });
  return { status: response.status, json: await response.json().catch(() => ({})) };
}

/** POST the "user switched briefs" beacon (fire-and-forget; never surfaced to the user). */
export async function postDailyBriefSwitched(
  req: { headers?: { cookie?: string } },
  userId: string,
  source: string
): Promise<number> {
  const response = await clawFetch(`${DAILY_BRIEF_BASE()}/switched`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extractCookieHeader(req), ...extractUserIdHeader(userId) },
    body: JSON.stringify({ source }),
  });
  return response.status;
}

/**
 * Regenerate the brief now, streaming the SSE straight through to the dashboard.
 * claw-auth already emits dashboard-facing frames (start / progress / complete /
 * error), so this is a verbatim pipe — no re-mapping.
 */
export async function regenerateDailyBriefStream(
  req: { headers?: { cookie?: string }; user?: { id: string; workspaceId: string; memberId: string } },
  res: import('express').Response,
  userId: string,
  opts: { signal?: AbortSignal } = {}
): Promise<void> {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const response = await clawFetch(`${DAILY_BRIEF_BASE()}/regenerate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...extractCookieHeader(req),
      ...extractUserIdHeader(userId),
      ...clawUserTokenHeader(req.user),
    },
    body: '{}',
    // `dispatcher` is an undici extension not in the DOM RequestInit type.
    dispatcher: briefStreamDispatcher,
    ...(opts.signal ? { signal: opts.signal } : {}),
  } as unknown as RequestInit);

  if (!response.ok || !response.body) {
    const detail = response.body ? await safeReadText(response) : 'no response body';
    if (!res.writableEnded) {
      res.write(
        `event: error\ndata: ${JSON.stringify({ message: `Regenerate failed (${response.status})`, detail })}\n\n`
      );
      res.end();
    }
    return;
  }

  const reader = response.body.getReader();
  try {
    while (true) {
      if (opts.signal?.aborted) break;
      const { done, value } = await reader.read();
      if (done) break;
      if (value && !res.writableEnded) {
        if (!res.write(Buffer.from(value))) {
          await new Promise<void>((resolve) => res.once('drain', () => resolve()));
        }
      }
    }
  } catch (err) {
    if (!res.writableEnded) {
      res.write(
        `event: error\ndata: ${JSON.stringify({ message: err instanceof Error ? err.message : 'stream error' })}\n\n`
      );
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
    if (!res.writableEnded) res.end();
  }
}
