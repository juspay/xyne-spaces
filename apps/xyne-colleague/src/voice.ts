// One Ming realtime session per call: the asker's speech in, the colleague's speech out. The server
// takes manual turns only (no server VAD), so the call session decides when a question ended and
// commits it here. Every committed turn's audio stays in the session and the server refuses more
// than 20 clips, so after a few questions the session is replaced, carrying the conversation as text.
import { CFG, log } from './config.ts';

const INSTRUCTIONS = `You are Xyne, an AI colleague in a live Xyne video call, speaking out loud. One person at a
time talks with you; app notes say who. Everyone hears you, but you hear only that person. Answer briefly, in one
to three sentences, unless they ask for detail. English only.`;

const MAX_AUDIO_TURNS = 8;

interface ServerEvent {
  type: string; delta?: string; response_id?: string;
  response?: { id: string; status?: string }; error?: { message?: string };
}

export interface VoiceEvents {
  onResponseStart(): void;
  onAudio(pcm: Buffer): void;
  onResponseDone(text: string, cancelled: boolean): void;
}

export class MingVoice {
  private ws: WebSocket | null = null;
  private ready = false;
  private closed = false;
  private outbox: unknown[] = [];          // sent once the session is configured
  private responseActive = false;
  private currentResponse: string | null = null;
  private cancelled = new Set<string>();
  private text = '';
  private audioTurns = 0;
  private history: string[] = [];
  private lastTurn: { note: string; pcm: Buffer } | null = null;
  private replay: { note: string; pcm: Buffer } | null = null;
  private readonly events: VoiceEvents;

  constructor(events: VoiceEvents) {
    this.events = events;
  }

  /** Before a new question: connect, or start a fresh session when this one is full. */
  prepare(): void {
    if (!this.ws) this.connect();
    else if (this.audioTurns >= MAX_AUDIO_TURNS) this.rotate(`${this.audioTurns} turns`);
  }

  append(frame: Buffer): void {
    this.send({ type: 'input_audio_buffer.append', audio: frame.toString('base64') });
  }

  /** Drops audio appended since the last commit (a press that never turned into a question). */
  discard(): void {
    this.send({ type: 'input_audio_buffer.clear' });
  }

  /** Ends the turn (`note`, if any, goes first); Ming answers it. `pcm` is kept to replay after a rotation. */
  commit(note: string, pcm: Buffer): void {
    this.lastTurn = { note, pcm };
    if (note) this.appNote(note);
    this.send({ type: 'input_audio_buffer.commit' });
    this.audioTurns++;
    this.respond();
  }

  /** Tells Ming something (`note`) and, with `reply`, has it speak now. */
  tell(note: string, reply = false): void {
    this.appNote(note);
    if (reply) this.respond();
  }

  /** Stops whatever Ming is saying. */
  cancel(): void {
    if (this.currentResponse) {
      this.cancelled.add(this.currentResponse);
      this.send({ type: 'response.cancel' });
    }
  }

  remember(line: string): void {
    this.history.push(line);
    if (this.history.length > 40) this.history.splice(0, this.history.length - 40);
  }

  close(): void {
    this.closed = true;
    if (this.ws) { this.ws.onclose = null; try { this.ws.close(); } catch {} }
    this.ws = null;
  }

  private connect(): void {
    this.ready = false;
    const ws = (this.ws = new WebSocket(`ws://${CFG.mingHost}/v1/realtime?model=${encodeURIComponent(CFG.mingModel)}`));
    let opened = false, retried = false;
    const retry = (why: string): void => {
      if (retried || this.ws !== ws || this.closed) return;
      retried = true; this.responseActive = false; ws.onclose = null; try { ws.close(); } catch {}
      log(`[ming] realtime ${why}, reconnecting`);
      setTimeout(() => { if (!this.closed && this.ws === ws) this.connect(); }, 1500);
    };
    ws.onopen = () => { opened = true; };
    ws.onmessage = (e) => this.onServer(JSON.parse(String(e.data)) as ServerEvent);
    ws.onerror = () => { if (ws.readyState !== 1) retry('failed'); };
    ws.onclose = () => retry('closed');
    setTimeout(() => { if (!opened) retry('timed out'); }, 8000);
  }

  private rotate(reason: string): void {
    log(`[ming] new session (${reason})`);
    if (this.ws) { this.ws.onclose = null; try { this.ws.close(); } catch {} }
    this.responseActive = false; this.currentResponse = null;
    this.connect();
  }

  private send(message: unknown): void {
    if (this.ready && this.ws?.readyState === 1) this.ws.send(JSON.stringify(message));
    else this.outbox.push(message);
  }

  private appNote(text: string): void {
    this.send({ type: 'conversation.item.create', item: { type: 'message', role: 'user',
      content: [{ type: 'input_text', text: `[App note: ${text} Don't mention this note.]` }] } });
  }

  private respond(): void {
    if (this.responseActive) return;
    this.responseActive = true;
    this.send({ type: 'response.create' });
  }

  private onServer(m: ServerEvent): void {
    if (m.type === 'session.created') {
      this.ws?.send(JSON.stringify({ type: 'session.update', session: { type: 'realtime', model: CFG.mingModel, instructions: INSTRUCTIONS,
        audio: { input: { turn_detection: null }, output: { voice: CFG.voice } } } }));
      this.ready = true; this.audioTurns = 0;
      if (this.history.length) this.appNote(`The call continues in a fresh session. So far:\n${this.history.slice(-14).join('\n')}`);
      if (this.replay) {
        const { note, pcm } = this.replay;
        this.replay = null;
        const chunk = 24000 * 2 / 5;
        for (let i = 0; i < pcm.length; i += chunk) this.append(pcm.subarray(i, i + chunk));
        this.commit(note, pcm);
      }
      const pending = this.outbox; this.outbox = [];
      for (const message of pending) this.send(message);
    } else if (m.type === 'response.created') {
      this.currentResponse = m.response!.id; this.text = '';
      this.events.onResponseStart();
    } else if (m.type === 'response.output_audio_transcript.delta') {
      this.text += m.delta;
    } else if (m.type === 'response.output_audio.delta' && !this.cancelled.has(m.response_id!)) {
      this.events.onAudio(Buffer.from(m.delta!, 'base64'));
    } else if (m.type === 'response.done') {
      const cut = m.response?.status === 'cancelled' || this.cancelled.has(m.response?.id ?? '');
      if (this.text) this.remember(`Xyne: ${this.text}${cut ? ' [interrupted]' : ''}`);
      this.responseActive = false; this.currentResponse = null;
      this.events.onResponseDone(this.text, cut);
    } else if (m.type === 'error') {
      const message = m.error?.message || JSON.stringify(m);
      if (/at most \d+ audio/i.test(message)) { this.replay = this.lastTurn; this.rotate('audio limit'); return; }
      if (!/cancel|no active response/i.test(message)) log('[ming] server error:', message);
      if (/response/i.test(message) && this.responseActive) {
        this.responseActive = false;
        this.events.onResponseDone('', true);
      }
    }
  }
}
