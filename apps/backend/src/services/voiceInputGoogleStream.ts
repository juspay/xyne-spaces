import WebSocket from 'ws';
import type { RawData } from 'ws';
import { v2 } from '@google-cloud/speech';
import { grpc } from 'google-gax';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { buildKeyterms, type VoiceInputUser } from '@/services/voiceInputKeyterms';
import { issueSttTicket, sttScopeId } from '@/services/sttTicketService';

const TAG = '[VoiceInputStream]';
const MAX_PENDING_FRAMES = 100;
const CONNECT_TIMEOUT_MS = 10_000;
// After eos, how long Google gets to send what it still owes before the socket closes.
const EOS_TIMEOUT_MS = 10_000;

type StreamingResponse = {
  results?: Array<{ alternatives?: Array<{ transcript?: string | null }> | null; isFinal?: boolean | null }> | null;
};

function googleHost(location: string): string {
  return location && location !== 'global' ? `${location}-speech.googleapis.com` : 'speech.googleapis.com';
}

/**
 * A Speech v2 client whose every call goes to the STT gateway: plaintext gRPC (the mesh's mTLS
 * carries it in the cluster) and no Google credentials at all. `sslCreds` makes google-gax skip
 * auth entirely; the gateway signs in to Google as its own Workload Identity.
 */
function gatewaySpeechClient(): v2.SpeechClient {
  const gateway = new URL(config.sttGateway.url);
  return new v2.SpeechClient({
    apiEndpoint: gateway.hostname,
    port: Number(gateway.port) || 80,
    sslCreds: grpc.credentials.createInsecure(),
  });
}

/**
 * Bridges a client socket to Google streaming STT through the STT gateway, with a ticket for the
 * user (the backend has no Google credentials for Speech). Same protocol to the browser as before
 * (the transcription agent's former /transcribe-stream): binary audio frames in, then
 * `{ "type": "eos" }`; `{ type: "partial" | "final", text }` and `{ type: "error", message }` out.
 * Transcript text is never logged.
 */
export function bridgeToGoogle(
  clientWs: WebSocket,
  language: string,
  audioFormat: string,
  user: VoiceInputUser
): void {
  const { googleProjectId, googleStreamModel, googleStreamLocation, googleLanguages } = config.voiceInputStream;
  const startedAt = Date.now();
  let client: v2.SpeechClient | null = null;
  let upstream: ReturnType<v2.SpeechClient['_streamingRecognize']> | null = null;
  let closed = false;
  let eosRequested = false;
  let finals = 0;
  const pending: Buffer[] = [];
  let eosTimer: NodeJS.Timeout | undefined;

  const connectTimer = setTimeout(() => finish('connect_timeout', 'Upstream connection timed out'), CONNECT_TIMEOUT_MS);

  function finish(outcome: string, clientError?: string): void {
    if (closed) return;
    closed = true;
    clearTimeout(connectTimer);
    clearTimeout(eosTimer);
    pending.length = 0;
    if (clientError && clientWs.readyState === WebSocket.OPEN) {
      try {
        clientWs.send(JSON.stringify({ type: 'error', message: clientError }));
      } catch {
        // socket may already be closing
      }
    }
    if (clientWs.readyState === WebSocket.OPEN || clientWs.readyState === WebSocket.CONNECTING) clientWs.close();
    try {
      upstream?.destroy();
    } catch {
      // already ended
    }
    void client?.close().catch(() => undefined);
    logger.info(`${TAG} provider=google durationMs=${Date.now() - startedAt} finals=${finals} outcome=${outcome}`);
  }

  const sendToClient = (payload: { type: 'partial' | 'final'; text: string }): void => {
    if (clientWs.readyState === WebSocket.OPEN) clientWs.send(JSON.stringify(payload));
  };

  const endUpstream = (): void => {
    upstream?.end();
    eosTimer = setTimeout(() => finish('eos_timeout'), EOS_TIMEOUT_MS);
  };

  clientWs.on('message', (data: RawData, isBinary: boolean) => {
    if (closed || eosRequested) return;
    if (isBinary) {
      const audio = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      if (upstream) {
        upstream.write({ audio });
      } else if (pending.length >= MAX_PENDING_FRAMES) {
        logger.warn(`${TAG} Pending frame buffer full while Google connecting, closing`);
        finish('buffer_full', 'Server buffer full');
      } else {
        pending.push(audio);
      }
      return;
    }
    try {
      if (JSON.parse(data.toString()).type !== 'eos') return;
    } catch {
      return;
    }
    eosRequested = true;
    if (upstream) endUpstream();
  });

  clientWs.on('close', () => finish('client_closed'));
  clientWs.on('error', () => finish('client_error'));

  (async () => {
    if (!googleProjectId) throw new Error('GOOGLE_STT_PROJECT_ID is not configured');
    const host = googleHost(googleStreamLocation);
    const [ticket, keyterms] = await Promise.all([
      issueSttTicket('google', { type: 'user', id: sttScopeId(user.userId) }),
      buildKeyterms(user),
    ]);
    if (closed) return;

    // One language: multi-language recognition exists only in the eu/global/us locations, and
    // the streaming model (chirp_2) is regional.
    const languageCode = language.split(',')[0]?.trim() || googleLanguages[0] || 'en-US';
    const decoding =
      audioFormat === 'pcm16'
        ? { explicitDecodingConfig: { encoding: 'LINEAR16' as const, sampleRateHertz: 16_000, audioChannelCount: 1 } }
        : { autoDecodingConfig: {} };
    const adaptation = keyterms.length
      ? { phraseSets: [{ inlinePhraseSet: { phrases: keyterms.map(value => ({ value, boost: 10 })) } }] }
      : undefined;

    client = gatewaySpeechClient();
    upstream = client._streamingRecognize({
      otherArgs: { headers: { 'x-xyne-stt-ticket': ticket, 'x-xyne-stt-host': host } },
    });
    clearTimeout(connectTimer);

    upstream.on('data', (response: StreamingResponse) => {
      for (const result of response.results ?? []) {
        const text = result.alternatives?.[0]?.transcript ?? '';
        if (!text) continue;
        if (result.isFinal) finals++;
        sendToClient({ type: result.isFinal ? 'final' : 'partial', text });
      }
    });
    upstream.on('error', (err: Error & { code?: number }) => {
      logger.error(`${TAG} Google stream error: code=${err.code ?? '-'} ${err.message}`);
      finish('upstream_error', 'Transcription unavailable');
    });
    upstream.on('end', () => finish('ok'));

    upstream.write({
      recognizer: `projects/${googleProjectId}/locations/${googleStreamLocation}/recognizers/_`,
      streamingConfig: {
        config: { ...decoding, languageCodes: [languageCode], model: googleStreamModel, ...(adaptation && { adaptation }) },
        streamingFeatures: { interimResults: true },
      },
    });
    for (const audio of pending) upstream.write({ audio });
    pending.length = 0;
    if (eosRequested) endUpstream();
  })().catch((err: unknown) => {
    logger.error(`${TAG} could not start the Google session:`, err instanceof Error ? err.message : String(err));
    finish('connect_failed', 'Transcription unavailable');
  });
}
