// Ming, a voice agent in Xyne calls. The backend sends it into each call as it starts (apps/backend/
// src/services/voiceAgentSandbox.ts) with { url, token, context }: through this control API when it
// runs locally, or in a JOIN_FILE when it starts in a Kata sandbox. See ../../README.md.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { bridge, type ContextLine } from './bridge.ts';
import { joinCall, leaveCall, room } from './call.ts';
import { CFG, log } from './config.ts';
import { isSharing } from './screen.ts';
import { control } from './ownership.ts';
import { page } from './tools.ts';

if (!CFG.mingHost) log('[config] MING_HOST is not set: Ming can join calls but cannot hear or speak');

interface JoinInfo { url: string; token: string; context?: ContextLine[] }

async function join({ url, token, context = [] }: JoinInfo): Promise<{ ok: true; joined: boolean }> {
  const joined = await joinCall({ url, token });
  if (joined) bridge.addContext(context);
  return { ok: true, joined };
}

const routes: Partial<Record<string, (body: JoinInfo) => Promise<unknown>>> = {
  'GET /status': async () => ({ room: room?.name ?? null, controller: control.name, sharing: isSharing(), url: page?.url() ?? null }),
  'POST /join': join,
  'POST /leave': async () => { await leaveCall(); return { ok: true }; },
};

http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const handler = routes[`${req.method} ${new URL(req.url ?? '/', 'http://x').pathname}`];
  try {
    const result = handler ? await handler(body ? JSON.parse(body) : {}) : { error: 'not found' };
    res.writeHead(handler ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(result));
  } catch (e) {
    log('[control]', (e as Error).message);
    res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: (e as Error).message }));
  }
}).listen(CFG.port, CFG.host, () => log(`[control] http://${CFG.host}:${CFG.port}`));

if (CFG.joinFile) await join(JSON.parse(await readFile(CFG.joinFile, 'utf8')) as JoinInfo).catch((e: Error) => log('[call] join failed:', e.message));
