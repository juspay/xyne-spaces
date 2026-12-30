/**
 * Execute a signed write action.
 *
 * A "write action" is any tool call flagged with `writeTools` on an MCP adapter
 * or `isWriteTool` on a custom tool. When the agent invokes it, the runtime
 * queues a signed `pendingAction` instead of executing; the user then approves
 * it through one of two surfaces:
 *
 *  1. Spaces webhook flow — buttons posted into a Spaces thread, clicked
 *     context POSTs to /flow/action
 *  2. /chat UI flow — buttons rendered inline in the assistant bubble, clicks
 *     POST to the chat-approve endpoint
 *
 * Both paths end here. The helper verifies the HMAC and runs the tool: a stored
 * connection's write at the data plane, under the approver's device signature
 * (lib/mcp-connection-relay.ts), never opened here. The returned text is the
 * tool's actual result, ready to render back to the user.
 */

import { errMsg } from "./errors.js";
import { WRITE_ACTION_EXPIRED, writeActionExpired, writeActionTerms } from "./write-action-terms.js";
import { CONFIG } from "../config.js";
import { AMBIENT_USER_CREDENTIAL_SERVER_TYPES } from "./credentials-loader.js";
import type { ConnectionProof } from "./data-plane.js";
import { classifyToolError } from "./flow-action-error.js";
import { isBotSend, sendAsBot } from "./bot-send.js";
import { createLogger } from "../logger.js";

const log = createLogger("write-actions");

interface SignedWriteAction {
  serverType: string;
  tool: string;
  params: Record<string, unknown>;
  userId: string;
  signature: string;
  /** Covered by the signature when a subagent's credential decided the call;
   *  see writeActionPayload in routes/mcp.ts. */
  subagentId?: string;
  /** Covered by the signature when a called agent queued the write. */
  queuedBy?: string;
}

export interface WriteActionResult {
  ok: boolean;
  content: string;
  error?: string;
  /** The data plane's reason a stored connection's write was refused (e.g. "device-signature-required"). */
  reason?: string;
  createdSkillId?: string;
}

/**
 * Verify HMAC + execute. Returns the tool's text output (or an error message).
 * Callers should pre-check `callerUserId === action.userId` before calling this,
 * so we don't execute an action on behalf of someone other than its intended
 * approver.
 */
export interface WriteActionAgentContext {
  /** Claw agent (prisma.agent.id) whose run queued the write. The Spaces-session
   *  server types (xyne-spaces) act through this agent's
   *  app token (as its bot); without it they fail closed. */
  clawAgentId?: string | null;
  workspaceId?: string | null;
  /** Slug of the agent whose run queued the write, and that agent's org: a stored connection's
   *  write resolves the same row /mcp/call listed and queued it on (the agent's own pin before
   *  the user's). */
  agentSlug?: string | undefined;
  agentOrgId?: string | undefined;
}

/** The approver's proof for a stored connection's write, and what their signature names. */
export interface WriteApproval {
  proof?: ConnectionProof | undefined;
  claims?: { conversation?: string | undefined; agent?: string | undefined; subagent?: string | undefined } | undefined;
}

