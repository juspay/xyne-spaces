// HTTP control API on localhost:CONTROL_PORT, for autojoin.sh, debugging and manual control.
//
//   GET  /status                   whether Ming is in a call, sharing, and where the work window is
//   GET  /screenshot               PNG of the work window (what the screen share shows)
//   GET  /route?text=…             dry run: which tool calls these words would trigger
//   POST /join?url=<call link>     join a call as an agent (no-op if already in one)
//   POST /leave
//   POST /tool?name=…&args={json}  run any tool directly, e.g. name=draw_diagram
//   POST /open?url=…               open a page in the work window
//   POST /share?on=true|false      screen share on/off
//   POST /mic?on=true|false
//   POST /owner?identity=…         give Ming to this participant (empty: nobody), skipping the request flow
//   POST /say?text=…               make Ming say something
import http from 'node:http';
import { CFG } from './config.js';
import { openWork, workPage } from './browsers.js';
import { voice } from './livekit/audio.js';
import { inCall, joinCall, leaveCall, room } from './livekit/call.js';
import { control, setOwner } from './livekit/control.js';
import { isSharing, setScreenShare } from './livekit/screen.js';
import { bridge } from './ming/bridge.js';
import { parseToolArgs } from './ming/client.js';
import { COMMAND_WORDS, route } from './ming/router.js';
import { runTool } from './tools/index.js';
import { log } from './util.js';

const GET = {
  '/status': async () => ({
    inCall: inCall(), room: room?.name ?? null, identity: CFG.identity,
    sharing: isSharing(), micOn: !voice.muted, bridge: bridge.running, workUrl: workPage?.url() ?? null,
    owner: control.owner, pending: control.pending, turnsHeard: bridge.turnsHeard,
  }),
  '/route': async (q) => {
    const text = q.text || '', passes = COMMAND_WORDS.test(text);
    const calls = passes ? await route(text) : [];
    return { passesFilter: passes, calls: calls.map((c) => ({ name: c.function.name, args: parseToolArgs(c.function.arguments) })) };
  },
};

const POST = {
  '/join': async (q) => ({ ok: true, joined: await joinCall(q.url) }),   // main.js starts the voice bridge on join
  '/leave': async () => { await leaveCall(); return { ok: true }; },
  '/tool': async (q) => ({ result: await runTool(q.name, JSON.parse(q.args || '{}'), q.text || '') }),
  '/open': async (q) => ({ url: await openWork(q.url) }),
  '/share': async (q) => ({ ok: await setScreenShare(q.on !== 'false') }),
  '/mic': async (q) => ({ ok: await voice.setMuted(q.on === 'false') }),
  '/owner': async (q) => {
    if (!room) throw new Error('not in a call');
    const p = q.identity ? room.remoteParticipants.get(q.identity) : null;
    if (q.identity && !p) throw new Error(`nobody called ${q.identity} is in the call`);
    setOwner(p ? { id: p.identity, name: p.name || p.identity } : null);
    return { owner: control.owner };
  },
  '/say': async (q) => { bridge.appNote(`Say this out loud to the call now: ${q.text}`); bridge.respond(); return { ok: true }; },
};

export function startControlServer() {
  http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const query = Object.fromEntries(url.searchParams);
    const send = (code, body, type = 'application/json') => {
      res.writeHead(code, { 'content-type': type });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    };
    try {
      if (req.method === 'GET' && url.pathname === '/screenshot') {
        if (!workPage) return send(404, { error: 'nothing is open in the work window yet' });
        return send(200, await workPage.screenshot(), 'image/png');
      }
      const handler = (req.method === 'POST' ? POST : GET)[url.pathname];
      if (!handler) return send(404, { error: 'not found' });
      send(200, await handler(query));
    } catch (e) {
      log('[control]', e.message);
      send(500, { error: e.message });
    }
  }).listen(CFG.controlPort, CFG.controlHost, () => log(`[control] http://${CFG.controlHost}:${CFG.controlPort}`));
}
