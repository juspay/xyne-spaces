/**
 * What a CLIENT may put in a run-start body, as opposed to what an ACTOR may do
 * with one (that's lib/run-boundary.ts). The boundary refuses ungranted fields
 * but has no opinion about a field it never heard of — this allowlist is what
 * turns a typo'd key into a 400 instead of a silent drop (the T-01 rule).
 */

/** Rich-chat fields forwarded to the dispatch VERBATIM, as the legacy
 *  /run/stream contract did (run-stream.ts:1595). */
export const CHAT_PASSTHROUGH_FIELDS: readonly string[] = [
  "channelId",
  "canvasIds",
  "ticketIds",
  "callIds",
  "attachedContext",
  "researchContext",
  "webSearchEnabled",
  "deepResearchEnabled",
  "generateFollowUpSuggestions",
  "subagentProviders",
];

/** Accepted but never forwarded raw: the canonical path turns each into the
 *  server-built value the legacy route produced. */
export const CHAT_TRANSFORMED_FIELDS: readonly string[] = [
  "studioMode",
  "designSelection",
  "pageSelection",
  "openItems",
  "speed",
  "thinkingLevel",
  "designArtifactAttachmentId",
  "sandboxMode",
  "isRegenerate",
  "isEditUserMessage",
  "parentUserMessageId",
  "parentAssistantMessageId",
  "editedUserMessageId",
  "generateTitle",
  // The Ask-AI/cmd+K surface scalars the legacy Spaces-backend client inlined
  // into agentConfig — each is now a NAMED field the canonical path turns into
  // the server-built agentConfig entry claw actually reads (answer-context.ts,
  // start-run.ts SPACES_* picks, custom-tools config resolution).
  "answerScope",
  "answerContext",
  "spacesConversationId",
  "canvasId",
  "dataSourceId",
  "draftId",
  "focusedComponentId",
  "extendedAiUrl",
  // Surface-composed instruction text (approved-action details, dashboard
  // context). DELEGATION-GATED at the route: only a service caller may send it.
  "additionalInstructions",
];

/** The per-message thinking levels both legacy chat routes recognise. */
export const CHAT_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high"] as const;

/**
 * Legacy chat fields whose behavior is a server-side TRANSFORM this endpoint
 * has not ported yet — each is refused BY NAME with the reason, because
 * accepting and ignoring one would silently amputate the feature it drives.
 * The value is the legacy behavior it must reproduce before acceptance.
 */
export const CHAT_TRANSFORM_PENDING: Readonly<Record<string, string>> = Object.freeze({
  instant: "obsolete — the legacy route never read it; instant answers key off answerContext",
});

export const ACCEPTED_BODY_FIELDS: readonly string[] = [
  ...CHAT_PASSTHROUGH_FIELDS,
  ...CHAT_TRANSFORMED_FIELDS,
  "task",
  "source",
  "conversation",
  "input",
  "agent",
  "agentSlug",
  "conversationId",
  "context",
  "mode",
  "fastMode",
  "idempotencyKey",
  "compactBeforeRun",
  "provider",
  "providerOrder",
  "providerOverride",
  "attachments",
  "projectId",
  "projectName",
];

/** Internal-only flags the run layer sets for itself. */
export const INTERNAL_PREFIX = "__";

/**
 * Keys the BOUNDARY refuses with a reason of its own. Kept out of the
 * unknown-field error so a caller sending `providerConfigs` is told it is not
 * accepted for its actor, rather than that it does not exist.
 */
export function isBoundaryRefusedKey(key: string): boolean {
  return (
    ["userId", "userName", "userEmail", "orgId", "workspaceId", "spacesUserId", "senderId"].includes(key) ||
    ["providerConfigs", "agentConfig", "callbackUrl", "progressUrl", "eventType", "triggerSource", "sessionToken"].includes(key) ||
    ["recordingRefs", "slackDelivery", "channelDelivery", "awakening", "skills"].includes(key)
  );
}

/**
 * The contract's refusal for a client-supplied body, or undefined to pass.
 * `__`-prefixed keys are reported as INTERNAL rather than unknown — they exist;
 * the point is that a client may not reach them.
 */
