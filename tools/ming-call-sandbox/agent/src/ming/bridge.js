// The voice loop between the call and Ming's realtime session.
//
//   call audio ─► PulseAudio call_out.monitor ─► parec ─► (turn detection) ─► Ming realtime
//   Ming audio ─► pacat ─► ming_out ─► ming_mic (Chromium's microphone) ─► call
//
// The speaker and the mic are separate PulseAudio devices, so Ming never hears itself.
// Ming's server takes manual turns only, so this file decides when a speaker has finished.
import { spawn } from 'node:child_process';
import { CFG } from '../config.js';
import { runTool } from '../tools/index.js';
import { log } from '../util.js';
import { parseToolArgs, SAMPLE_RATE, transcribe } from './client.js';
import { COMMAND_WORDS, route } from './router.js';

const SR = SAMPLE_RATE, FRAME = 480, FRAME_MS = 20;      // 20 ms frames of PCM16 mono
const PREROLL_FRAMES = 15;      // audio kept from just before speech starts
const START_FRAMES = 3;         // loud frames in a row that start a turn
const MIN_SPEECH_MS = 300;      // shorter blips are ignored
const BARGE_IN_MS = 300;        // talking this long over Ming stops its reply
// Ming's server refuses a prompt with more than 20 audio clips and every turn is one, so the
// session is replaced (carrying the conversation as text) before that.
const MAX_AUDIO_TURNS = 16;

const INSTRUCTIONS = `You are Ming, an AI teammate taking part in a live Xyne video call, speaking out loud.
Keep replies short and conversational (one to three sentences) unless asked for detail. English only.
You have a web browser and can share your screen, but you only share it when someone asks you to.
When someone asks you to open, show or look up something, say in a few words that you're doing it;
the app does it in your browser automatically. If they want to see it, they can ask you to share your screen.`;

class MingBridge {
  running = false; ws = null; recorder = null; player = null;
  // turn detection
  capturing = false; turn = []; preroll = []; loud = 0; quiet = 0; speechMs = 0; noiseFloor = 0.003; interruptMs = 0;
  // responses
  responseActive = false; pendingCreate = false; currentResponse = null; cancelled = new Set(); playEndAt = 0; aiText = '';
  // session rotation
  history = []; audioTurns = 0; sessionGen = 0; captureGen = 0; lastTurnPcm = null; retryPcm = null;

