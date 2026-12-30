/**
 * A finished run's result for the Spaces route that started the run, with its texts encrypted by the
 * data plane: claw-auth hands over markers and posts what comes back, which it can't read.
 */

import { z } from "zod";
import { collectRefMarkers } from "xyne-claw-shared/text-refs";
import { CONFIG } from "../config.js";
import { createLogger } from "../logger.js";
import { runAs } from "../acl/principal.js";
import { agentPrincipal } from "../acl/identity.js";
import { withClawManifest } from "../surfaces/spaces/client.js";
import { isInternalCallbackOrigin } from "../surfaces/external-api/delivery.js";
import { callbackFetch } from "./safe-fetch.js";
import { DataPlaneError, dataPlaneRunFor, sealSpacesResult } from "./data-plane.js";
import { idsOfNames } from "./mention-lookups.js";
import { prisma } from "../db.js";
import { internalServiceHeaders } from "./internal-service-auth.js";

const log = createLogger("spaces-result");

/** Spaces' routes that take an encrypted result. */
const ROUTES = /^\/api\/internal\/(?:workflows-v2\/claw-callback\/[^/]+|automations\/claw-callback\/[^/]+\/[^/]+|email\/autodraft-callback\/[^/]+\/[^/]+)$/;

/** An email draft names people as text. */
const DRAFTS = "/api/internal/email/";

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

/** A result names its agent by slug and org: a run that never started has no row. */
export interface ResultAgent {
  slug: string;
  orgId: string;
}

/** The agent of a run that has a row. */
export async function agentOfRun(sessionId: string | undefined): Promise<ResultAgent> {
  const run = sessionId ? await prisma.agentRun.findUnique({ where: { sessionId }, select: { agentSlug: true, orgId: true } }) : null;
  if (!run?.orgId) throw new DataPlaneError(404, "the result's run was not found");
  return { slug: run.agentSlug, orgId: run.orgId };
}

/** Posts `result` to `target`; the answer's status. Throws when it could not be encrypted or sent. */
export function postSpacesResult(target: URL, result: SpacesResult, agent: ResultAgent): Promise<Response> {
  // As the agent itself: a worker has no principal, and a timer has another run's.
  return runAs(agentPrincipal(agent.orgId, agent.slug), () => post(target, result, agent));
}

async function post(target: URL, result: SpacesResult, named: ResultAgent): Promise<Response> {
  const workspace = z.string().min(1).parse(target.searchParams.get("workspaceId"));
  const agent = await prisma.agent.findFirst({ where: { slug: named.slug, orgId: named.orgId }, select: { id: true, orgId: true } });
  if (!agent) throw new DataPlaneError(404, "the result's agent was not found");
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
    const seal = (mentions?: Awaited<ReturnType<typeof idsOfNames>>) => sealSpacesResult({ agent, workspace, path: target.pathname, run, manifest, body, runId, note, mentions });
    let sealed = await seal(target.pathname.startsWith(DRAFTS) ? undefined : []);
    if (sealed.names.length > 0) {
      const found = await idsOfNames(sealed.names, { clawAgentId: agent.id, workspaceId: workspace });
      if (found.length > 0) sealed = await seal(found);
    }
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