export function refuseUnacceptedKeys(
  body: Record<string, unknown>,
): { status: number; error: string } | undefined {
  const internal = Object.keys(body).filter((k) => k.startsWith(INTERNAL_PREFIX));
  if (internal.length > 0) {
    return {
      status: 400,
      error: `these fields are internal to the run layer and cannot be sent: ${internal.sort().join(", ")}`,
    };
  }
  const pending = Object.keys(body).filter((k) => k in CHAT_TRANSFORM_PENDING);
  if (pending.length > 0) {
    return {
      status: 400,
      error:
        `these chat fields are not accepted on this endpoint yet (their server-side behavior is not ported): ` +
        pending.sort().join(", "),
    };
  }
  const unknown = Object.keys(body).filter(
    (k) => !ACCEPTED_BODY_FIELDS.includes(k) && !isBoundaryRefusedKey(k),
  );
  if (unknown.length > 0) {
    return { status: 400, error: `unknown fields: ${unknown.sort().join(", ")}` };
  }
  return undefined;
}

// ── The canonical T-01 request shape ───────────────────────────────────────
//
// Every caller normalises INTO this before anything authorises or dispatches,
// so there is one validated structure rather than one body literal per route.
// The flat allowlist above is the legacy/compat shape; this is the contract.

/** What a run is for and where it came from. Decides the extra authorization. */
export type RunSourceType = "chat" | "app" | "api";

export interface CanonicalRunRequest {
  /** Agent slug. Resolved against the CREDENTIAL's org, never a body org. */
  agent: string;
  input: {
    text: string;
    attachmentIds: string[];
    /** Caller-supplied inline files ({fileName, mimeType, base64 data}) — the
     *  legacy /run/stream inline shape, merged into hydration after prior
     *  turns' uploads. */
    inlineAttachments?: Array<{ fileName: string; mimeType: string; data: string }> | undefined;
  };
  /** Absent id = start a new conversation; the server mints it. */
  conversation: { id?: string | undefined };
  source: { type: RunSourceType; appId?: string | undefined; key?: string | undefined };
  options: {
    context?: string | undefined;
    mode?: string | undefined;
    fastMode?: boolean | undefined;
    compactBeforeRun?: boolean | undefined;
    idempotencyKey?: string | undefined;
    provider?: string | undefined;
    providerOrder?: string[] | undefined;
    providerOverride?: Record<string, unknown> | undefined;
    projectId?: string | undefined;
    projectName?: string | undefined;
    /** CHAT_PASSTHROUGH_FIELDS, verbatim. */
    [passthrough: string]: unknown;
  };
}

export type NormalizedRunRequest =
  | { ok: true; request: CanonicalRunRequest }
  | { ok: false; status: number; error: string };

const MAX_TASK_CHARS = 100_000;
const SOURCE_TYPES: readonly RunSourceType[] = ["chat", "app", "api"];

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

/**
 * Turn a request body into the canonical shape, or refuse it. Accepts both the
 * T-01 shape (agent/input/conversation/source) and the flat legacy one while
 * legacy callers exist — they normalise identically. Refuses rather than
 * coerces: silently stringifying is how a task becomes "[object Object]".
 */
