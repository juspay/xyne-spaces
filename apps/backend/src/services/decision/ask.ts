import { setTimeout as sleep } from 'node:timers/promises';
import { recordRun, type RunRole } from '@/services/otel/decisionMetrics';
import { asNoulQuestions, readNouls } from './classifierClient';
import { askEngine, type AskOptions } from './engines';
import { compareInBackground } from './evaluation';
import { configuredEngine, isEngineConfigured } from './targets';
import { holdsBox } from './unreadableState';
import type { DecisionAnswer, DecisionQuestion, DecisionState, QuestionFeature, YesNoQuestion } from './types';

const RETRY_DELAY_MS = 1_000;

export interface AskDecisionOptions extends AskOptions {
  /** shadow: asked alongside a live LLM, so the answer is not the one users get. */
  role?: RunRole;
  /** Tries after the first when the request fails (timeout, network or error status). Default 0. */
  retries?: number;
}

/**
 * Typed questions about `state`, answered by the configured engine (DECISION_ENGINE) and
 * measured as `feature`: every call counts toward that engine's latency and outcome, and a live
 * one is queued to be put to the other engines as well. Every engine answers in the same shapes, under
 * the same rules as requestClassifierAnswers. Never throws.
 */
export async function askDecision(
  feature: QuestionFeature,
  state: DecisionState,
  questions: Record<string, DecisionQuestion>,
  timeoutMs: number,
  signal?: AbortSignal,
  { role = 'live', retries = 0, ...options }: AskDecisionOptions = {}
): Promise<Record<string, DecisionAnswer> | null> {
  const engine = configuredEngine();
  if (!isEngineConfigured(engine)) return null;

  let run = await askEngine(engine, feature, state, questions, timeoutMs, signal, options);
  for (let retry = 1; retry <= retries && run.outcome === 'failed' && !signal?.aborted; retry++) {
    recordRun(feature, run, role);
    await sleep(RETRY_DELAY_MS * 2 ** retry); // doubles each retry: 2 s, 4 s, 8 s, ...
    run = await askEngine(engine, feature, state, questions, timeoutMs, signal, options);
  }
  // Cancelled by the caller: says nothing about the engine.
  if (signal?.aborted) return run.answer;

  recordRun(feature, run, role);
  // A shadow answer was never shown to anyone, so it can't stand in for the live one. A sealed
  // state or instruction is not queued: job data in Redis carries no sealed text, and the
  // comparison has no row to re-read it from.
  if (role === 'live' && !holdsBox(state) && !holdsBox(questions)) {
    compareInBackground(feature, engine, state as string | Record<string, unknown>, questions, run.answer);
  }
  return run.answer;
}

/** Yes/no questions through askDecision: P(yes) per question, null unless every answer is usable. */
export const askDecisionNouls = async (
  feature: QuestionFeature,
  state: DecisionState,
  questions: Record<string, YesNoQuestion>,
  timeoutMs: number,
  options: Pick<AskDecisionOptions, 'workspaceId'> = {}
): Promise<Record<string, number> | null> =>
  readNouls(await askDecision(feature, state, asNoulQuestions(questions), timeoutMs, undefined, options));
