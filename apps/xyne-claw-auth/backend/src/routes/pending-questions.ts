/**
 * Pending questions — Redis-backed ephemeral store.
 *
 * POST /pending-questions  — store a question (called by ask-user-question tool)
 * GET  /pending-questions/:id — retrieve a question (called by flow-action)
 *
 * Auth: the runtime's service assertion (also enforced at the mount) and the run's token: a run
 * stores questions for its own person only, and reads back only its person's. Questions carry
 * another user's prompt context, and the question ID is the only lookup key.
 */

import { Router, type Request, type Response } from "express";
import { asyncHandler, ok, badRequest, notFound } from "../lib/http.js";
import { redisService } from "../redis.js";
import { requireRuntime } from "../lib/service-assertion.js";
import { requireAgentRun } from "../middleware/require-auth.js";
import { runCallLimiter } from "../middleware/rate-limiters.js";
import { guard } from "../acl/guard.js";
import { ownQuestion, self } from "../acl/policies/runtime.js";
import { principalOf, type PersonPrincipal, type Principal } from "../acl/principal.js";
import type { UserQuestion } from "xyne-claw-shared";
import { PENDING_QUESTION_PREFIX, PENDING_QUESTION_TTL, getQuestion, type StoredQuestion } from "../lib/pending-questions.js";

import { createLogger } from "../logger.js";
import { signNote } from "../lib/session-note.js";
const log = createLogger("pending-questions");

const MAX_QUESTION_SET_CHARS = 64 * 1024;

const router = Router();

// POST / — store a pending question
router.post("/", requireRuntime, requireAgentRun, runCallLimiter, guard({ who: ["run"], body: { userId: self } }), asyncHandler(async (req: Request, res: Response) => {
  const { questionId, userId, agentSlug, channelId, conversationId, questions } = req.body as {
    questionId?: string;
    userId?: string;
    agentSlug?: string;
    channelId?: string;
    conversationId?: string;
    questions?: UserQuestion[];
  };

  if (!questionId || !Array.isArray(questions) || questions.length === 0) {
    throw badRequest("questionId and questions are required");
  }

  const data: StoredQuestion = {
    questionId,
    // the run's person, in the form the run named them (the answer card carries the same id)
    userId: userId ?? (principalOf(req) as PersonPrincipal).userId,
    agentSlug: agentSlug ?? "",
    channelId: channelId ?? "",
    conversationId: conversationId ?? "",
    sessionId: (principalOf(req) as Extract<Principal, { kind: "run" }>).sessionId,
    questions,
  };

  const redis = redisService.getConnection();
  const key = `${PENDING_QUESTION_PREFIX}${questionId}`;
  if (JSON.stringify(data).length > MAX_QUESTION_SET_CHARS) throw badRequest("The questions are too long");
  const value = signNote(key, data);
  // An id already in use is stored again only for the person it was asked to: a run can't replace another's.
  if ((await redis.set(key, value, "EX", PENDING_QUESTION_TTL, "NX")) !== "OK") {
    if (!(await ownQuestion(principalOf(req)!, questionId))) throw notFound("Not found");
    await redis.set(key, value, "EX", PENDING_QUESTION_TTL);
  }

  log.info(`[pending-questions] Stored question set ${questionId} (${questions.length} questions)`);
  ok(res);
}));

// GET /:id — retrieve a pending question
router.get("/:id", requireRuntime, requireAgentRun, guard({ who: ["run"], params: { id: ownQuestion } }), asyncHandler(async (req: Request, res: Response) => {
  const questionId = (req.params as { id: string }).id;
  const data = await getQuestion(questionId);
  if (!data) {
    throw notFound("Question not found or expired");
  }
  ok(res, data);
}));

export { router as pendingQuestionsRouter };