export function normalizeRunRequest(body: Record<string, unknown>): NormalizedRunRequest {
  const unaccepted = refuseUnacceptedKeys(body);
  if (unaccepted) return { ok: false, ...unaccepted };

  // Identity and privileged fields are REFUSED here, not ignored: this function
  // builds a clean body from named fields, so anything it doesn't read would be
  // silently absent downstream — and silently dropping a `userId` claim is
  // exactly what T-01 exists to stop.
  const refused = Object.keys(body).filter(isBoundaryRefusedKey);
  if (refused.length > 0) {
    const identity = refused.filter((k) =>
      ["userId", "userName", "userEmail", "orgId", "workspaceId", "spacesUserId", "senderId"].includes(k),
    );
    return identity.length > 0
      ? {
          ok: false,
          status: 400,
          error: `identity is taken from your credential, not the request: remove ${identity.sort().join(", ")}`,
        }
      : {
          ok: false,
          status: 400,
          error: `these fields are not accepted on this endpoint: ${refused.sort().join(", ")}`,
        };
  }

  const agent = str(body["agent"]) ?? str(body["agentSlug"]);
  if (!agent) return { ok: false, status: 400, error: "a run names no agent" };

  const rawInput = body["input"];
  const inputObj = rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)
    ? (rawInput as Record<string, unknown>)
    : undefined;
  const text = str(inputObj?.["text"]) ?? str(body["task"]);
  if (!text) return { ok: false, status: 400, error: "a run names no task" };
  if (text.length > MAX_TASK_CHARS) {
    return { ok: false, status: 400, error: `task is longer than ${MAX_TASK_CHARS} characters` };
  }

  const rawAttachments = inputObj?.["attachmentIds"] ?? body["attachments"];
  const attachmentIds: string[] = [];
  const inlineAttachments: Array<{ fileName: string; mimeType: string; data: string }> = [];
  if (Array.isArray(rawAttachments)) {
    for (const entry of rawAttachments) {
      if (typeof entry === "string" && entry.trim().length > 0) {
        attachmentIds.push(entry);
        continue;
      }
      // The legacy inline shape ({fileName, mimeType, data}) — base64 content
      // the caller supplies directly, exactly as /run/stream accepted it. Any
      // other shape is refused rather than silently dropped.
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        const a = entry as Record<string, unknown>;
        if (
          typeof a["fileName"] === "string" && a["fileName"].trim() &&
          typeof a["mimeType"] === "string" &&
          typeof a["data"] === "string" && a["data"].length > 0
        ) {
          inlineAttachments.push({ fileName: a["fileName"], mimeType: a["mimeType"], data: a["data"] });
          continue;
        }
      }
      return {
        ok: false,
        status: 400,
        error: "attachments entries must be attachment ids or {fileName, mimeType, data} objects",
      };
    }
  }

  const rawConversation = body["conversation"];
  const conversationId = rawConversation && typeof rawConversation === "object" && !Array.isArray(rawConversation)
    ? str((rawConversation as Record<string, unknown>)["id"])
    : str(body["conversationId"]);

  const rawSource = body["source"];
  const sourceObj = rawSource && typeof rawSource === "object" && !Array.isArray(rawSource)
    ? (rawSource as Record<string, unknown>)
    : undefined;
  const sourceType = str(sourceObj?.["type"]) ?? "chat";
  if (!SOURCE_TYPES.includes(sourceType as RunSourceType)) {
    return { ok: false, status: 400, error: `unknown source type "${sourceType}"` };
  }

  // Value validation for the transformed fields. The legacy /run/stream route
  // silently IGNORED invalid values here ("this route is a pass-through for
  // several callers"); this door is strict on purpose — a typo'd "fasst" must
  // not quietly run at standard speed. /agent-chat already refuses these too.
  if (body["speed"] !== undefined && body["speed"] !== "fast" && body["speed"] !== "standard") {
    return { ok: false, status: 400, error: 'speed must be "standard" or "fast"' };
  }
  if (
    body["thinkingLevel"] !== undefined &&
    !CHAT_THINKING_LEVELS.includes(body["thinkingLevel"] as (typeof CHAT_THINKING_LEVELS)[number])
  ) {
    return { ok: false, status: 400, error: `thinkingLevel must be one of: ${CHAT_THINKING_LEVELS.join(", ")}` };
  }
  if (body["answerScope"] !== undefined && (typeof body["answerScope"] !== "string" || body["answerScope"].length > 100)) {
    return { ok: false, status: 400, error: "answerScope must be a short string" };
  }
  if (
    body["answerContext"] !== undefined &&
    (!body["answerContext"] || typeof body["answerContext"] !== "object" || Array.isArray(body["answerContext"]))
  ) {
    return { ok: false, status: 400, error: "answerContext must be an object" };
  }
  for (const idField of ["spacesConversationId", "canvasId", "dataSourceId", "draftId", "focusedComponentId"]) {
    const v = body[idField];
    if (v !== undefined && (typeof v !== "string" || !v.trim() || v.length > 200)) {
      return { ok: false, status: 400, error: `${idField} must be an id` };
    }
  }
  if (
    body["extendedAiUrl"] !== undefined &&
    (typeof body["extendedAiUrl"] !== "string" || body["extendedAiUrl"].length > 2000 || !/^https?:\/\//.test(body["extendedAiUrl"]))
  ) {
    return { ok: false, status: 400, error: "extendedAiUrl must be an http(s) URL" };
  }
  if (
    body["additionalInstructions"] !== undefined &&
    (typeof body["additionalInstructions"] !== "string" || body["additionalInstructions"].length > 20000)
  ) {
    return { ok: false, status: 400, error: "additionalInstructions must be a string of at most 20000 characters" };
  }
  for (const flag of ["isRegenerate", "isEditUserMessage", "generateTitle"]) {
    if (body[flag] !== undefined && typeof body[flag] !== "boolean") {
      return { ok: false, status: 400, error: `${flag} must be a boolean` };
    }
  }
  for (const idField of ["parentUserMessageId", "parentAssistantMessageId", "editedUserMessageId"]) {
    const v = body[idField];
    if (v !== undefined && (typeof v !== "string" || !v.trim() || v.length > 200)) {
      return { ok: false, status: 400, error: `${idField} must be a message id` };
    }
  }
  if (
    body["sandboxMode"] !== undefined &&
    body["sandboxMode"] !== "local" &&
    body["sandboxMode"] !== "remote" &&
    body["sandboxMode"] !== "container"
  ) {
    return { ok: false, status: 400, error: 'sandboxMode must be "local", "remote" or "container"' };
  }
  if (body["studioMode"] !== undefined && body["studioMode"] !== "design") {
    return { ok: false, status: 400, error: "Unknown studioMode" };
  }
  if (
    body["designArtifactAttachmentId"] !== undefined &&
    (body["studioMode"] !== "design" ||
      typeof body["designArtifactAttachmentId"] !== "string" ||
      body["designArtifactAttachmentId"].length > 200)
  ) {
    return { ok: false, status: 400, error: "Invalid Design Studio artifact" };
  }

  // Two values the claw runtime now validates with Zod (XYNE-67435,
  // apps/xyne-claw/src/routes/schema/run.ts). Refusing them HERE, by name,
  // beats a late opaque 400 from the pod after the run row and the turn's
  // messages are already written.
  if (
    body["mode"] !== undefined &&
    body["mode"] !== "plan" &&
    body["mode"] !== "auto" &&
    body["mode"] !== "daily_brief"
  ) {
    return { ok: false, status: 400, error: 'mode must be "plan", "auto" or "daily_brief"' };
  }
  if (
    body["idempotencyKey"] !== undefined &&
    (typeof body["idempotencyKey"] !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(body["idempotencyKey"]))
  ) {
    // The key becomes a GCS object name on the runtime side (safeId).
    return { ok: false, status: 400, error: "idempotencyKey must be 1-128 characters of A-Za-z0-9_-" };
  }

  const providerOrder = Array.isArray(body["providerOrder"])
    ? (body["providerOrder"] as unknown[]).filter((p): p is string => typeof p === "string")
    : undefined;

  return {
    ok: true,
    request: {
      agent,
      input: { text, attachmentIds, ...(inlineAttachments.length > 0 ? { inlineAttachments } : {}) },
      conversation: { ...(conversationId ? { id: conversationId } : {}) },
      source: {
        type: sourceType as RunSourceType,
        ...(str(sourceObj?.["appId"]) ? { appId: str(sourceObj?.["appId"]) } : {}),
        ...(str(sourceObj?.["key"]) ? { key: str(sourceObj?.["key"]) } : {}),
      },
      options: {
        // The rich-chat passthroughs ride through untouched, keyed exactly as
        // the dispatch body spells them.
        ...Object.fromEntries(
          [...CHAT_PASSTHROUGH_FIELDS, ...CHAT_TRANSFORMED_FIELDS]
            .filter((k) => body[k] !== undefined)
            .map((k) => [k, body[k]]),
        ),
        ...(str(body["context"]) ? { context: str(body["context"]) } : {}),
        ...(str(body["mode"]) ? { mode: str(body["mode"]) } : {}),
        ...(typeof body["fastMode"] === "boolean" ? { fastMode: body["fastMode"] } : {}),
        ...(typeof body["compactBeforeRun"] === "boolean" ? { compactBeforeRun: body["compactBeforeRun"] } : {}),
        ...(str(body["idempotencyKey"]) ? { idempotencyKey: str(body["idempotencyKey"]) } : {}),
        ...(str(body["provider"]) ? { provider: str(body["provider"]) } : {}),
        ...(providerOrder && providerOrder.length > 0 ? { providerOrder } : {}),
        ...(body["providerOverride"] && typeof body["providerOverride"] === "object"
          ? { providerOverride: body["providerOverride"] as Record<string, unknown> }
          : {}),
        ...(str(body["projectId"]) ? { projectId: str(body["projectId"]) } : {}),
        ...(str(body["projectName"]) ? { projectName: str(body["projectName"]) } : {}),
      },
    },
  };
}
