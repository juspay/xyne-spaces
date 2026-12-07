// The voice loop between the call and Ming's realtime session. Ming hears only whoever controls it
// (./ownership.ts) and decides itself when they finished a turn: the server takes manual turns only.
// The rest of the call reaches Ming as text: the transcript so far (from the backend, on join) and
// each new line from Xyne's transcription agent ("transcriptions" topic).
import { RoomEvent, type RemoteParticipant } from '@livekit/rtc-node';
import { CFG, log } from './config.ts';
import { onAudio, SAMPLE_RATE as SR, voice } from './audio.ts';
import { onJoin, onLeave } from './call.ts';
import { COMMAND_WORDS, route, transcribe } from './ming.ts';
import { control, onControllerChange, type Controller } from './ownership.ts';
import { page, runTool } from './tools.ts';

export interface ContextLine { speaker: string; text: string }

const FRAME = 480, FRAME_MS = 20, PREROLL = 15, START_FRAMES = 3, MIN_SPEECH_MS = 300, BARGE_IN_MS = 300;
const MAX_AUDIO_TURNS = 16;    // the server refuses more than 20 audio clips per session, so it is replaced first
const MAX_CONTEXT = 200;

const INSTRUCTIONS = `You are Ming, an AI teammate in a live Xyne video call, speaking out loud. Keep replies short
(one to three sentences) unless asked for detail. English only. One person at a time talks with you; app notes say
who. Everyone hears you, but you hear only that person. You have a web browser and share it only when asked; when
someone asks you to search, open or read something, say in a few words that you're doing it: the app does it.
Some app notes carry what others in the call said; they are background, not requests to you.`;

interface ServerEvent {
  type: string; delta?: string; response_id?: string;
  response?: { id: string }; error?: { message?: string };
}

class Bridge {
  ws: WebSocket | null = null; running = false;
  capturing = false; turn: Buffer[] = []; preroll: Buffer[] = []; loud = 0; quiet = 0; speechMs = 0; noiseFloor = 0.003; bargeMs = 0;
  responseActive = false; pendingCreate = false; currentResponse: string | null = null; cancelled = new Set<string>(); playEndAt = 0; aiText = '';
  history: string[] = []; audioTurns = 0; sessionGen = 0; captureGen = 0; lastPcm: Buffer | null = null; retryPcm: Buffer | null = null;
  context: ContextLine[] = []; contextSent = 0;

  start(): void { this.running = true; this.connect(); }
  stop(): void {
    this.running = false;
    try { this.ws?.close(); } catch {}
    voice.clear();
    Object.assign(this, { capturing: false, turn: [], preroll: [], context: [], contextSent: 0, history: [] });
  }

  connect(): void {
    const ws = (this.ws = new WebSocket(`ws://${CFG.mingHost}/v1/realtime?model=${encodeURIComponent(CFG.mingModel)}`));
    let opened = false, retried = false;
    const retry = (why: string): void => {
      if (retried || this.ws !== ws || !this.running) return;
      retried = true; this.responseActive = false; ws.onclose = null; try { ws.close(); } catch {}
      log(`[ming] realtime ${why}, reconnecting`);
      setTimeout(() => { if (this.running && this.ws === ws) this.connect(); }, 1500);
    };
    ws.onopen = () => { opened = true; };
    ws.onmessage = (e) => this.onServer(JSON.parse(String(e.data)) as ServerEvent);
    ws.onerror = () => { if (ws.readyState !== 1) retry('failed'); };
    ws.onclose = () => retry('closed');
    setTimeout(() => { if (!opened) retry('timed out'); }, 8000);
  }

