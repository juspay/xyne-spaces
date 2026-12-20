import type { ModelRule } from "../models.js";

/** Conversations and chat (acl/policies/conversation.ts). */
export const CONVERSATION_MODELS: Record<string, ModelRule> = {
  // No agentSlug column, so an agent-owned run's Conversation rows aren't split by agent: those ids
  // are sha256 of the run's session id (automation conversations), which no other agent can guess.
  Conversation: { owner: "ownerUserId", org: "orgId" },
  ChatMessage: { owner: "userId", org: "orgId", agent: "agentSlug" },
  ChatConversationMeta: { owner: "userId", org: "orgId", agent: "agentSlug" },
  ChatProject: { owner: "ownerUserId", org: "orgId" },
  ChatProjectItem: { owner: "userId", org: "orgId" },
  ChatAttachment: { owner: "uploaderUserId", org: "orgId" },
  // A conversation's other participants read its artifacts through a grant
  // (acl/policies/conversation-artifact.ts); only the creator writes.
  ConversationArtifact: { owner: "createdByUserId", org: "orgId" },
};
