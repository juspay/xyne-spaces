// Xyne Colleague, the voice agent in Xyne calls. One process serves every call. The backend sends
// it into each call as it starts (apps/backend/src/services/xyneColleague.ts) through this control
// API, every request signed with Spaces' service assertion (./auth.ts):
//   GET  /status  its keys for the call key (./keys.ts) and the calls it is in
//   POST /join    { url, token } plus the call key, sealed or encrypted to the colleague
//   POST /leave   { room, identity? }
import http from 'node:http';
import { authConfigured, refuse } from './auth.ts';
import { CFG, log } from './config.ts';
import { keyInfo, openCallKey, roomOf, type CallKeys } from './keys.ts';
import { CallSession } from './session.ts';

if (!CFG.mingHost) log('[config] MING_HOST is not set: the colleague can join calls but cannot hear or speak');
if (!authConfigured) log('[config] SPACES_PUBLIC_KEYS is not set: every control request will be refused');

const sessions = new Map<string, CallSession>();   // room name -> the colleague in that call

interface JoinBody extends CallKeys { url?: string; token?: string }

/** The participant identity a LiveKit token is for (LiveKit itself checks the token). */
function identityOf(token: string): string {
  const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { sub?: string };
  if (!payload.sub) throw new Error('the token names no identity');
  return payload.sub;
}

async function join({ url, token, ...keys }: JoinBody): Promise<{ joined: boolean }> {
  if (!url || !token) throw new Error('url and token are required');
  const room = roomOf(token);
  if (sessions.has(room)) return { joined: false };
  const key = openCallKey(room, keys);
  const session = new CallSession(room, identityOf(token), () => { if (sessions.get(room) === session) sessions.delete(room); });
  sessions.set(room, session);
  try {
    await session.join(url, token, key);
  } catch (e) {
    await session.leave();
    throw e;
  }
  return { joined: true };
}

async function leave({ room, identity }: { room?: string; identity?: string }): Promise<{ ok: true }> {
  const session = room ? sessions.get(room) : undefined;
  if (session && (!identity || identity === session.identity)) await session.leave();
  return { ok: true };
}

const routes: Partial<Record<string, (body: Record<string, unknown>) => Promise<unknown>>> = {
  'GET /status': async () => ({ rooms: [...sessions.keys()], ...keyInfo() }),
  'POST /join': (body) => join(body as JoinBody),
  'POST /leave': (body) => leave(body as { room?: string; identity?: string }),
};

http.createServer(async (req, res) => {
  const reply = (status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  };
  const method = req.method ?? 'GET';
  const path = new URL(req.url ?? '/', 'http://x').pathname;
  if (method === 'GET' && path === '/healthz') return reply(200, { ok: true });
  const handler = routes[`${method} ${path}`];
  if (!handler) return reply(404, { error: 'not found' });
  const refused = refuse(req.headers['x-service-assertion'] as string | undefined, method, path);
  if (refused) {
    log('[control] refused:', refused);
    return reply(401, { error: 'unauthorized' });
  }
  let body = '';
  for await (const chunk of req) body += chunk;
  try {
    reply(200, await handler(body ? (JSON.parse(body) as Record<string, unknown>) : {}));
  } catch (e) {
    log('[control]', (e as Error).message);
    reply(500, { error: (e as Error).message });
  }
}).listen(CFG.port, CFG.host, () => log(`[control] http://${CFG.host}:${CFG.port}`));
