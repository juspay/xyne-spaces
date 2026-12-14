import type { SpacesAuthContext } from "xyne-claw-shared/mcp/xyne-spaces-client";
import { channelInfo } from "xyne-claw-shared/mcp/spaces-api/channels";
import { getConversationMeta } from "xyne-claw-shared/mcp/spaces-api/conversations";
import { listClawMessages } from "xyne-claw-shared/mcp/spaces-api/messages";
import { getUsersByIds } from "xyne-claw-shared/mcp/spaces-api/users";
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";

const log = createLogger("spaces-post-target");

export interface SpacesPostTarget {
  channelName: string | null;
  directMessage?: { with: string[] };
  thread?: { author: string | null; html: string };
}

const MEMBER_ID_LIST = /^[A-Za-z0-9_-]{8,64}(,[A-Za-z0-9_-]{8,64})+$/;

export function looksLikeMemberIdList(name: string | null | undefined): boolean {
  return !!name && MEMBER_ID_LIST.test(name.trim());
}

export function directMessageMemberIds(channel: { name?: string | null; scopeType?: string | null } | undefined): string[] | null {
  if (!channel) return null;
  const isDm = channel.scopeType === "DM" || channel.scopeType === "GROUP_DM" || looksLikeMemberIdList(channel.name);
  if (!isDm) return null;
  return looksLikeMemberIdList(channel.name) || /^[A-Za-z0-9_-]{8,64}$/.test(channel.name?.trim() ?? "")
    ? (channel.name ?? "").split(",").map((id) => id.trim()).filter(Boolean)
    : [];
}

export async function spacesConversationExists(conversationId: string, auth: SpacesAuthContext): Promise<boolean | null> {
  try {
    return (await getConversationMeta(conversationId, auth)) !== undefined;
  } catch (err) {
    log.warn(`[post-target] conversation-exists conversationId=${conversationId} err=${errMsg(err)}`);
    return null;
  }
}

export async function getSpacesPostTarget(
  target: { channelId?: string; conversationId?: string },
  auth: SpacesAuthContext,
  actingUserId?: string,
): Promise<SpacesPostTarget | null> {
  try {
    let channelId = target.channelId ?? "";
    let thread: SpacesPostTarget["thread"];
    if (target.conversationId) {
      const conv = await getConversationMeta(target.conversationId, auth);
      channelId = conv?.channelId ?? channelId;
      const [opening] = await listClawMessages({ conversationId: target.conversationId, sort: "asc", limit: 1 }, auth);
      if (opening) {
        const sender = opening.senderId ? (await getUsersByIds([opening.senderId], auth))[0] : undefined;
        thread = { author: sender?.name ?? null, html: opening.content ?? "" };
      }
    }
    const channel = channelId ? (await channelInfo([channelId], auth))[0] : undefined;
    const memberIds = directMessageMemberIds(channel);
    if (memberIds) {
      const others = memberIds.filter((id) => id !== actingUserId);
      const names = (await getUsersByIds(others, auth)).map((u) => u.name?.trim() ?? "").filter(Boolean);
      return { channelName: null, directMessage: { with: names }, ...(thread ? { thread } : {}) };
    }
    return { channelName: channel?.name ?? null, ...(thread ? { thread } : {}) };
  } catch (err) {
    log.warn(`[post-target] channelId=${target.channelId ?? ""} conversationId=${target.conversationId ?? ""} err=${errMsg(err)}`);
    return null;
  }
}
