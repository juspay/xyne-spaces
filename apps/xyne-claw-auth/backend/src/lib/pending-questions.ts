/** Pending questions (routes/pending-questions.ts): Redis, keyed by question id, 24 hours. */
import type { UserQuestion } from "xyne-claw-shared";
import { redisService } from "../redis.js";

export const PENDING_QUESTION_PREFIX = "pending-question:";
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
  const raw = await redis.get(`${PENDING_QUESTION_PREFIX}${questionId}`);
  if (!raw) return null;
  return JSON.parse(raw) as StoredQuestion;
}

/** Atomically fetch-and-remove a pending question (getdel). Used by the
 *  answer path so a question can't be consumed twice. */
export async function consumeQuestion(questionId: string): Promise<StoredQuestion | null> {
  const redis = redisService.getConnection();
  const raw = await redis.getdel(`${PENDING_QUESTION_PREFIX}${questionId}`);
  if (!raw) return null;
  return JSON.parse(raw) as StoredQuestion;
}

