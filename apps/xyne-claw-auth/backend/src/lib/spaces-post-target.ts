import type { SpacesAuthContext } from "xyne-claw-shared/mcp/xyne-spaces-client";
import { getConversationMeta } from "xyne-claw-shared/mcp/spaces-api/conversations";
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";

const log = createLogger("spaces-post-target");

const MEMBER_ID_LIST = /^[A-Za-z0-9_-]{8,64}(,[A-Za-z0-9_-]{8,64})+$/;

export function looksLikeMemberIdList(name: string | null | undefined): boolean {
  return !!name && MEMBER_ID_LIST.test(name.trim());
}

export async function spacesConversationExists(conversationId: string, auth: SpacesAuthContext): Promise<boolean | null> {
  try {
    return (await getConversationMeta(conversationId, auth)) !== undefined;
  } catch (err) {
    log.warn(`[post-target] conversation-exists conversationId=${conversationId} err=${errMsg(err)}`);
    return null;
  }
}
