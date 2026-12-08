import { randomBytes } from 'node:crypto';
import { pinCallEncryptionKeyVersion } from '@/bypassAcl/callServices';
import { serviceAuthHeaders } from '@/claw/serviceAuth';
import { config } from '@/config/env';
import { repositories } from '@/database/repositories';
import { callEncryptionService } from '@/services/callEncryptionService';
import { livekitService } from '@/services/liveKitService';
import { logger } from '@/utils/logger';

// Newlines removed, so outside text (call ids, errors) can't forge log lines.
const forLog = (value: unknown): string => String(value).replace(/[\r\n]/g, '');

// Xyne Colleague, the voice agent (apps/xyne-colleague), joins every call in the background as it
// starts (callController). The backend reads its keys (GET /status), then sends POST /join with its
// LiveKit token and the call's E2EE key the way the transcription agent gets one: re-encrypted by
// the encryption service to the colleague's own pinned key (role `voice-agent`), or a derived key
// sealed to its one-time X25519 key. Never in clear. Every request carries Spaces' service
// assertion (claw/serviceAuth.ts). Off when XYNE_COLLEAGUE_URL is unset.

const baseUrl = (): string | null => config.xyneColleague.url.replace(/\/$/, '') || null;

/**
 * callId -> the colleague in it, in this backend process. Each join gets its own identity, so a
 * webhook about one that left (a room deleted and recreated on rejoin) never removes its replacement.
 */
interface Colleague { identity: string }
const running = new Map<string, Colleague>();

/** The colleague's control API. */
async function api(path: string, body?: unknown): Promise<Record<string, unknown>> {
  const url = `${baseUrl()}${path}`;
  const method = body === undefined ? 'GET' : 'POST';
  const response = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json', ...serviceAuthHeaders('xyne-colleague', method, url) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  const result = (() => { try { return JSON.parse(text) as Record<string, unknown>; } catch { return {}; } })();
  if (!response.ok) throw new Error(String(result.error ?? `colleague answered ${response.status}`));
  return result;
}

/** The call's key for the colleague, never in clear: `encryptedKey` (to its pinned key) or `sealedKey` (to its one-time key). */
async function keyFor(callId: string, status: Record<string, unknown>): Promise<Record<string, unknown>> {
  const call = await repositories.calls.findByExternalId(callId);
  if (!call) throw new Error('call not found');
  const transitKeyVersion = typeof status.transitKeyVersion === 'number' ? status.transitKeyVersion : undefined;
  const encryption = await callEncryptionService.credentialsForVoiceAgent(call, pinCallEncryptionKeyVersion, transitKeyVersion);
  if (!encryption) return { encrypted: false };
  if (encryption.encryptedKey) return { encrypted: true, encryptedKey: encryption.encryptedKey };
  return { encrypted: true, sealedKey: callEncryptionService.sealKeyForAgent(callId, encryption.key, String(status.publicKey)) };
}

export const xyneColleague = {
  /**
   * Sends the colleague into the call without holding up whoever started it. `replace`: the room
   * was just recreated, so a colleague from before goes first.
   */
  joinInBackground(callId: string, { replace = false } = {}): void {
    if (!baseUrl()) return;
    void (async () => {
      if (replace) await this.remove(callId);
      await this.add(callId);
    })().catch((error) => logger.warn(`[XyneColleague] join failed | callId=${forLog(callId)}, error=${forLog(error)}`));
  },

  async add(callId: string): Promise<void> {
    if (running.has(callId)) return;
    const entry: Colleague = { identity: `agent-voice-colleague-${randomBytes(3).toString('hex')}` };
    running.set(callId, entry);
    try {
      const token = await livekitService.generateAccessToken({ userIdentity: entry.identity, userName: 'Xyne Colleague', roomName: callId, ttl: '6h' });
      const key = await keyFor(callId, await api('/status'));
      const joined = await api('/join', { url: livekitService.getServerUrl(), token, ...key });
      if (!joined.joined) throw new Error('the colleague is already in this call');
      // Removed (or replaced) while it was joining: undo, so no colleague is left behind untracked.
      if (running.get(callId) !== entry) {
        await api('/leave', { room: callId, identity: entry.identity });
        return;
      }
      logger.info(`[XyneColleague] joined | callId=${forLog(callId)}, identity=${entry.identity}, encrypted=${key.encrypted}`);
    } catch (error) {
      if (running.get(callId) === entry) running.delete(callId);
      throw error;
    }
  },

  /** The colleague leaves (`identity`: only that one). Called from the LiveKit webhook. */
  async remove(callId: string, identity?: string): Promise<void> {
    const entry = running.get(callId);
    if (!entry || (identity && identity !== entry.identity)) return;
    running.delete(callId);
    await api('/leave', { room: callId, identity: entry.identity })
      .catch((error) => logger.warn(`[XyneColleague] leave failed | callId=${forLog(callId)}, error=${forLog(error)}`));
  },
};
