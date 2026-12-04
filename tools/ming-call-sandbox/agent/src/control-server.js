// HTTP control API on localhost:CONTROL_PORT, for autojoin.sh, debugging and manual control.
//
//   GET  /status                   where both browsers are, whether the voice bridge runs
//   GET  /screenshot[?of=work]     PNG of the call window (or the work window)
//   GET  /route?text=…             dry run: which tool calls these words would trigger
//   POST /join?url=<call link>     join a call (no-op if already in one)
//   POST /start-call?channel=…     start a call in a channel (dashboard URL or /<workspace>/chat/dir/<channel>)
//   POST /leave
//   POST /tool?name=…&args={json}  run any tool directly, e.g. name=draw_diagram
//   POST /open?url=…               open a page in the work window
//   POST /share?on=true|false      screen share on/off
//   POST /mic?on=true|false
//   POST /say?text=…               make Ming say something
import http from 'node:http';
import { CFG } from './config.js';
import { callPage, openWork, workPage } from './browsers.js';
import { bridge } from './ming/bridge.js';
import { parseToolArgs } from './ming/client.js';
import { COMMAND_WORDS, route } from './ming/router.js';
import { runTool } from './tools/index.js';
import { log } from './util.js';
import { joinCall, leaveCall, setMic, shareScreen, startCall } from './xyne/call.js';

const GET = {
  '/status': async () => ({ callUrl: callPage?.url(), workUrl: workPage?.url(), bridge: bridge.running }),
  '/route': async (q) => {
    const text = q.text || '', passes = COMMAND_WORDS.test(text);
    const calls = passes ? await route(text) : [];
    return { passesFilter: passes, calls: calls.map((c) => ({ name: c.function.name, args: parseToolArgs(c.function.arguments) })) };
  },
};

const POST = {
  '/join': async (q) => { await joinCall(q.url); bridge.start(); return { ok: true }; },
  '/start-call': async (q) => { await startCall(q.channel); bridge.start(); return { ok: true }; },
  '/leave': async () => { bridge.stop(); await leaveCall(); return { ok: true }; },
  '/tool': async (q) => ({ result: await runTool(q.name, JSON.parse(q.args || '{}'), q.text || '') }),
  '/open': async (q) => ({ url: await openWork(q.url) }),
  '/share': async (q) => ({ ok: await shareScreen(q.on !== 'false') }),
  '/mic': async (q) => ({ ok: await setMic(q.on !== 'false') }),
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
        return send(200, await (query.of === 'work' ? workPage : callPage).screenshot(), 'image/png');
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
