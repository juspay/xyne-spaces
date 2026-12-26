// Claw agent runs started from inside an artifact app, served by claw-auth at
// `/claw/api/v1/artifact-app-agents`. Uses `clawRequest` for the same reason
// artifactAppsService does: the rows live in claw-auth's database, and there is
// no Spaces-side record to proxy.
//
// Dispatch is deliberately NOT a streaming call. `startArtifactAppAgentRun`
// returns as soon as the run is accepted; the run itself continues server-side
// whether or not anyone is watching. Progress is read separately, off the live
// conversation stream, so closing the app cannot cancel work.
//
// The prompt goes the way a chat question does (xyneAIStream.worker.ts): sealed here for the
// data plane, the run signed by this browser's device, the answer encrypted to its transit key.
// claw-auth relays the box; a run it lists holds markers, opened by `openArtifactAppAgentRun`.

import {
  checkCitations,
  transitHeaders,
} from '../../../../../packages/xyne-claw-shared/browser/transit';
import {
  prepareChatTurn,
  type TaskIntake,
} from '../../../../../packages/xyne-claw-shared/browser/device';
import { HttpError } from '../../../../../packages/xyne-claw-shared/browser/util';
import { hasAnyMarker } from '../../../../../packages/xyne-claw-shared/src/text-refs';
import { CLAW_API_BASE, clawRequest, openClawRunTextOrThrow } from './clawRequest';

/**
 * `path` of claw-auth's artifact-app-agents routes. Replies come as they are: a run's text is
 * opened by `openArtifactAppAgentRun` only, once the run is known to be this app's.
 */
const request = <T>(path: string, init?: Parameters<typeof clawRequest>[1]): Promise<T> =>
  clawRequest<T>(`/api/v1/artifact-app-agents${path}`, { ...init, openTexts: false });

export type ArtifactAppAgentRunStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled';

/** An agent the viewer may drive from this app. */
export interface ArtifactAppAgent {
  slug: string;
  name: string;
  description: string;
  color: string;
}

export interface ArtifactAppAgentRun {
  id: string;
  sessionId: string | null;
  /** What the live stream attaches to. Stable per (app, viewer, runKey). */
  conversationId: string;
  agentSlug: string;
  runKey: string;
  prompt: string;
  status: ArtifactAppAgentRunStatus;
  /** The final answer. Null until the run completes; as listed, a marker (openArtifactAppAgentRun). */
  output: string | null;
  /** The citations the answer may name, for checking it once opened. */
  citationTokens?: string[];
  error: string | null;
  toolInvocations: unknown;
  currentToolLabel: string | null;
  completedAt: string | null;
  createdAt: string;
}

/** What claw-auth answers a start with: the rest is known once the run is read. */
export type StartedArtifactAppAgentRun = Pick<
  ArtifactAppAgentRun,
  'id' | 'sessionId' | 'conversationId' | 'agentSlug' | 'runKey' | 'status'
>;

/** Identifies the app: its saved id once saved, its attachment before that. */
export interface ArtifactAppRef {
  appId?: string | undefined;
  attachmentId?: string | undefined;
}

/** claw-auth named a run that isn't this app's: nothing is signed for it, and none of it is opened. */
export class RunMismatchError extends Error {
  constructor() {
    super("This agent run doesn't match this app, so it was stopped here. Reload and try again.");
    this.name = 'RunMismatchError';
  }
}

/**
 * Checks the conversation claw-auth names is this app's thread `key` (its artifact-app-agents.ts
 * conversationIdFor: `app_<app>_<viewer hash>_<key>`), and the agent the one asked for, if any.
 */
function checkRun(
  target: ArtifactAppRef & { key?: string | undefined; agentSlug?: string | undefined },
  named: { conversationId: string; agentSlug: string },
): void {
  const start = `app_${target.appId ?? target.attachmentId}_`;
  const end = `_${(target.key ?? 'default').trim()}`;
  const { conversationId, agentSlug } = named;
  const ours =
    conversationId.startsWith(start) &&
    conversationId.endsWith(end) &&
    /^[0-9a-f]{12}$/.test(conversationId.slice(start.length, -end.length));
  if (!ours || (target.agentSlug && target.agentSlug !== agentSlug)) throw new RunMismatchError();
}

function refQuery(ref: ArtifactAppRef): string {
  const params = new URLSearchParams();
  if (ref.appId) params.set('appId', ref.appId);
  else if (ref.attachmentId) params.set('attachmentId', ref.attachmentId);
  return params.toString();
}

/**
 * Agents this viewer can drive from this app — already intersected server-side
 * with anything the app declared, so the result is directly renderable as a
 * picker. An empty list means the viewer has access to none of them, which is a
 * normal outcome for a published app pinned to the author's personal agent.
 */
export async function listArtifactAppAgents(
  ref: ArtifactAppRef,
): Promise<{ agents: ArtifactAppAgent[]; declared: string[] }> {
  return request(`/agents?${refQuery(ref)}`);
}

