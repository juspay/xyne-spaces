import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { config } from '@/config/env';
import { livekitService } from '@/services/liveKitService';
import { redisService } from '@/services/redisService';
import { logger } from '@/utils/logger';

// Newlines removed, so outside text (call ids, errors) can't forge log lines.
const forLog = (value: unknown): string => String(value).replace(/[\r\n]/g, '');

// Ming, the voice agent (tools/ming-call-sandbox), joins every call in the background as it starts
// (callController). The backend mints its LiveKit token and hands it the call's transcript so far
// ({ url, token, context }). Where it runs:
//   - KATA_ROUTER_URL set: a fresh sandbox per call from Claw's Kata template (@xyne/kata-sdk, with
//     Claw's router, namespace and template), the agent's files copied in and started there;
//   - VOICE_AGENT_SANDBOX_URL set (local development): one agent already running, via its control API.
// Off when neither is set.

const kataRouter = () => process.env.KATA_ROUTER_URL || null;
const localUrl = () => (config.env === 'production' ? null : process.env.VOICE_AGENT_SANDBOX_URL?.replace(/\/$/, '') || null);
// Forwarded into a Kata sandbox's environment.
const AGENT_ENV = ['MING_HOST', 'MING_MODEL', 'MING_VOICE', 'OPEN_URL'];

interface KataSession {
  files: { write(path: string, content: string | Buffer): Promise<void> };
  commands: { run(cmd: string, timeoutMs?: number): Promise<{ exitCode: number; stderr: string }>; runDetached(cmd: string): Promise<string> };
  destroy(): Promise<void>;
}
type KataSdk = {
  KataClient: new (o: { routerUrl: string; namespace?: string; template?: string }) => { createSession(o: { timeoutMs: number }): Promise<KataSession> };
};
const SANDBOX_LIFETIME_MS = 12 * 60 * 60 * 1000;   // kata-sdk's default is an hour, shorter than many calls

/**
 * callId -> the Ming in it, in this backend process. Each Ming has its own identity, so a webhook
 * about one that left (a room deleted and recreated on rejoin) never removes its replacement.
 */
interface Ming { identity: string; sandbox?: KataSession }
const running = new Map<string, Ming>();

async function stop(callId: string, ming: Ming): Promise<void> {
  if (ming.sandbox) await ming.sandbox.destroy().catch((error) => logger.warn(`[VoiceAgent] destroy failed | callId=${forLog(callId)}, error=${forLog(error)}`));
  else if (localUrl() && (await local('/status').catch(() => ({ room: null }))).room === callId) await local('/leave', {});
}

/** The transcript so far, from the transcription agent's live copy in Redis (python-agent/history/redis_store.py). */
async function transcriptSoFar(callId: string): Promise<{ speaker: string; text: string }[]> {
  // Best effort and quick: Ming joins without the backlog rather than late or not at all.
  const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timed out')), 2000));
  const raw = await Promise.resolve()
    .then(() => Promise.race([redisService.getClient().zrange(`call:${callId}:conversation`, 0, -1), timeout]))
    .catch(() => [] as string[]);
  return raw.flatMap((line) => {
    try {
      const entry = JSON.parse(line) as { user?: string; text?: string };
      return entry.text?.trim() ? [{ speaker: entry.user || 'Someone', text: entry.text.trim() }] : [];
    } catch {
      return [];
    }
  });
}

async function local(path: string, body?: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(`${localUrl()}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const result = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) throw new Error(String(result.error ?? `voice agent answered ${response.status}`));
  return result;
}

async function startInKata(entry: Ming, joinInfo: unknown): Promise<void> {
  const { KataClient } = (await import(String('@xyne/kata-sdk'))) as KataSdk;
  const client = new KataClient({ routerUrl: kataRouter()!, namespace: process.env.KATA_NAMESPACE, template: process.env.VOICE_AGENT_KATA_TEMPLATE });
  const sandbox = (entry.sandbox = await client.createSession({ timeoutMs: SANDBOX_LIFETIME_MS }));
  const source = process.env.VOICE_AGENT_DIR || resolve(process.cwd(), '../../tools/ming-call-sandbox/agent');
  const dir = '/tmp/ming';
  for (const file of ['package.json', ...(await readdir(join(source, 'src'))).map((f) => `src/${f}`)]) {
    await sandbox.files.write(`${dir}/${file}`, await readFile(join(source, file)));
  }
  await sandbox.files.write(`${dir}/join.json`, JSON.stringify(joinInfo));
  const env = AGENT_ENV.filter((k) => process.env[k]).map((k) => `${k}=${process.env[k]}`);
  await sandbox.files.write(`${dir}/.env`, [...env, `JOIN_FILE=${dir}/join.json`].join('\n'));
  const install = await sandbox.commands.run(`cd ${dir} && npm install --omit=dev --no-audit --no-fund`, 240_000);
  if (install.exitCode !== 0) throw new Error(`npm install failed: ${install.stderr.slice(-300)}`);
  await sandbox.commands.runDetached(`cd ${dir} && node --env-file=.env src/main.ts > ming.log 2>&1`);
}

export const voiceAgentSandbox = {
  /**
   * Sends Ming into the call without holding up whoever started it. `replace`: the room was just
   * recreated, so a Ming from before goes first.
   */
  joinInBackground(callId: string, { replace = false } = {}): void {
    if (!kataRouter() && !localUrl()) return;
    void (async () => {
      if (replace) await this.remove(callId);
      await this.add(callId);
    })().catch((error) => logger.warn(`[VoiceAgent] join failed | callId=${forLog(callId)}, error=${forLog(error)}`));
  },

  async add(callId: string): Promise<void> {
    if (running.has(callId)) return;
    const entry: Ming = { identity: `agent-voice-ming-${randomBytes(3).toString('hex')}` };
    running.set(callId, entry);
    try {
      const token = await livekitService.generateAccessToken({ userIdentity: entry.identity, userName: 'Ming', roomName: callId, ttl: '6h' });
      // The URL calls join with, unless the sandbox reaches LiveKit differently (a local Kata VM: kata/README.md).
      const url = process.env.VOICE_AGENT_LIVEKIT_URL || livekitService.getServerUrl();
      const joinInfo = { url, token, context: await transcriptSoFar(callId) };
      if (kataRouter()) await startInKata(entry, joinInfo);
      else if (!(await local('/join', joinInfo)).joined) throw new Error('the local agent is in another call');
      // Removed (or replaced) while it was starting: undo, so no Ming is left behind untracked.
      if (running.get(callId) !== entry) return await stop(callId, entry);
      // In Kata the agent joins by itself once started; its log is /tmp/ming/ming.log in the sandbox.
      logger.info(`[VoiceAgent] ${kataRouter() ? 'started' : 'joined'} | callId=${forLog(callId)}, identity=${entry.identity}`);
    } catch (error) {
      await this.remove(callId, entry.identity);
      throw error;
    }
  },

  /** Ming leaves (`identity`: only that Ming); in Kata its sandbox goes. Called from the LiveKit webhook. */
  async remove(callId: string, identity?: string): Promise<void> {
    const entry = running.get(callId);
    if (!entry || (identity && identity !== entry.identity)) return;
    running.delete(callId);
    await stop(callId, entry);
  },
};
