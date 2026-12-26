import { redisService } from "../../../redis.js";
import { createLogger } from "../../../logger.js";
import { errMsg } from "../../../lib/errors.js";
import { REDIS_PREFIX } from "../const.js";
import { readNote, signNote } from "../../../lib/session-note.js";

const log = createLogger("channel-threads-registry");

const TASK_TTL_S = 6 * 60 * 60;
const MSGMAP_TTL_S = 24 * 60 * 60;

export interface ChatTask {
  conversationId: string;
  agentSlug: string;
  label: string;
  originMessageId: string;
  createdAt: number;
}

function tasksKey(accountId: string, chatId: string): string {
  return `sealed:${REDIS_PREFIX}:threads:tasks:${accountId}:${chatId}`;
}
/** WhatsApp message ids (wamid…) are globally unique, so the sent-message →
 *  conversation map needs no account/chat in its key. */
function msgMapKey(waMessageId: string): string {
  return `sealed:${REDIS_PREFIX}:threads:msg:${waMessageId}`;
}

export async function openTasks(accountId: string, chatId: string): Promise<ChatTask[]> {
  try {
    const key = tasksKey(accountId, chatId);
    const raw = await redisService.getConnection().hgetall(key);
    return Object.entries(raw)
      .map(([conversationId, entry]) => readNote<ChatTask>(`${key}:${conversationId}`, entry))
      .filter((task): task is ChatTask => task !== null)
      .sort((a, b) => a.createdAt - b.createdAt);
  } catch (err) {
    log.warn(`[threads-registry] list failed account=${accountId} chat=${chatId}: ${errMsg(err)}`);
    return [];
  }
}

export async function createTask(accountId: string, chatId: string, task: ChatTask): Promise<void> {
  try {
    const key = tasksKey(accountId, chatId);
    await redisService
      .getConnection()
      .multi()
      .hset(key, task.conversationId, signNote(`${key}:${task.conversationId}`, task))
      .expire(key, TASK_TTL_S)
      .exec();
  } catch (err) {
    log.warn(`[threads-registry] create failed account=${accountId} chat=${chatId}: ${errMsg(err)}`);
  }
}

/** /new: every open task in the chat is from before the fresh start. */
export async function forgetChatTasks(accountId: string, chatId: string): Promise<void> {
  try {
    await redisService.getConnection().del(tasksKey(accountId, chatId));
  } catch (err) {
    log.warn(`[threads-registry] forget failed account=${accountId} chat=${chatId}: ${errMsg(err)}`);
  }
}

/** Record that an outbound message we sent belongs to a task's conversation,
 *  so a WhatsApp quote-reply to it routes straight back to that task. */
export async function mapSentMessage(waMessageId: string, conversationId: string): Promise<void> {
  if (!waMessageId) return;
  try {
    await redisService.getConnection().set(msgMapKey(waMessageId), signNote(msgMapKey(waMessageId), conversationId), "EX", MSGMAP_TTL_S);
  } catch (err) {
    log.warn(`[threads-registry] map failed msg=${waMessageId}: ${errMsg(err)}`);
  }
}

/** The task a person's quote-reply continues, by the id of the message they
 *  replied to. null when it is not a reply to a message we tracked. */
export async function taskForReply(
  accountId: string,
  chatId: string,
  waMessageId: string | undefined,
): Promise<ChatTask | null> {
  if (!waMessageId) return null;
  try {
    const conversationId = readNote<string>(msgMapKey(waMessageId), await redisService.getConnection().get(msgMapKey(waMessageId)));
    if (!conversationId) return null;
    const key = tasksKey(accountId, chatId);
    return readNote<ChatTask>(`${key}:${conversationId}`, await redisService.getConnection().hget(key, conversationId));
  } catch (err) {
    log.warn(`[threads-registry] reply lookup failed account=${accountId} chat=${chatId}: ${errMsg(err)}`);
    return null;
  }
}
