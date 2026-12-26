import { isLocalHarnessProvider } from "xyne-claw-shared";
import { chatMessageRepository, userAgentConfigRepository } from "../repositories/index.js";
import { isDirectChatConversation } from "./conversation-kind.js";
import { resolveLocalHarnessTarget, resolveLocalHarnessTargetForProvider } from "./local-harness.js";
import { splitLocalFolderContext } from "./local-folder-context.js";
import { credentialIntakeKey } from "./data-plane.js";
import { runScopeOwner } from "./encryption-scope-token.js";
import { resolveCanonicalUserIdOrSelf } from "./users-jit.js";

/** cmd+K's answer agent (Spaces' CMDK_ANSWER_AGENT_SLUG): Spaces searches with its query. */
const CMDK_ANSWER_AGENT = "cmdk-answer";

export interface ChatTurnTarget {
  userId: string;
  orgId: string;
  agentSlug: string;
  agentConfig: unknown;
  conversationId?: string | undefined;
  /** The local model picked for this turn, with or without its `local-harness:` prefix. */
  localProvider?: string | undefined;
  attachedContext?: unknown;
}

/**
 * Whether a turn runs on the user's own device, which needs its text: a local folder is attached
 * to it or to its conversation, or it goes to a local harness, picked for the turn or by default.
 * What task-intake tells the browser and what the chat routes accept as text are both this.
 */
export async function turnRunsOnDevice(turn: ChatTurnTarget): Promise<boolean> {
  const { userId, orgId, agentSlug, conversationId } = turn;
  if (splitLocalFolderContext(turn.attachedContext).localFolders.length > 0) return true;
  if (conversationId && (await chatMessageRepository.latestLocalFolderContext(conversationId, isDirectChatConversation(conversationId) ? null : agentSlug))) return true;
  const picked = turn.localProvider?.replace(/^local-harness:/, "");
  if (isLocalHarnessProvider(picked) && (await resolveLocalHarnessTargetForProvider(userId, picked))) return true;
  const rawOrder = (turn.agentConfig as Record<string, unknown> | null)?.["providerOrder"];
  const providerOrder = Array.isArray(rawOrder) ? rawOrder.filter((p): p is string => typeof p === "string") : [];
  const personalProvider = (await userAgentConfigRepository.findByUserAndAgent(userId, orgId, agentSlug))?.provider;
  return Boolean(await resolveLocalHarnessTarget({ userId, orgId, providerOrder, personalProvider }));
}

/**
 * What a browser seals a turn to: the data plane's intake key, and the org, user and agent the
 * run's scope token names (the user as start-run resolves them, so the box opens for that token).
 */
export async function taskIntakeFor(agent: { id: string; orgId: string }, userId: string): Promise<{ keyId: string; publicKey: string; org: string; user: string; agent: string }> {
  const owner = runScopeOwner({ id: agent.id, orgId: agent.orgId }, await resolveCanonicalUserIdOrSelf(userId));
  const { keyId, publicKey } = await credentialIntakeKey();
  return { keyId, publicKey, org: owner.orgId, user: owner.userId, agent: owner.agentId };
}

/**
 * Whether a browser's turn that came as text should have come sealed (prepareChatTurn).
 * Only a signed turn is asked about: the data plane refuses the rest.
 */
export async function textShouldBeSealed(turn: ChatTurnTarget & { text: string; signed: boolean }): Promise<boolean> {
  if (!turn.signed || turn.agentSlug === CMDK_ANSWER_AGENT || !turn.text.trim()) return false;
  return !(await turnRunsOnDevice(turn));
}
