import { judgePass, type JudgeAnswer, type PassJudge } from "../lib/data-plane.js";
import { REF_MARKER_START } from "xyne-claw-shared/text-refs";
import { errMsg } from "../lib/errors.js";
import { createLogger } from "../logger.js";
import type { LoopNode } from "./engine.js";

const log = createLogger("loop-graph");

export interface Decision {
  answers: Record<string, JudgeAnswer>;
  unavailable: boolean;
  error?: string;
}

/**
 * Judges the pass that just ended: `judge` on its stored result, whose references the data plane
 * opens (lib/data-plane.ts judgePass). No judge (a question that isn't a stored text), nothing to
 * judge or a failed call leaves the decision unavailable.
 */
export function judgeNode<L extends { decision?: Decision }, C>(opts: {
  judge: PassJudge | undefined;
  pass: (ledger: L, ctx: C) => { sessionId?: string | undefined; result?: string | undefined };
}): LoopNode<L, C, never> {
  return {
    kind: "decide",
    run: async (ledger, ctx) => {
      const decision = await decide(opts.judge, opts.pass(ledger, ctx));
      log.info(
        `[loop] decide ${Object.entries(decision.answers).map(([id, a]) => `${id}=${formatAnswer(a)}`).join(" ")}${decision.unavailable ? ` (judge unavailable${decision.error ? `: ${decision.error}` : ""})` : ""}`,
      );
      return { ledger: { ...ledger, decision } };
    },
  };
}

async function decide(judge: PassJudge | undefined, pass: { sessionId?: string | undefined; result?: string | undefined }): Promise<Decision> {
  const unavailable = (error: string): Decision => ({ answers: {}, unavailable: true, error });
  if (!judge) return unavailable("no stored judge question");
  if (!pass.sessionId || !hasRef(pass.result)) return unavailable("nothing to judge");
  return judgePass(pass.sessionId, pass.result, judge).catch((err: unknown) => unavailable(errMsg(err)));
}

const hasRef = (text: string | undefined): text is string => !!text?.includes(REF_MARKER_START);

function formatAnswer(answer: JudgeAnswer): string {
  if (answer.value === null) return "none";
  return `${String(answer.value)}${answer.unsure ? "?" : ""}(${answer.confidence ?? "-"})`;
}

export function decided(decision: Decision | undefined, question: string, value: string | number | boolean): boolean {
  const answer = decision?.answers[question];
  return Boolean(answer && !answer.unsure && answer.value === value);
}

export function unsure(decision: Decision | undefined, question: string): boolean {
  const answer = decision?.answers[question];
  return !decision || decision.unavailable || !answer || answer.unsure || answer.value === null;
}