  start() {
    if (this.running) return;
    this.running = true;
    this.connect();
    this.recorder = spawn('parec', ['--device=call_out.monitor', '--format=s16le', `--rate=${SR}`, '--channels=1', '--latency-msec=20', '--raw']);
    let buf = Buffer.alloc(0);
    this.recorder.stdout.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= FRAME * 2) { this.onFrame(Buffer.from(buf.subarray(0, FRAME * 2))); buf = buf.subarray(FRAME * 2); }
    });
    this.recorder.on('exit', (code) => this.running && log('[ming] parec exited', code));
    this.newPlayer();
    log('[ming] bridge started');
  }

  stop() {
    this.running = false;
    try { this.ws?.close(); } catch {}
    this.recorder?.kill(); this.player?.kill();
  }

  // A fresh pacat each time playback is cut off, which drops whatever audio was still queued.
  newPlayer() {
    this.player?.kill();
    this.player = spawn('pacat', ['--playback', '--device=ming_out', '--format=s16le', `--rate=${SR}`, '--channels=1', '--latency-msec=40', '--raw']);
    this.player.stdin.on('error', () => {});
    this.playEndAt = 0;
  }

  get playing() { return Date.now() < this.playEndAt; }

  // ---- realtime session

  connect() {
    const ws = (this.ws = new WebSocket(`ws://${CFG.mingHost}/v1/realtime?model=${encodeURIComponent(CFG.mingModel)}`));
    let opened = false, retried = false;
    // A failed connect can report an error without ever firing close, so retry from every
    // failure path (error, close, or no open within 8 s), once per socket.
    const retry = (why) => {
      if (retried || this.ws !== ws || !this.running) return;
      retried = true; this.responseActive = false;
      ws.onclose = null; try { ws.close(); } catch {}
      log(`[ming] realtime ${why}, reconnecting`);
      setTimeout(() => this.running && this.ws === ws && this.connect(), 1500);
    };
    ws.onopen = () => { opened = true; log('[ming] realtime connected'); };
    ws.onmessage = (e) => this.onServer(JSON.parse(e.data));
    ws.onerror = (e) => { log('[ming] ws error', e.message || ''); if (ws.readyState !== 1) retry('failed'); };
    ws.onclose = () => retry('closed');
    setTimeout(() => { if (!opened) retry('connect timed out'); }, 8000);
  }

  send(message) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(message)); }

  // Replaces the session; session.created passes the conversation over as text and replays
  // `retryPcm` (a turn the old session couldn't take).
  rotate(reason) {
    log(`[ming] new session (${reason})`);
    const old = this.ws; old.onclose = null; try { old.close(); } catch {}
    this.responseActive = false; this.pendingCreate = false; this.currentResponse = null;
    this.connect();
  }

  onServer(m) {
    switch (m.type) {
      case 'session.created':
        this.send({ type: 'session.update', session: { type: 'realtime', model: CFG.mingModel, instructions: INSTRUCTIONS,
          audio: { input: { turn_detection: null }, output: { voice: CFG.voice } } } });
        this.sessionGen++; this.audioTurns = 0;
        if (this.history.length) {
          const lines = this.history.slice(-14).map((h) => `${h.role === 'user' ? 'User' : 'You'}: ${h.text}`).join('\n');
          this.appNote(`The call continues in a fresh session. The conversation so far, most recent last:\n${lines}\nCarry on naturally.`);
        }
        if (this.retryPcm) { const pcm = this.retryPcm; this.retryPcm = null; this.sendTurn(pcm); }
        log('[ming] session ready');
        break;
      case 'response.created': this.currentResponse = m.response.id; this.aiText = ''; break;
      case 'response.output_audio_transcript.delta': this.aiText += m.delta; break;
      case 'response.output_audio.delta': {
        if (this.cancelled.has(m.response_id)) break;
        const pcm = Buffer.from(m.delta, 'base64');
        this.player.stdin.write(pcm);
        this.playEndAt = Math.max(Date.now(), this.playEndAt) + (pcm.length / 2 / SR) * 1000;
        break;
      }
      case 'response.done': {
        const cut = m.response?.status === 'cancelled';
        if (this.aiText) { log(`[ming] said: ${this.aiText}${cut ? ' [cut off]' : ''}`); this.remember('assistant', this.aiText + (cut ? ' [interrupted]' : '')); }
        this.responseActive = false; this.currentResponse = null;
        if (this.pendingCreate) { this.pendingCreate = false; this.respond(); }
        break;
      }
      case 'error': {
        const msg = m.error?.message || JSON.stringify(m);
        if (!/cancel|no active response/i.test(msg)) log('[ming] server error:', msg);
        if (/at most \d+ audio/i.test(msg)) { this.retryPcm = this.lastTurnPcm; this.rotate('server audio limit'); break; }
        if (/response/i.test(msg)) this.responseActive = false;
        break;
      }
    }
  }

  respond() {
    if (this.responseActive) { this.pendingCreate = true; return; }
    this.responseActive = true; this.send({ type: 'response.create' });
  }

  // Tells Ming something the app did, as a hidden user message.
  appNote(text) {
    this.send({ type: 'conversation.item.create', item: { type: 'message', role: 'user',
      content: [{ type: 'input_text', text: `[App note: ${text} Don't mention this note.]` }] } });
  }

  remember(role, text) { this.history.push({ role, text }); if (this.history.length > 40) this.history.shift(); }

  interrupt() {
    if (this.currentResponse) { this.cancelled.add(this.currentResponse); this.send({ type: 'response.cancel' }); }
    this.newPlayer();
    log('[ming] interrupted');
  }

  // ---- turn detection: an energy detector on the call audio, which each speaker's own client
  // has already echo-cancelled and noise-suppressed.

  onFrame(frame) {
    let sum = 0;
    for (let i = 0; i < FRAME; i++) { const v = frame.readInt16LE(i * 2) / 32768; sum += v * v; }
    const rms = Math.sqrt(sum / FRAME);
    if (!this.capturing) this.noiseFloor = rms < this.noiseFloor ? rms : this.noiseFloor * 0.995 + rms * 0.005;
    const isLoud = rms > Math.max(0.01, this.noiseFloor * 3);

    if (!this.capturing) {
      this.preroll.push(frame); if (this.preroll.length > PREROLL_FRAMES) this.preroll.shift();
      this.loud = isLoud ? this.loud + 1 : 0;
      if (this.loud >= START_FRAMES) {
        this.capturing = true; this.quiet = 0; this.speechMs = this.loud * FRAME_MS; this.interruptMs = 0;
        this.turn = this.preroll; this.preroll = []; this.captureGen = this.sessionGen;
        for (const f of this.turn) this.send({ type: 'input_audio_buffer.append', audio: f.toString('base64') });
      }
      return;
    }
    this.turn.push(frame);
    this.send({ type: 'input_audio_buffer.append', audio: frame.toString('base64') });
    if (isLoud) {
      this.quiet = 0; this.speechMs += FRAME_MS;
      if (this.playing || this.responseActive) { this.interruptMs += FRAME_MS; if (this.interruptMs === BARGE_IN_MS) this.interrupt(); }
    } else this.quiet += FRAME_MS;
    if (this.quiet >= CFG.silenceMs) this.endTurn();
  }

  endTurn() {
    this.capturing = false; this.loud = 0;
    const pcm = Buffer.concat(this.turn); this.turn = [];
    if (this.speechMs < MIN_SPEECH_MS) { this.send({ type: 'input_audio_buffer.clear' }); return; }
    if (this.playing || this.responseActive) this.interrupt();
    this.lastTurnPcm = pcm;
    log(`[ming] heard ${(pcm.length / 2 / SR).toFixed(1)}s of speech, replying`);
    if (this.audioTurns >= MAX_AUDIO_TURNS) { this.retryPcm = pcm; this.rotate(`${this.audioTurns} turns`); }
    else if (this.captureGen !== this.sessionGen) { this.send({ type: 'input_audio_buffer.clear' }); this.sendTurn(pcm); }   // session changed mid-turn
    else { this.send({ type: 'input_audio_buffer.commit' }); this.audioTurns++; this.respond(); }
    this.handleWords(pcm).catch((e) => log('[ming] transcribe/route failed:', e.message));
  }

  sendTurn(pcm) {   // a whole turn at once: append in 0.2 s chunks, commit, reply
    const chunk = (SR * 2) / 5;
    for (let i = 0; i < pcm.length; i += chunk) this.send({ type: 'input_audio_buffer.append', audio: pcm.subarray(i, i + chunk).toString('base64') });
    this.send({ type: 'input_audio_buffer.commit' });
    this.audioTurns++;
    this.respond();
  }

  // Runs alongside the spoken reply: transcribe the turn, and if it asks for something, do it.
  async handleWords(pcm) {
    const text = await transcribe(pcm);
    if (!text) return;
    log(`[ming] heard: "${text}"`);
    this.remember('user', text);
    // Background audio (music, other voices) gets transcribed too, so only clear English
    // requests are allowed to drive the browser.
    const ascii = text.replace(/[^\x20-\x7e]/g, '').length / text.length;
    if (ascii < 0.9 || !COMMAND_WORDS.test(text)) return;
    const recent = this.history.slice(-7, -1).map((h) => `${h.role === 'user' ? 'User' : 'Ming'}: ${h.text}`).join('\n');
    for (const call of await route(text, recent)) {
      const args = parseToolArgs(call.function.arguments);
      log('[ming] tool', call.function.name, JSON.stringify(args));
      const result = await runTool(call.function.name, args, text).catch((e) => `That failed: ${e.message}`);
      log('[ming] tool result:', String(result).slice(0, 200));
      if (call.function.name === 'read_page') { this.appNote(`${result} Use this to answer the user now.`); this.respond(); }
      else this.appNote(result);
    }
  }
}

export const bridge = new MingBridge();
