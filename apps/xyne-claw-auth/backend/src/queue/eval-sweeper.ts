import { createLogger } from "../logger.js";
import { errMsg } from "../lib/errors.js";
import {
  allTerminal,
  claimEvalFinalize,
  clearEvalState,
  listPendingEvals,
  readEvalResults,
  type EvalState,
} from "../lib/eval-run.js";
import { runAs } from "../acl/principal.js";
import { userPrincipal } from "../acl/identity.js";
import { finalizeEval } from "../lib/webhook-commands/eval.js";

const log = createLogger("eval-sweeper");

const SWEEP_MS = Math.max(5_000, Number(process.env["EVAL_SWEEP_MS"]) || 15_000);

let timer: NodeJS.Timeout | undefined;
let sweeping = false;

async function sweep(): Promise<void> {
  if (sweeping) return;
  sweeping = true;
  try {
    const pending = await listPendingEvals();
    for (const state of pending) {
      // The arms are the asker's runs: read and report them as that person. An eval saved before
      // evals named their person and org can't be read as anyone: drop it rather than retry it
      // every tick until its TTL.
      if (!state.userId || !state.orgId) {
        if (await claimEvalFinalize(state.id)) {
          log.warn(`[eval-sweeper] dropped ${state.id}: it names no person and org (saved before they were recorded)`);
          await clearEvalState(state.id);
        }
        continue;
      }
      const principal = await userPrincipal(state.userId, state.orgId).catch(() => null);
      if (!principal) continue;
      await runAs(principal, () => sweepOne(state));
    }
  } catch (err) {
    log.warn(`[eval-sweeper] sweep failed: ${errMsg(err)}`);
  } finally {
    sweeping = false;
  }
}

async function sweepOne(state: EvalState): Promise<void> {
  const results = await readEvalResults(state.dispatches).catch(() => null);
  if (!results) return;
  const expired = Date.now() > Date.parse(state.deadlineAt);
  if (!allTerminal(results) && !expired) return;
  if (!(await claimEvalFinalize(state.id))) return;
  try {
    await finalizeEval(state, log);
  } catch (err) {
    log.warn(`[eval-sweeper] finalize failed for ${state.id}: ${errMsg(err)}`);
  }
  await clearEvalState(state.id);
}

export function initEvalSweeper(): void {
  if (timer) return;
  timer = setInterval(() => void sweep(), SWEEP_MS);
  timer.unref();
  log.info("[eval-sweeper] Worker started");
}

export async function closeEvalSweeper(): Promise<void> {
  if (!timer) return;
  clearInterval(timer);
  timer = undefined;
}
