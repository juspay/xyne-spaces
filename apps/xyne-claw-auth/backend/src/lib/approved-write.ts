/**
 * Executing a write action that a human approved somewhere OTHER than the
 * Spaces web app.
 *
 * Claw's write tools never execute themselves: they return a signed
 * `pendingAction` and claw-auth posts an Approve/Decline card. That card has
 * always lived in Spaces, and routes/flow-action.ts executes it there. A
 * messaging channel (WhatsApp) can now render the same approval as a native
 * card, so the tap needs somewhere to land — this module.
 *
 * It covers the generic MCP-connector path (Google/Microsoft included) and
 * MCP-gateway services (lib/gateway-approval.ts, shared with flow-action). A
 * connector's write runs at the data plane under the person's WhatsApp
 * delegation (`delegate-connection` for the server, feature "whatsapp"): no
 * browser is there to sign the tap. The other
 * branches flow-action special-cases (Spaces app-token sends, skill and
 * agent-tool mutations) carry setup that the Spaces card has and a messenger
 * does not, so those are refused here and pointed back at Spaces rather than
 * half-implemented. Widening this set means porting a branch properly, not
 * deleting a check.
 */
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";
import type { SignedWriteAction as BaseWriteAction } from "./write-actions.js";
import { AGENT_TOOL_SLUGS } from "./agent-tools-apply.js";
import { FORK_TO_CONVERSATION_TOOL } from "xyne-claw-shared";
import {
  defaultGatewayTenant,
  formatGatewayApprovalExecutionError,
  parseGatewayServerTypeForApproval,
  sanitizeApprovalToolError,
} from "./gateway-approval.js";
import { agentRunRepository } from "../repositories/index.js";
import { isOAuthProvider } from "./oauth-custom-tool.js";
import { DataPlaneError } from "./data-plane.js";
import { isSpacesUserTokenRequired, SPACES_USER_TOKEN_REQUIRED } from "./flow-action-error.js";

const log = createLogger("approved-write");

/** A pending write exactly as claw minted it. The signature covers the base
 *  shape (routes/mcp.ts writeActionPayload, which includes `subagentId` when
 *  one was bound); the two optional fields here ride along so a re-signed card
 *  can be verified in either form. */
export interface SignedWriteAction extends BaseWriteAction {
  agentSlug?: string;
  spacesAppId?: string;
}

export type ApprovedWriteOutcome =
  | { ok: true; message: string; resultText: string }
  | { ok: false; message: string; reason: "signature" | "unsupported" | "no-connection" | "failed" };

/** The bot's own send, under either name: it posts with the agent's bot token, not as the person. */
export function isBotSend(serverType: string, tool: string): boolean {
  if (serverType === "xyne-spaces") return tool === "spaces-send-message";
  return serverType === "xyne-spaces-app-tools" && (tool === "apps-send-message" || tool === "spaces-send-message");
}

/** True when flow-action would take a branch this module does not implement. */
export function needsSpacesApproval(serverType: string, tool: string): boolean {
  if (serverType === "skill") return true;
  if (serverType === "agent-tools" && (AGENT_TOOL_SLUGS.has(tool) || tool === "create-skill" || tool === FORK_TO_CONVERSATION_TOOL)) return true;
  // Posting through Spaces needs the agent's bot, resolved from the card's own agent binding.
  if (isBotSend(serverType, tool)) return true;
  return false;
}

/**
 * Verify and run an approved write.
 *
 * `approverUserId` is the identity of whoever pressed the button, resolved by
 * the caller from its own surface. It must equal the user the action was
 * signed for — this is the same rule flow-action enforces, and it is what
 * stops one person approving a write queued under another's identity.
 */
