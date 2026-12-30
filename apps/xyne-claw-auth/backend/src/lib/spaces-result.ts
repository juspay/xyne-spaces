/**
 * A finished run's result for the Spaces route that started the run, with its texts encrypted by the
 * data plane: claw-auth hands over markers and posts what comes back, which it can't read.
 */

import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { collectRefMarkers } from "xyne-claw-shared/text-refs";
import { CONFIG } from "../config.js";
import { createLogger } from "../logger.js";
import { withClawManifest } from "../surfaces/spaces/client.js";
import { isInternalCallbackOrigin } from "../surfaces/external-api/delivery.js";
import { callbackFetch } from "./safe-fetch.js";
import { DataPlaneError, dataPlaneRunFor, sealSpacesResult } from "./data-plane.js";
import { prisma } from "../db.js";
import { internalServiceHeaders } from "./internal-service-auth.js";
import { errMsg } from "./errors.js";

const log = createLogger("spaces-result");

/** Spaces' routes that take an encrypted result. */
const ROUTES = /^\/api\/internal\/(?:workflows-v2\/claw-callback\/[^/]+|automations\/claw-callback\/[^/]+\/[^/]+)$/;

/** `url` when it is one of them, on our own Spaces. */
export function spacesResultRoute(url: string): URL | undefined {
  if (!isInternalCallbackOrigin(url)) return undefined;
  const target = new URL(url);
  return ROUTES.test(target.pathname) ? target : undefined;
}

export interface SpacesResult {
  sessionId?: string | undefined;
  status?: string | undefined;
  /** The answer as claw-auth stores it: markers, not text. */
  result: string;
  error?: string | undefined;
  toolsUsed?: string[] | undefined;
  /** Files of the answer: not sent to these routes yet, the answer says so. */
  files: number;
}

/** The run's agent: by its session, else as the caller names it (a run that never started has no row). */
async function agentOf(sessionId: string | undefined, named: { slug: string; orgId: string } | undefined): Promise<{ id: string; orgId: string }> {
  const run = sessionId ? await prisma.agentRun.findUnique({ where: { sessionId }, select: { agentSlug: true, orgId: true } }) : null;
  const by = run?.orgId ? { slug: run.agentSlug, orgId: run.orgId } : named;
  const agent = by ? await prisma.agent.findFirst({ where: by, select: { id: true, orgId: true } }) : null;
  if (!agent) throw new DataPlaneError(404, "the result's agent was not found");
  return agent;
}

/** Between the tries of one delivery. */
const WAITS_MS = [2_000, 10_000, 30_000];
const NOT_DELIVERED = "The agent's answer could not be delivered.";

/** Posts `result` to `target`; the answer's status. Throws when it could not be encrypted or sent. */
export async function postSpacesResult(target: URL, result: SpacesResult, named?: { slug: string; orgId: string }): Promise<Response> {
  const workspace = z.string().min(1).parse(target.searchParams.get("workspaceId"));
  const agent = await agentOf(result.sessionId, named);
  const run = z.string().min(1).parse(target.searchParams.get("runId"));
  if (result.files > 0) log.warn(`[spaces-result] ${result.files} file(s) not sent session=${result.sessionId ?? "?"}`);
  // The data plane adds it to an answer that stays text; a JSON answer has the count beside it.
  const note = result.files > 0 ? `_${result.files} file(s) could not be attached._` : undefined;
  const body = {
    ...(result.sessionId ? { sessionId: result.sessionId } : {}),
    ...(result.status ? { status: result.status } : {}),
    result: result.result,
    ...(result.error ? { error: result.error } : {}),
    ...(result.toolsUsed?.length ? { toolsUsed: result.toolsUsed } : {}),
    ...(result.files > 0 ? { filesNotSent: result.files } : {}),
  };
  // An answer is taken only from the run it is of. A failure needs none: its run may never have started, or be gone.
  const ofRun = body.status !== "failed" || !!body.result || !!note || collectRefMarkers(body).length > 0;
  const runId = ofRun && result.sessionId ? ((await dataPlaneRunFor(result.sessionId)) ?? undefined) : undefined;
  const url = new URL(target);
  if (CONFIG.spacesInternalUrl) {
    const internal = new URL(CONFIG.spacesInternalUrl);
    url.protocol = internal.protocol;
    url.host = internal.host;
  }
  const send = async (manifest: string): Promise<Response> => {
    const sealed = await sealSpacesResult({ agent, workspace, path: target.pathname, run, manifest, body, runId, note });
    const res = await callbackFetch(url.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-claw-transit-lane": String(CONFIG.spacesTransitLane), "x-claw-result-ticket": sealed.ticket, ...internalServiceHeaders("POST", url.toString()) },
      body: sealed.body,
    }, { timeoutMs: 60_000 });
    if (res.status === 409) throw new DataPlaneError(409, "stale-manifest", "stale-manifest");
    return res;
  };
  return withClawManifest(send);
}

/** Tries until Spaces has it, or says no; undefined when it was taken, else why not. */
async function sendUntilTaken(target: URL, result: SpacesResult, named: { slug: string; orgId: string } | undefined): Promise<string | undefined> {
  let unanswered = false;
  for (let tries = 0; ; tries++) {
    let why: string;
    try {
      const res = await postSpacesResult(target, result, named);
      // 410 after a try without an answer: that try was taken.
      if (res.ok || (res.status === 410 && unanswered)) return undefined;
      why = `http_${res.status}`;
      if (res.status < 500 && res.status !== 429) return why;
    } catch (err) {
      why = errMsg(err);
      if (err instanceof DataPlaneError && err.status < 500 && err.status !== 429) return why;
    }
    unanswered = true;
    const pause = WAITS_MS[tries];
    if (pause === undefined) return why;
    log.warn(`[spaces-result] not taken yet session=${result.sessionId ?? "?"}: ${why}`);
    await wait(pause);
  }
}

/**
 * Delivers `result` to the step that waits for it. When it can't be delivered the step is told that
 * the run failed, so it doesn't wait on. Undefined when Spaces took the result, else what happened.
 */
export async function deliverSpacesResult(target: URL, result: SpacesResult, named?: { slug: string; orgId: string }): Promise<string | undefined> {
  const why = await sendUntilTaken(target, result, named);
  // 404, 410: nothing waits for it.
  if (!why || why === "http_404" || why === "http_410") return why;
  const untold = await sendUntilTaken(target, { sessionId: result.sessionId, status: "failed", result: "", error: NOT_DELIVERED, files: 0 }, named);
  return `${why}; ${untold ? `its failure wasn't either: ${untold}` : "the step was told it failed"}`;
}
