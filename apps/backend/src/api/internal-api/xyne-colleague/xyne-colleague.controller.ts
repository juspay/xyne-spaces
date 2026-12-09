import { randomUUID } from 'crypto';
import type { Response } from 'express';
import { CallStatus } from '@xyne/shared';
import { internalApi } from '@xyne/spec';
import { ContractError, controller, stream } from '@/framework/api';
import { repositories } from '@/database/repositories';
import { redisService } from '@/services/redisService';
import { clawClient } from '@/automations/services/claw-client';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';

/**
 * Xyne Colleague's claw agent (XYNE_COLLEAGUE_CLAW_AGENT), for the colleague's LiveKit worker
 * (python-agent colleague/claw.py). The agent runs as itself in claw-auth, in the call's
 * workspace; Spaces keeps only the call's generation, and each reset starts a new one.
 */

const TTL_SECONDS = 24 * 60 * 60;
const LIVE = new Set<string>([CallStatus.ACTIVE, CallStatus.IN_PROGRESS]);

const genKey = (callId: string) => `xyne-colleague:${callId}:gen`;
const conversation = (workspaceId: string, callId: string, gen: string) => ({
  agentSlug: config.xyneColleague.clawAgentSlug,
  workspaceId,
  conversationKey: `call:${callId}:${gen}`,
});
const unavailable = () => new ContractError(503, { success: false, error: 'Xyne Colleague is unavailable' });

/** The call, 404 when there is none; 409 when it must be live and is not. */
async function findCall(callId: string, live = true) {
  const call = await repositories.calls.findByExternalId(callId);
  if (!call) throw new ContractError(404, { success: false, error: 'Call not found' });
  if (live && !LIVE.has(call.status)) throw new ContractError(409, { success: false, error: 'The call is not live' });
  return call;
}

/** The call's current generation, created (NX) on first use so concurrent turns agree on it. */
async function currentGeneration(callId: string): Promise<string> {
  const fresh = randomUUID();
  if (await redisService.set(genKey(callId), fresh, TTL_SECONDS, true)) return fresh;
  return (await redisService.get(genKey(callId))) ?? fresh;
}

/** claw-auth's refusal as ours: its 4xx as is, 5xx and its 401 (our signature refused) as 503. */
async function refusal(upstream: globalThis.Response): Promise<ContractError> {
  const json = (await upstream.json().catch(() => ({}))) as { error?: unknown };
  if (upstream.status >= 500 || upstream.status === 401) return unavailable();
  return new ContractError(upstream.status, { success: false, error: typeof json.error === 'string' ? json.error : 'Refused' });
}

/** Copy claw-auth's stream to the worker as it arrives, honouring backpressure. */
async function pipeBody(body: ReadableStream<Uint8Array>, res: Response, signal: AbortSignal): Promise<void> {
  const reader = body.getReader();
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && !res.writableEnded && !res.write(Buffer.from(value))) {
        await new Promise<void>((resolve) => {
          res.once('drain', resolve);
          res.once('close', resolve);
        });
      }
    }
  } catch (err) {
    // The worker left, which aborted the fetch: nothing to report to anyone.
    if (!signal.aborted) throw err;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* already released */
    }
    if (!res.writableEnded) res.end();
  }
}

/** POST /internal/xyne-colleague/:callId/turn: claw-auth's SSE (frames and pings), passed through. */
export const colleagueTurn = controller(internalApi.xyneColleague.turn, async ({ params, body }) => {
  const call = await findCall(params.callId);
  const gen = await currentGeneration(params.callId);
  const abort = new AbortController();
  const upstream = await clawClient
    .streamAgentConversation(
      { ...conversation(call.workspaceId, params.callId, gen), message: body.text, ...(body.context ? { context: body.context } : {}) },
      abort.signal,
    )
    .catch((error: unknown) => void logger.warn(`[xyneColleague] ${params.callId} claw-auth unreachable`, error));
  if (!upstream?.ok || !upstream.body) throw upstream ? await refusal(upstream) : unavailable();
  const frames = upstream.body;

  return stream(async (res) => {
    // Typed handlers get no res, so a worker that left during the wait above is only seen here.
    if (res.destroyed) return abort.abort();
    // The worker dropped the turn: so does claw-auth, which then ends the run.
    res.on('close', () => abort.abort());
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Content-Encoding': 'none',
    });
    res.socket?.setNoDelay(true);
    res.flushHeaders();
    await pipeBody(frames, res, abort.signal);
  });
});

/** POST /internal/xyne-colleague/:callId/stop */
export const colleagueStop = controller(internalApi.xyneColleague.stop, async ({ params }) => {
  const call = await findCall(params.callId, false);
  const gen = await redisService.get(genKey(params.callId));
  if (!gen) return { success: true as const, cancelled: 0 };
  try {
    return { success: true as const, cancelled: await clawClient.cancelAgentConversation(conversation(call.workspaceId, params.callId, gen)) };
  } catch (error) {
    logger.warn(`[xyneColleague] ${params.callId} stop failed`, error);
    throw unavailable();
  }
});

/** POST /internal/xyne-colleague/:callId/reset: a new generation first, then the old one's run is cancelled. */
export const colleagueReset = controller(internalApi.xyneColleague.reset, async ({ params }) => {
  const call = await findCall(params.callId);
  const old = await redisService.get(genKey(params.callId));
  const generation = randomUUID();
  await redisService.set(genKey(params.callId), generation, TTL_SECONDS);
  if (old) {
    // The reset stands even if the old run cannot be reached; its turn stream still ends on its own.
    await clawClient
      .cancelAgentConversation(conversation(call.workspaceId, params.callId, old))
      .catch((error) => logger.warn(`[xyneColleague] ${params.callId} reset could not cancel the old run`, error));
  }
  return { success: true as const, generation };
});