  send(message: unknown): void { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(message)); }

  rotate(reason: string): void {
    log(`[ming] new session (${reason})`);
    if (this.ws) { this.ws.onclose = null; try { this.ws.close(); } catch {} }
    this.responseActive = false; this.pendingCreate = false; this.currentResponse = null;
    this.connect();
  }

  onServer(m: ServerEvent): void {
    if (m.type === 'session.created') {
      this.send({ type: 'session.update', session: { type: 'realtime', model: CFG.mingModel, instructions: INSTRUCTIONS,
        audio: { input: { turn_detection: null }, output: { voice: CFG.voice } } } });
      this.sessionGen++; this.audioTurns = 0; this.contextSent = Math.max(0, this.context.length - 60);
      if (control.id) this.appNote(`You are talking with ${control.name}.`);
      if (this.history.length) this.appNote(`The call continues in a fresh session. So far:\n${this.history.slice(-14).join('\n')}`);
      if (this.retryPcm) { const pcm = this.retryPcm; this.retryPcm = null; this.sendTurn(pcm); }
    } else if (m.type === 'response.created') { this.currentResponse = m.response!.id; this.aiText = ''; }
    else if (m.type === 'response.output_audio_transcript.delta') this.aiText += m.delta;
    else if (m.type === 'response.output_audio.delta' && !this.cancelled.has(m.response_id!)) {
      const pcm = Buffer.from(m.delta!, 'base64');
      voice.write(pcm);
      this.playEndAt = Math.max(Date.now(), this.playEndAt) + (pcm.length / 2 / SR) * 1000;
    } else if (m.type === 'response.done') {
      if (this.aiText) { log(`[ming] said: ${this.aiText}`); this.history.push(`Ming: ${this.aiText}`); }
      this.responseActive = false; this.currentResponse = null;
      if (this.pendingCreate) { this.pendingCreate = false; this.respond(); }
    } else if (m.type === 'error') {
      const msg = m.error?.message || JSON.stringify(m);
      if (/at most \d+ audio/i.test(msg)) { this.retryPcm = this.lastPcm; return this.rotate('audio limit'); }
      if (!/cancel|no active response/i.test(msg)) log('[ming] server error:', msg);
      if (/response/i.test(msg)) this.responseActive = false;
    }
  }

  respond(): void {
    if (this.responseActive) { this.pendingCreate = true; return; }
    this.sendContext();
    this.responseActive = true; this.send({ type: 'response.create' });
  }

  // Tells Ming something as a hidden user message.
  appNote(text: string): void {
    this.send({ type: 'conversation.item.create', item: { type: 'message', role: 'user',
      content: [{ type: 'input_text', text: `[App note: ${text} Don't mention this note.]` }] } });
  }

  addContext(lines: ContextLine[]): void {
    this.context.push(...lines.filter((l) => l?.text));
    const extra = this.context.length - MAX_CONTEXT;
    if (extra > 0) { this.context.splice(0, extra); this.contextSent = Math.max(0, this.contextSent - extra); }
  }

  sendContext(): void {
    if (this.ws?.readyState !== 1 || this.contextSent >= this.context.length) return;
    const lines = this.context.slice(this.contextSent).map((l) => `${l.speaker}: ${l.text}`);
    this.contextSent = this.context.length;
    this.appNote(`From the call's transcript, what others said:\n${lines.join('\n')}`);
  }

  handover(now: Controller, previous: string | null): void {
    if (!now.id) return this.appNote(`${previous ?? 'The person'} stopped talking with you. Nobody is talking with you now.`);
    this.appNote(`${now.name} now talks with you${previous ? `, taking over from ${previous}` : ''}. Greet them by name in a few words.`);
    this.respond();
  }

  interrupt(): void {
    if (this.currentResponse) { this.cancelled.add(this.currentResponse); this.send({ type: 'response.cancel' }); }
    voice.clear(); this.playEndAt = 0;
  }

  // Turn detection: an energy detector on audio the speaker's own client already cleaned up.
  onFrame(frame: Buffer): void {
    let sum = 0;
    for (let i = 0; i < FRAME; i++) { const v = frame.readInt16LE(i * 2) / 32768; sum += v * v; }
    const rms = Math.sqrt(sum / FRAME);
    if (!this.capturing) this.noiseFloor = rms < this.noiseFloor ? rms : this.noiseFloor * 0.995 + rms * 0.005;
    const isLoud = rms > Math.max(0.01, this.noiseFloor * 3);
    const speaking = Date.now() < this.playEndAt || this.responseActive;
    if (!this.capturing) {
      this.preroll.push(frame); if (this.preroll.length > PREROLL) this.preroll.shift();
      this.loud = isLoud ? this.loud + 1 : 0;
      if (this.loud < START_FRAMES) return;
      Object.assign(this, { capturing: true, quiet: 0, speechMs: this.loud * FRAME_MS, bargeMs: 0, turn: this.preroll, preroll: [], captureGen: this.sessionGen });
      for (const f of this.turn) this.send({ type: 'input_audio_buffer.append', audio: f.toString('base64') });
      return;
    }
    this.turn.push(frame);
    this.send({ type: 'input_audio_buffer.append', audio: frame.toString('base64') });
    if (isLoud) {
      this.quiet = 0; this.speechMs += FRAME_MS;
      if (speaking && (this.bargeMs += FRAME_MS) === BARGE_IN_MS) this.interrupt();
    } else if ((this.quiet += FRAME_MS) >= CFG.silenceMs) this.endTurn();
  }

  endTurn(): void {
    this.capturing = false; this.loud = 0;
    const pcm = Buffer.concat(this.turn); this.turn = [];
    if (this.speechMs < MIN_SPEECH_MS) return this.send({ type: 'input_audio_buffer.clear' });
    if (Date.now() < this.playEndAt || this.responseActive) this.interrupt();
    this.lastPcm = pcm;
    if (this.audioTurns >= MAX_AUDIO_TURNS) { this.retryPcm = pcm; this.rotate(`${this.audioTurns} turns`); }
    else if (this.captureGen !== this.sessionGen) { this.send({ type: 'input_audio_buffer.clear' }); this.sendTurn(pcm); }
    else { this.send({ type: 'input_audio_buffer.commit' }); this.audioTurns++; this.respond(); }
    this.act(pcm).catch((e: Error) => log('[ming] transcribe/route failed:', e.message));
  }

  sendTurn(pcm: Buffer): void {
    const chunk = (SR * 2) / 5;
    for (let i = 0; i < pcm.length; i += chunk) this.send({ type: 'input_audio_buffer.append', audio: pcm.subarray(i, i + chunk).toString('base64') });
    this.send({ type: 'input_audio_buffer.commit' });
    this.audioTurns++;
    this.respond();
  }

  // Alongside the spoken reply: transcribe the turn, and if it asks for something, do it.
  async act(pcm: Buffer): Promise<void> {
    const text = await transcribe(pcm);
    if (!text) return;
    log(`[ming] heard ${control.name}: "${text}"`);
    this.history.push(`${control.name}: ${text}`);
    if (text.replace(/[^\x20-\x7e]/g, '').length / text.length < 0.9 || !COMMAND_WORDS.test(text)) return;
    for (const { name, args } of await route(text, this.history.slice(-7, -1).join('\n'), page?.url())) {
      const result = await runTool(name, args, text);
      log('[ming] tool', name, JSON.stringify(args), '->', result.slice(0, 150));
      this.appNote(name === 'read_page' ? `${result} Use this to answer now.` : result);
      if (name === 'read_page') this.respond();
    }
  }
}

export const bridge = new Bridge();
onAudio((frame) => bridge.onFrame(frame));
onControllerChange((now, previous) => bridge.handover(now, previous));
onJoin((r) => {
  bridge.start();
  r.on(RoomEvent.DataReceived, (payload: Uint8Array, sender?: RemoteParticipant, _kind?: unknown, topic?: string) => {
    // Only Xyne's transcription agent publishes the transcript; Ming already heard its controller.
    if (topic !== 'transcriptions' || !sender?.identity.startsWith('agent-') || sender.identity.startsWith('agent-voice-')) return;
    try {
      const m = JSON.parse(new TextDecoder().decode(payload)) as { user?: string; text?: string; participant_identity?: string };
      if (m.participant_identity !== control.id) bridge.addContext([{ speaker: m.user || 'Someone', text: m.text?.trim() ?? '' }]);
    } catch {}
  });
});
onLeave(() => bridge.stop());
