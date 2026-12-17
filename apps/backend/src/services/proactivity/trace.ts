import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { UnreadableString } from '@xyne/spec';
import { askDecision } from '@/services/decision/ask';
import type { DecisionAnswer, DecisionQuestion, DecisionState } from '@/services/decision/types';
import { unreadableTextValue } from '@/services/llm/unreadablePrompt';
import type { PolicyQuestion, PolicyState, PolicyText, XorClient } from './policy';

/** Stored in place of text that quotes sealed messages: tracing keeps no copy of it. */
const SEALED_IN_TRACE = '[sealed message text]';

/** Policy text as one value: plain text, or one box when it quotes sealed text (joinText compose). */
const valueOf = (text: PolicyText, workspaceId: string): Promise<string | UnreadableString> =>
  typeof text === 'string' ? Promise.resolve(text) : unreadableTextValue(text, { workspaceId });

/**
 * The policy's request as XOR takes it: every UnreadableText made one whole value (the egress
 * gateway opens only those), its keys under `workspaceId`.
 */
export async function resolveXorRequest(
  state: PolicyState,
  questions: Record<string, PolicyQuestion>,
  workspaceId: string
): Promise<{ state: DecisionState; questions: Record<string, DecisionQuestion> }> {
  const resolvedState: DecisionState =
    typeof state === 'string' || Array.isArray(state)
      ? await valueOf(state as PolicyText, workspaceId)
      : Object.fromEntries(
          await Promise.all(
            Object.entries(state).map(async ([key, value]) => [key, await valueOf(value, workspaceId)] as const)
          )
        );
  const resolvedQuestions = Object.fromEntries(
    await Promise.all(
      Object.entries(questions).map(
        async ([key, question]) =>
          [key, { ...question, instructions: await valueOf(question.instructions, workspaceId) }] as const
      )
    )
  ) as Record<string, DecisionQuestion>;
  return { state: resolvedState, questions: resolvedQuestions };
}

/** The policy's XOR client for a workspace: askDecision with the request resolved. */
export const xorClientFor =
  (workspaceId: string): XorClient =>
  async (state, questions, timeoutMs): Promise<Record<string, DecisionAnswer> | null> => {
    const request = await resolveXorRequest(state, questions, workspaceId);
    return askDecision('agent_proactivity', request.state, request.questions, timeoutMs, undefined, { workspaceId });
  };

/** One XOR request as it was made: kept so a message's whole journey can be traced. */
export interface XorCall {
  state: DecisionState;
  questions: Record<string, DecisionQuestion>;
  /** Probability of yes per question key; empty when XOR did not answer. */
  probabilities: Record<string, number>;
  durationMs: number;
  failed: boolean;
}

export type XorStep = 'gate' | 'bump_gate' | 'route' | 'before_posting' | 'follow_up';

/** An XOR client that remembers each request, for the policy to ask through. */
export class XorRecorder {
  private calls: XorCall[] = [];

  constructor(private readonly workspaceId: string) {}

  readonly client: XorClient = async (policyState, policyQuestions, timeoutMs) => {
    const started = Date.now();
    const { state, questions } = await resolveXorRequest(policyState, policyQuestions, this.workspaceId);
    const answers = await askDecision('agent_proactivity', state, questions, timeoutMs, undefined, {
      workspaceId: this.workspaceId,
    });
    const probabilities: Record<string, number> = {};
    for (const [key, answer] of Object.entries(answers ?? {})) {
      if (answer?.type === 'noul') probabilities[key] = answer.noul;
      if (answer?.type === 'choice') {
        for (const [option, p] of Object.entries(answer.probabilities)) {
          probabilities[`${key}_${option}`] = p;
        }
      }
    }
    this.calls.push({
      state,
      questions,
      probabilities,
      durationMs: Date.now() - started,
      failed: answers === null,
    });
    return answers;
  };

  /** The requests made since the last take. */
  take(): XorCall[] {
    return this.calls.splice(0);
  }
}

/** Text for the trace tables, which are not sealed: a sealed value is never copied there. */
const traceText = (value: unknown): string =>
  typeof value === 'string' ? value : value instanceof UnreadableString ? SEALED_IN_TRACE : JSON.stringify(value);

/** What XOR read, as text: the conversation, or each part of it by name. */
const inputText = (state: XorCall['state']): string =>
  typeof state === 'string' || state instanceof UnreadableString
    ? traceText(state)
    : Object.entries(state)
        .map(([name, value]) => `${name}:\n${traceText(value)}`)
        .join('\n\n');

/** Store a step's XOR requests against its decision. Never fails the decision. */
export async function saveXorCalls(
  decision: { id: string; workspaceId: string; channelId: string },
  step: XorStep,
  calls: XorCall[],
  agentSlug?: string
): Promise<void> {
  for (const call of calls) {
    try {
      const row = await db.agentProactivityXorCall.create({
        data: {
          workspaceId: decision.workspaceId,
          decisionId: decision.id,
          channelId: decision.channelId,
          step,
          ...(agentSlug ? { agentSlug } : {}),
          input: inputText(call.state),
          durationMs: call.durationMs,
          failed: call.failed,
        },
        select: { id: true },
      });
      await db.agentProactivityXorQuestion.createMany({
        data: Object.entries(call.questions).flatMap(([key, question]) =>
          // A choice is saved as a row per option, its text quoted as a yes/no's would be.
          (question.type === 'choice'
            ? Object.entries(question.criteria).map(([option, text]) => ({
                key: `${key}_${option}`,
                instructions: `${traceText(question.instructions)}\n"""\n${text}\n"""`,
              }))
            : [{ key, instructions: traceText(question.instructions) }]
          ).map((q) => ({
            workspaceId: decision.workspaceId,
            callId: row.id,
            channelId: decision.channelId,
            ...q,
            criteriaTrue: question.type === 'noul' ? (question.criteria?.true ?? null) : null,
            criteriaFalse: question.type === 'noul' ? (question.criteria?.false ?? null) : null,
            probability: call.probabilities[q.key] ?? null,
          }))
        ),
      });
    } catch (error) {
      logger.warn('[Proactivity] could not save an XOR call for tracing', {
        decisionId: decision.id,
        step,
        error,
      });
    }
  }
}
