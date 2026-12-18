import { WebSocketServer } from 'ws';
import type { Server as HttpServer, IncomingMessage } from 'http';
import type { Socket } from 'net';
import { authMiddleware } from '@/middleware/auth';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { bridgeToElevenLabs } from '@/services/voiceInputElevenLabsStream';
import { bridgeToGoogle } from '@/services/voiceInputGoogleStream';
import { sttGatewayConfigured } from '@/services/sttTicketService';
import type { VoiceInputUser } from '@/services/voiceInputKeyterms';

const VOICE_STREAM_PATH = '/api/voice-input/stream';
const MAX_SESSIONS_PER_USER = 2;
const MAX_FRAME_BYTES = 1024 * 1024;

const openSessions = new Map<string, number>();

// Cookie auth alone lets any site open this endpoint with the victim's browser
// (cookies ride along on the WS handshake) and stream audio/results under their
// identity. Require the handshake's Origin to be one of our own allowed origins,
// same allowlist the HTTP CORS middleware uses.
function isAllowedOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  return !!origin && config.cors.origin.includes(origin);
}

async function authenticateUpgrade(req: IncomingMessage): Promise<VoiceInputUser | null> {
  const cookies: Record<string, string> = {};
  const cookieHeader = req.headers.cookie;
  if (cookieHeader) {
    cookieHeader.split(';').forEach(part => {
      const eqIdx = part.indexOf('=');
      if (eqIdx > 0) {
        const name = part.slice(0, eqIdx).trim();
        const value = part.slice(eqIdx + 1).trim();
        try {
          cookies[name] = decodeURIComponent(value);
        } catch {
          cookies[name] = value;
        }
      }
    });
  }

  const fakeReq = {
    headers: req.headers,
    cookies,
    ip: (req.socket as Socket & { remoteAddress?: string })?.remoteAddress ?? 'unknown',
    hostname: (req.headers.host ?? 'unknown').split(':')[0],
    get: (h: string) => (req.headers as Record<string, string | undefined>)[h.toLowerCase()],
    method: 'GET',
    path: VOICE_STREAM_PATH,
    body: {},
  } as any;

  return new Promise((resolve) => {
    const fakeRes = {
      status: (_code: number) => ({ json: () => resolve(null) }),
      cookie: () => {},
      setHeader: () => {},
    } as any;

    void authMiddleware.authenticate(fakeReq, fakeRes, (err?: unknown) => {
      resolve(
        !err && fakeReq.user
          ? { userId: fakeReq.user.id, workspaceId: fakeReq.user.workspaceId }
          : null
      );
    });
  });
}

export function attachVoiceInputStreamHandler(httpServer: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });

  httpServer.on('upgrade', (req: IncomingMessage, socket: Socket, head: Buffer) => {
    if (!(req.url ?? '').startsWith(VOICE_STREAM_PATH)) return;

    if (!isAllowedOrigin(req)) {
      logger.warn(
        `[VoiceInputStream] Rejected upgrade from disallowed origin: ${req.headers.origin ?? '(none)'}`
      );
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    void (async () => {
      try {
        const authed = await authenticateUpgrade(req);
        if (!authed) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        if ((openSessions.get(authed.userId) ?? 0) >= MAX_SESSIONS_PER_USER) {
          logger.warn('[VoiceInputStream] Rejected upgrade: too many open sessions for user');
          socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n');
          socket.destroy();
          return;
        }
        // Speech-to-text goes through the STT gateway with a ticket: no STT key here.
        if (!sttGatewayConfigured()) {
          logger.warn('[VoiceInputStream] Rejected upgrade: STT_GATEWAY_URL is not configured');
          socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
          socket.destroy();
          return;
        }
        // ElevenLabs only accepts raw PCM; older WebM/Opus clients stay on Google.
        const params = new URL(req.url ?? '/', 'http://localhost').searchParams;
        const useElevenLabs =
          params.get('format') === 'pcm16' && config.voiceInputStream.provider === 'elevenlabs';
        wss.handleUpgrade(req, socket, head, ws => {
          openSessions.set(authed.userId, (openSessions.get(authed.userId) ?? 0) + 1);
          ws.once('close', () => {
            const remaining = (openSessions.get(authed.userId) ?? 1) - 1;
            if (remaining > 0) openSessions.set(authed.userId, remaining);
            else openSessions.delete(authed.userId);
          });
          if (useElevenLabs) {
            bridgeToElevenLabs(
              ws,
              params.get('language') ?? '',
              params.get('commit') === 'manual' ? 'manual' : 'vad',
              authed
            );
          } else {
            bridgeToGoogle(ws, params.get('language') ?? '', params.get('format') ?? '', authed);
          }
        });
      } catch (err) {
        logger.error('[VoiceInputStream] Upgrade error:', err);
        socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n');
        socket.destroy();
      }
    })();
  });

  logger.info(`[VoiceInputStream] WS upgrade handler registered at ${VOICE_STREAM_PATH}`);
}
