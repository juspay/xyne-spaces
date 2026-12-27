/** Pending questions (routes/pending-questions.ts): Redis, keyed by question id, 24 hours. */
import type { UserQuestion } from "xyne-claw-shared";
import { redisService } from "../redis.js";
import { readNote } from "./session-note.js";

export const PENDING_QUESTION_PREFIX = "sealed:pending-question:";
export const PENDING_QUESTION_TTL = 86400; // 24 hours
export interface StoredQuestion {
  questionId: string;
  userId: string;
  agentSlug: string;
  channelId: string;
  conversationId: string;
  /** The asking run: its question texts are markers, which the data plane fills for that run's id. */
  sessionId: string;
  questions: UserQuestion[];
}

export async function getQuestion(questionId: string): Promise<StoredQuestion | null> {
  const redis = redisService.getConnection();
  const key = `${PENDING_QUESTION_PREFIX}${questionId}`;
  return readNote<StoredQuestion>(key, await redis.get(key));
}

/** Atomically fetch-and-remove a pending question (getdel). Used by the
 *  answer path so a question can't be consumed twice. */
export async function consumeQuestion(questionId: string): Promise<StoredQuestion | null> {
  const redis = redisService.getConnection();
  const key = `${PENDING_QUESTION_PREFIX}${questionId}`;
  return readNote<StoredQuestion>(key, await redis.getdel(key));
}