export async function executeWriteAction(
  action: SignedWriteAction,
  agentContext: WriteActionAgentContext = {},
  approval: WriteApproval = {},
): Promise<WriteActionResult> {
  const { serverType, tool, params, userId, signature } = action;

  // 1. Signature verification — prevents tampered params sneaking through.
  const { verifyActionSignature, writeActionPayload } = await import("../routes/mcp.js");
  const actionCore = writeActionPayload(action);
  if (!verifyActionSignature(actionCore, signature)) {
    return { ok: false, content: "", error: "Signature verification failed — action may have been tampered with." };
  }
  if (writeActionExpired(signature)) return { ok: false, content: "", error: WRITE_ACTION_EXPIRED };

  try {
    // Our own tools' free text is opened here, for this run of the tool only.
    const opened = async () => {
      const { openApprovedCall } = await import("./own-tool-call.js");
      const { prisma } = await import("../db.js");
      const person = await prisma.user.findUnique({ where: { id: userId }, select: { orgId: true } });
      const { conversation, agent, subagent } = approval.claims ?? {};
      const deviceSignature = approval.proof && "deviceSignature" in approval.proof ? approval.proof.deviceSignature : undefined;
      return openApprovedCall({ tool, params, userId, orgId: person?.orgId, deviceSignature, conversation, agent, subagent });
    };

    // 2a. Agent-authoring writes (agents, subagents, MCP servers) — no MCP
    // connector; applied directly, mirroring routes/flow-action.ts.
    {
      const { AGENT_TOOL_SLUGS, applyAgentToolAction } = await import("./agent-tools-apply.js");
      if (serverType === "agent-tools" && AGENT_TOOL_SLUGS.has(tool)) {
        const call = await opened();
        if (!call.ok) return { content: "", ...call };
        const outcome = await applyAgentToolAction(tool, call.params, userId, approval.proof && "deviceSignature" in approval.proof
          ? { ...approval.claims, deviceSignature: approval.proof.deviceSignature, params, madeIn: call.madeIn }
          : undefined);
        if (!outcome.ok) return { ok: false, content: "", error: outcome.error, ...(outcome.reason ? { reason: outcome.reason } : {}) };
        return { ok: true, content: outcome.note ? `${outcome.message}\n\n${outcome.note}` : outcome.message };
      }
    }

    // 2b. create-skill runs without a connector.
    {
      const { applyCreateSkill, isCreateSkillAction } = await import("./skill-apply.js");
      if (isCreateSkillAction(serverType, tool)) {
        const call = await opened();
        if (!call.ok) return { content: "", ...call };
        const outcome = await applyCreateSkill(call.params, userId);
        if (outcome.status !== "created") return { ok: false, content: "", error: outcome.error };
        return { ok: true, content: outcome.message, createdSkillId: outcome.id };
      }
    }

    // 2c. Artifact-app writes (publish-app) — no MCP connector; applied
    // directly against claw-auth's own app tables.
    {
      const { applyArtifactAppAction, isArtifactAppAction } = await import("./artifact-app-apply.js");
      if (isArtifactAppAction(serverType, tool)) {
        const outcome = await applyArtifactAppAction(tool, params, userId);
        if (!outcome.ok) return { ok: false, content: "", error: outcome.error };
        return { ok: true, content: outcome.message };
      }
    }

    // 2d. The bot's own send: posts with the bot's token, not as the person. The caller has
    // checked that this agent queued it.
    if (isBotSend(serverType, tool)) {
      if (!agentContext.clawAgentId) return { ok: false, content: "", error: "This agent can't post in Spaces." };
      return { ok: true, content: await sendAsBot({ clawAgentId: agentContext.clawAgentId, workspaceId: agentContext.workspaceId }, params) };
    }

    // 2e. MCP-based adapters (xyne-spaces, bitbucket, github, google, microsoft, ...)
    // Also covers dynamic DB-stored connectors (e.g. cloudinary, airtable)
    const { callTool } = await import("../mcp/runner.js");
    const { resolveConnectorDefinitionForUser } = await import("../mcp/connector-definitions.js");
    if (!(await resolveConnectorDefinitionForUser(serverType, userId))) {
      return { ok: false, content: "", error: `No adapter for server type: ${serverType}` };
    }

    if (AMBIENT_USER_CREDENTIAL_SERVER_TYPES.has(serverType)) {
      // The run's agent as its bot (the agent's app
      // token). No agent in context, or Spaces refuses → no connection.
      const { resolveAgentSpacesAuth } = await import("../surfaces/spaces/user-auth.js");
      const live = await resolveAgentSpacesAuth({
        clawAgentId: agentContext.clawAgentId,
        userId,
        workspaceId: agentContext.workspaceId ?? null,
        caller: "write-action",
      });
      if (live) {
        const credentials = {
          // Server-to-server call from the claw-auth pod: use the in-cluster
          // Spaces URL, same as credentials-loader (flow-action path). The
          // public spacesAppUrl is not reachable from here ("fetch failed").
          url: CONFIG.spacesInternalUrl,
          agentToken: live.agentToken,
          workspaceId: live.workspaceId,
          agentAppId: live.appId,
          clawAgentId: agentContext.clawAgentId,
          userId,
        };
        const result = await callTool(userId, serverType, credentials, tool, params);
        return { ok: true, content: result.content };
      }
      return { ok: false, content: "", error: `No ${serverType} connection for this user.` };
    }

    // Same resolver /mcp/call used to queue the write, so a subagent's write
    // runs on the subagent's credential rather than the user's own. The approver
    // is the user the write was queued for (the caller checked).
    const { runApprovedMcpWrite } = await import("./mcp-connection-relay.js");
    const { result } = await runApprovedMcpWrite({
      ownerUserId: userId,
      actorUserId: userId,
      serverType,
      tool,
      params,
      agentSlug: agentContext.agentSlug,
      agentOrgId: agentContext.agentOrgId,
      subagentId: actionCore.subagentId,
      connection: writeActionTerms(signature)?.connection,
      proof: approval.proof,
      claims: approval.claims,
    });
    return { ok: true, content: result.content };
  } catch (err) {
    const { DataPlaneError } = await import("./data-plane.js");
    const { NoConnectionError } = await import("./mcp-connection-relay.js");
    const reason = err instanceof DataPlaneError ? err.reason : (err as { reason?: unknown }).reason;
    // The raw error (the tool's own text, or the data plane's) is for the log; the person gets
    // the short, typed message every approval surface shows (lib/flow-action-error.ts).
    log.error(`${serverType}/${tool} failed for ${userId}: ${errMsg(err).slice(0, 1000)}`);
    const error = err instanceof NoConnectionError ? err.message : classifyToolError(err, { tool }).message;
    return { ok: false, content: "", error, ...(typeof reason === "string" ? { reason } : {}) };
  }
}