export async function executeApprovedWrite(input: {
  action: SignedWriteAction;
  approverUserId: string;
  conversationId?: string;
}): Promise<ApprovedWriteOutcome> {
  const { action, approverUserId } = input;
  const { serverType, tool, params, userId, signature } = action;

  if (approverUserId !== userId) {
    log.error(`[approved-write] identity mismatch: approver=${approverUserId} signed-for=${userId} tool=${tool}`);
    return { ok: false, reason: "signature", message: "This approval isn't yours to give." };
  }

  const { verifyActionSignatureAny, writeActionPayload } = await import("../routes/mcp.js");
  // Claw signs the bare shape; accept the agent-bound shape too so a re-signed
  // card (webhook.ts mints one for Spaces) still verifies.
  const bare = writeActionPayload(action);
  const bound = { ...bare, agentSlug: action.agentSlug ?? "", spacesAppId: action.spacesAppId ?? "" };
  if (!verifyActionSignatureAny([bare, bound], signature)) {
    log.error(`[approved-write] HMAC verification failed tool=${tool} user=${userId}`);
    return { ok: false, reason: "signature", message: "This action could not be verified. Please approve it in Xyne Spaces." };
  }

  const gatewayTarget = parseGatewayServerTypeForApproval(serverType);
  if (gatewayTarget) {
    const tenant = defaultGatewayTenant();
    if (!tenant) {
      return { ok: false, reason: "unsupported", message: `The connector gateway isn't configured here. Please approve ${tool} in Xyne Spaces.` };
    }
    const { prisma } = await import("../db.js");
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    if (!user?.email) {
      return { ok: false, reason: "no-connection", message: `Couldn't find your account email to run ${tool}.` };
    }
    const { executeTool } = await import("../mcpgateway/services/execution.js");
    const execution = await executeTool(tenant, user.email, {
      serviceName: gatewayTarget.serviceName,
      toolName: tool,
      arguments: params,
      ...(gatewayTarget.backendId ? { backendId: gatewayTarget.backendId } : {}),
    });
    if (!execution.success) {
      const errText = sanitizeApprovalToolError(formatGatewayApprovalExecutionError(execution, gatewayTarget.serviceName, tool));
      log.error(`[approved-write] gateway tool failed server=${serverType} tool=${tool} user=${userId}: ${errText}`);
      return { ok: false, reason: "failed", message: `${tool} failed: ${errText}` };
    }
    log.info(`[approved-write] executed gateway tool=${tool} service=${gatewayTarget.serviceName} user=${userId} backend=${execution.backendId}`);
    const resultText = typeof execution.result === "string" ? execution.result : JSON.stringify(execution.result ?? "");
    return { ok: true, message: `Done — ${tool} ran.`, resultText };
  }

  // Artifact-app writes (publish-app) have no connector; claw-auth applies
  // them directly, so they run here like on every other approval surface.
  {
    const { applyArtifactAppAction, isArtifactAppAction } = await import("./artifact-app-apply.js");
    if (isArtifactAppAction(serverType, tool)) {
      const outcome = await applyArtifactAppAction(tool, params, userId);
      if (!outcome.ok) return { ok: false, reason: "failed", message: outcome.error };
      log.info(`[approved-write] executed tool=${tool} user=${userId}`);
      return { ok: true, message: outcome.message, resultText: outcome.message };
    }
  }

  if (needsSpacesApproval(serverType, tool)) {
    return {
      ok: false,
      reason: "unsupported",
      message: `"${tool}" has to be approved in Xyne Spaces — it needs a connection this chat can't reach.`,
    };
  }

  const { resolveConnectorDefinitionForUser } = await import("../mcp/connector-definitions.js");
  const { agentOrgIdForSpacesApp, NoConnectionError, runApprovedMcpWrite } = await import("./mcp-connection-relay.js");

  if (!(await resolveConnectorDefinitionForUser(serverType, userId))) {
    return { ok: false, reason: "unsupported", message: `No adapter for ${serverType}.` };
  }
  // Google/Microsoft writes use the person's own OAuth token → ACL-flag the run.
  if (isOAuthProvider(serverType) && input.conversationId) {
    agentRunRepository
      .markUsedUserTokenByConversation(input.conversationId, action.agentSlug)
      .catch((err) => log.warn(`[approved-write] markUsedUserToken failed for ${input.conversationId}: ${errMsg(err)}`));
  }

  try {
    const { result } = await runApprovedMcpWrite({
      ownerUserId: userId,
      actorUserId: userId,
      serverType,
      tool,
      params,
      agentSlug: action.agentSlug || undefined,
      agentOrgId: await agentOrgIdForSpacesApp(action.spacesAppId),
      subagentId: bare.subagentId,
      proof: { delegation: { feature: "whatsapp" } },
    });
    log.info(`[approved-write] executed tool=${tool} user=${userId} → ${result.content.slice(0, 100)}`);
    return { ok: true, message: `Done — ${tool} ran.`, resultText: result.content };
  } catch (err) {
    if (err instanceof NoConnectionError) {
      return { ok: false, reason: "no-connection", message: `Your ${serverType} connection is missing — reconnect it in Xyne Spaces.` };
    }
    if (err instanceof DataPlaneError && err.reason === "delegation-missing") {
      return {
        ok: false,
        reason: "unsupported",
        message: `${serverType} isn't allowed from WhatsApp yet. Turn on "Allow on WhatsApp" for it in Xyne Spaces, or approve ${tool} there.`,
      };
    }
    if (isSpacesUserTokenRequired(err)) {
      return { ok: false, reason: "unsupported", message: SPACES_USER_TOKEN_REQUIRED.message };
    }
    // The raw error can carry connector internals; keep the detail in the log
    // and give the person the short version.
    log.error(`[approved-write] tool failed tool=${tool} user=${userId}: ${errMsg(err)}`);
    return { ok: false, reason: "failed", message: `${tool} failed to run. Please try again from Xyne Spaces.` };
  }
}
