import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { config } from '@/config/env';
import { livekitService } from '@/services/liveKitService';
import { redisService } from '@/services/redisService';
import { logger } from '@/utils/logger';

// Ming, the voice agent (tools/ming-call-sandbox), in a call. Adding it mints its LiveKit token and
// hands it the call's transcript so far ({ url, token, context }). Where it runs:
//   - KATA_ROUTER_URL set: a fresh sandbox per call from Claw's Kata template (@xyne/kata-sdk, with
//     Claw's router, namespace and template), the agent's files copied in and started there;
//   - VOICE_AGENT_SANDBOX_URL set (local development): one agent already running, via its control API.
// Off when neither is set.

const IDENTITY = 'agent-voice-ming';
const kataRouter = () => process.env.KATA_ROUTER_URL || null;
const localUrl = () => (config.env === 'production' ? null : process.env.VOICE_AGENT_SANDBOX_URL?.replace(/\/$/, '') || null);
// Forwarded into a Kata sandbox's environment.
const AGENT_ENV = ['MING_HOST', 'MING_MODEL', 'MING_VOICE', 'OPEN_URL'];

interface KataSession {
  files: { write(path: string, content: string | Buffer): Promise<void> };
  commands: { run(cmd: string, timeoutMs?: number): Promise<{ exitCode: number; stderr: string }>; runDetached(cmd: string): Promise<string> };
  destroy(): Promise<void>;
}
type KataSdk = { KataClient: new (o: { routerUrl: string; namespace?: string; template?: string }) => { createSession(): Promise<KataSession> } };
const sandboxes = new Map<string, KataSession>();   // callId -> sandbox, in this backend process

/** The transcript so far, from the transcription agent's live copy in Redis (python-agent/history/redis_store.py). */
async function transcriptSoFar(callId: string): Promise<{ speaker: string; text: string }[]> {
  const raw = await redisService.getClient().zrange(`call:${callId}:conversation`, 0, -1).catch(() => [] as string[]);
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

async function startInKata(callId: string, joinInfo: unknown): Promise<void> {
  const { KataClient } = (await import(String('@xyne/kata-sdk'))) as KataSdk;
  const client = new KataClient({ routerUrl: kataRouter()!, namespace: process.env.KATA_NAMESPACE, template: process.env.VOICE_AGENT_KATA_TEMPLATE });
  const sandbox = await client.createSession();
  sandboxes.set(callId, sandbox);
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
  isConfigured: (): boolean => !!(kataRouter() || localUrl()),

  /** Locally there is one agent, so it can be busy in another call; Kata starts one per call. */
  async busyElsewhere(callId: string): Promise<boolean> {
    if (kataRouter() || !localUrl()) return false;
    const room = (await local('/status').catch(() => ({ room: null }))).room;
    return !!room && room !== callId;
  },

  async add(callId: string): Promise<void> {
    if (sandboxes.has(callId)) return;
    const token = await livekitService.generateAccessToken({ userIdentity: IDENTITY, userName: 'Ming', roomName: callId, ttl: '6h' });
    const joinInfo = { url: livekitService.getServerUrl(), token, context: await transcriptSoFar(callId) };   // the URL calls join with
    if (kataRouter()) {
      await startInKata(callId, joinInfo).catch(async (error) => {
        await this.remove(callId);
        throw error;
      });
    } else {
      await local('/join', joinInfo);
    }
    logger.info(`[VoiceAgent] added | callId=${callId}, where=${kataRouter() ? 'kata' : 'local'}`);
  },

  /** Ming leaves; in Kata its sandbox goes. Also called when Ming or the call is gone (webhook). */
  async remove(callId: string): Promise<void> {
    const sandbox = sandboxes.get(callId);
    sandboxes.delete(callId);
    if (sandbox) await sandbox.destroy().catch((error) => logger.warn(`[VoiceAgent] destroy failed | callId=${callId}, error=${error}`));
    else if (localUrl() && (await local('/status').catch(() => ({ room: null }))).room === callId) await local('/leave', {});
  },
};
