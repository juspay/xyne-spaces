import type { ModelRules } from "../models.js";

/** Conversations and chat (acl/policies/conversation.ts). */
export const CONVERSATION_MODELS = {
  // Another owner's row is opened, read only, by the policy that decides on it (rowOf).
  Conversation: { owner: "ownerUserId", org: "orgId", agent: "agentSlug" },
  ChatMessage: { owner: "userId", org: "orgId", agent: "agentSlug" },
  ChatConversationMeta: { owner: "userId", org: "orgId", agent: "agentSlug" },
  ChatProject: { owner: "ownerUserId", org: "orgId" },
  ChatProjectItem: { owner: "userId", org: "orgId" },
  ChatAttachment: { owner: "uploaderUserId", org: "orgId" },
  // A conversation's other participants read its artifacts through a grant
  // (acl/policies/conversation-artifact.ts); only the creator writes.
  ConversationArtifact: { owner: "createdByUserId", org: "orgId" },
  // Written as the chat's owner; the timer that deletes the keys works for every org.
  ConversationKeyDeletion: { owner: "userId", org: "orgId", services: { scheduler: "write" } },
} satisfies ModelRules;