/** As long as an app's prompt may be. claw-auth can't count a sealed one, only bound its box. */
const MAX_PROMPT_CHARS = 8000;

/**
 * Start a run. Resolves once claw has accepted it — NOT when it finishes.
 *
 * `key` names the conversation: repeat calls on one key continue that thread, so
 * the agent keeps its context across turns. Only one run per key may be in
 * flight; a second returns 409.
 *
 * Without `agentSlug`, claw-auth picks the agent. The app's id, the thread's key and the agent
 * are sent in the open, with the prompt's command (`/design`) if it has one. Rejects with the
 * device client's HttpError when this browser isn't approved for Claw: nothing of the prompt was
 * sent then.
 */
export async function startArtifactAppAgentRun(
  input: ArtifactAppRef & {
    prompt: string;
    agentSlug?: string | undefined;
    key?: string | undefined;
  },
): Promise<{ run: StartedArtifactAppAgentRun }> {
  const { prompt, agentSlug: agent, key: thread, ...ref } = input;
  // As claw-auth reads them.
  const [agentSlug, key] = [agent?.trim(), thread?.trim()];
  const text = prompt.trim();
  if (!text) throw new Error('The prompt is empty.');
  if (text.length > MAX_PROMPT_CHARS) {
    throw new Error(`The prompt is too long: at most ${MAX_PROMPT_CHARS} characters.`);
  }
  // Which agent and conversation the run is for (both signed below), and the key to seal to.
  const target = new URLSearchParams(refQuery(ref));
  if (agentSlug) target.set('agentSlug', agentSlug);
  if (key) target.set('key', key);
  const run = await request<{ conversationId: string; agentSlug: string; intake: TaskIntake }>(
    `/intake?${target.toString()}`,
  );
  checkRun({ ...ref, key, agentSlug }, run);
  const transit = await transitHeaders();
  const transitKey = transit['x-claw-transit-key'];
  if (!transitKey) throw new Error("This browser can't use encryption, which agent runs need.");
  const turn = await prepareChatTurn({
    clawApiBase: CLAW_API_BASE,
    slug: run.agentSlug,
    conversationId: run.conversationId,
    text,
    transitKey,
    intake: run.intake,
  });
  const started = await request<{ run: StartedArtifactAppAgentRun }>('/runs', {
    method: 'POST',
    headers: { ...transit, ...turn.headers },
    body: JSON.stringify({
      ...ref,
      ...(key ? { key } : {}),
      agentSlug: run.agentSlug,
      sealedTask: turn.sealedTask,
      ...(turn.command ? { command: turn.command } : {}),
    }),
  });
  checkRun({ ...ref, key, agentSlug: run.agentSlug }, started.run);
  return started;
}

/**
 * This viewer's runs for an app, newest first. This is the resync read: an app
 * reopened an hour later finds its earlier work here without having stored
 * anything client-side.
 */
export async function listArtifactAppAgentRuns(
  ref: ArtifactAppRef,
  key?: string,
): Promise<{ runs: ArtifactAppAgentRun[] }> {
  const q = refQuery(ref);
  return request(`/runs?${q}${key ? `&key=${encodeURIComponent(key.trim())}` : ''}`);
}

export async function getArtifactAppAgentRun(runId: string): Promise<{ run: ArtifactAppAgentRun }> {
  return request(`/runs/${encodeURIComponent(runId)}`);
}

/**
 * Why an answer stays sealed here: this browser needs approving, claw couldn't be reached (try
 * again), or the text can't be opened in this browser at all.
 */
export type SealedBecause = 'unapproved' | 'unavailable' | 'unopenable';

/**
 * A run of `app`'s thread as the app gets it: its answer and tool calls opened for this browser,
 * the answer's citations checked. `sealed` says why the answer couldn't be opened (`output` is
 * null then).
 */
export async function openArtifactAppAgentRun(
  app: ArtifactAppRef & { key: string },
  listed: ArtifactAppAgentRun,
): Promise<{ run: ArtifactAppAgentRun; sealed?: SealedBecause }> {
  checkRun(app, listed);
  let run = listed;
  let sealed: SealedBecause = 'unopenable';
  try {
    run = await openClawRunTextOrThrow(listed.agentSlug, listed.conversationId, listed);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 0;
    // 403: no approved device here, or Claw refused the one there is. 404: claw-auth has nothing to open.
    if (status !== 404) sealed = status === 403 ? 'unapproved' : 'unavailable';
  }
  if (run.output === null) return { run };
  if (hasAnyMarker(run.output)) return { run: { ...run, output: null }, sealed };
  const cards = Array.isArray(run.toolInvocations)
    ? (run.toolInvocations as Array<{ result?: unknown }>)
    : [];
  return { run: { ...run, output: checkCitations(run.output, cards, run.citationTokens) } };
}

export async function cancelArtifactAppAgentRun(runId: string): Promise<{ status: string }> {
  return request(`/runs/${encodeURIComponent(runId)}/cancel`, { method: 'POST' });
}
