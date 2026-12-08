// One call: the colleague as a LiveKit participant (identity agent-voice-colleague-*, no Xyne
// account) and its voice. Who talks to it is Xyne AI's control protocol (python-agent
// ai/session_manager.py, dashboard roomMachine VOICE_AGENT_*), answering only messages whose
// `agent` is this colleague:
//   from people:   ai_voice_toggle {enabled}, ai_control_request, ai_control_transfer {new_controller_*}
//   from us:       ai_controller_changed {controller, controllerName}
// Asking for control while someone has it is between the dashboards (they show the controller the
// request); the controller approving it sends ai_control_transfer. The colleague hears the
// controller only, and answers each time they pause.
import {
  AudioFrame, AudioSource, AudioStream, LocalAudioTrack, Room, RoomEvent, TrackKind, TrackPublishOptions, TrackSource,
  type RemoteParticipant, type RemoteTrack, type RemoteTrackPublication,
} from '@livekit/rtc-node';
import { CFG, log } from './config.ts';
import { SAMPLE_RATE as SR, transcribe } from './ming.ts';
import { MingVoice } from './voice.ts';

const FRAME = 480, FRAME_MS = 20, PREROLL = 15, START_FRAMES = 3, MIN_SPEECH_MS = 300, BARGE_IN_MS = 300;
const SILENCE = Buffer.alloc(FRAME * 2);
// Data sent the instant someone connects can reach them before they know the sender, and is dropped.
const ANNOUNCE_DELAY_MS = 1500;

interface Person { identity: string; name: string }
interface ControlMessage { type?: string; agent?: string; enabled?: boolean; new_controller_id?: string; new_controller_name?: string }

const isPerson = (p: RemoteParticipant): boolean => !p.identity.startsWith('agent-');

export class CallSession {
  readonly roomName: string;
  readonly identity: string;
  private readonly room = new Room();
  private readonly voice: MingVoice;
  private readonly onEnded: () => void;
  private ended = false;
  private controller: Person | null = null;

  // The colleague's voice: PCM from Ming, sent in 20 ms frames.
  private source: AudioSource | null = null;
  private playQueue: Buffer[] = [];
  private playPending = Buffer.alloc(0);
  private pumping = false;
  private playGeneration = 0;
  private playEndAt = 0;
  private responding = false;

  // The controller's microphone and the turn detector on it.
  private reader: ReadableStreamDefaultReader<AudioFrame> | null = null;
  private lastFrameAt = 0;
  private capturing = false;
  private preroll: Buffer[] = [];
  private turn: Buffer[] = [];
  private loud = 0;
  private quiet = 0;
  private speechMs = 0;
  private bargeMs = 0;
  private noiseFloor = 0.003;
  private readonly silenceTicker: NodeJS.Timeout;

  constructor(roomName: string, identity: string, onEnded: () => void) {
    this.roomName = roomName;
    this.identity = identity;
    this.onEnded = onEnded;
    this.voice = new MingVoice({
      onResponseStart: () => { this.responding = true; },
      onAudio: (pcm) => this.play(pcm),
      onResponseDone: () => { this.responding = false; },
    });
    // A muted or silent microphone sends nothing, and turn detection needs the silence to end a turn.
    this.silenceTicker = setInterval(() => {
      if (this.controller && Date.now() - this.lastFrameAt > 60) this.onFrame(SILENCE);
    }, FRAME_MS);
  }

  /** `key`: the call's E2EE key, used as the web clients do (the key string through PBKDF2, no ratchet). */
  async join(url: string, token: string, key: string | null): Promise<void> {
    const r = this.room;
    r.on(RoomEvent.Disconnected, () => void this.leave());
    r.on(RoomEvent.ParticipantConnected, (p: RemoteParticipant) => {
      if (isPerson(p)) setTimeout(() => this.announce([p.identity]), ANNOUNCE_DELAY_MS);
    });
    r.on(RoomEvent.ParticipantDisconnected, (p: RemoteParticipant) => {
      if (p.identity === this.controller?.identity) this.setController(null);
      this.leaveIfAlone(15_000);
    });
    r.on(RoomEvent.TrackPublished, (_pub: RemoteTrackPublication, p: RemoteParticipant) => {
      if (p.identity === this.controller?.identity) this.subscribeTo(p.identity);
    });
    r.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub: RemoteTrackPublication, p: RemoteParticipant) => {
      if (track.kind === TrackKind.KIND_AUDIO && p.identity === this.controller?.identity) void this.read(track);
    });
    r.on(RoomEvent.TrackUnsubscribed, () => { this.reader?.cancel().catch(() => {}); this.reader = null; });
    r.on(RoomEvent.DataReceived, (payload: Uint8Array, p?: RemoteParticipant, _kind?: unknown, topic?: string) => this.onData(payload, p, topic));
    r.on(RoomEvent.EncryptionError, (e: Error) => log(`[${this.roomName}] encryption error:`, e.message));

    const encryption = key ? { keyProviderOptions: { sharedKey: new TextEncoder().encode(key), ratchetWindowSize: 0 } } : undefined;
    await r.connect(url, token, { autoSubscribe: false, dynacast: true, encryption });
    this.source = new AudioSource(SR, 1);
    await r.localParticipant!.publishTrack(LocalAudioTrack.createAudioTrack('xyne-colleague-voice', this.source),
      new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE }));
    log(`[${this.roomName}] joined as ${this.identity}`, key ? '(encrypted)' : '(not encrypted)');
    setTimeout(() => this.announce(), ANNOUNCE_DELAY_MS);
    this.leaveIfAlone(120_000);   // joined as the call starts, before anyone may have arrived
  }

  async leave(): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    clearInterval(this.silenceTicker);
    this.reader?.cancel().catch(() => {});
    this.voice.close();
    this.source = null;
    await this.room.disconnect().catch(() => {});
    log(`[${this.roomName}] left`);
    this.onEnded();
  }

  // An agent keeps a room alive, so leave once nobody is there (or nobody came).
  private leaveIfAlone(afterMs: number): void {
    setTimeout(() => {
      if (!this.ended && ![...this.room.remoteParticipants.values()].some(isPerson)) void this.leave();
    }, afterMs);
  }

  // ── Who talks to the colleague ─────────────────────────────────────────────

  private onData(payload: Uint8Array, sender: RemoteParticipant | undefined, topic: string | undefined): void {
    let m: ControlMessage | null = null;
    try { m = JSON.parse(new TextDecoder().decode(payload)) as ControlMessage; } catch {}
    // Every data message, without its content: shows whether people's messages arrive and can be read.
    log(`[${this.roomName}] data from ${sender?.identity ?? '?'} topic=${topic || '-'} bytes=${payload.length} type=${m?.type ?? 'unreadable'}`);
    if (!m || !sender || !isPerson(sender) || m.agent !== this.identity) return;
    const person: Person = { identity: sender.identity, name: sender.name || sender.identity };
    if (m.type === 'ai_voice_toggle') {
      if (m.enabled && !this.controller) this.setController(person);
      else if (!m.enabled && this.controller?.identity === person.identity) this.setController(null);
    } else if (m.type === 'ai_control_request' && !this.controller) {
      this.setController(person);
    } else if (m.type === 'ai_control_transfer' && this.controller?.identity === person.identity && m.new_controller_id) {
      this.setController({ identity: m.new_controller_id, name: m.new_controller_name || m.new_controller_id });
    }
  }

  private setController(next: Person | null): void {
    if (next?.identity === this.controller?.identity) return;
    const previous = this.controller;
    this.controller = next;
    log(`[${this.roomName}]`, next ? 'controller changed' : 'nobody is talking with the colleague');
    Object.assign(this, { capturing: false, preroll: [], turn: [], loud: 0, quiet: 0, speechMs: 0, bargeMs: 0, lastFrameAt: Date.now() });
    this.subscribeTo(next?.identity ?? null);
    this.announce();
    if (next) {
      this.voice.prepare();
      this.voice.tell(`${next.name} now talks with you${previous ? `, taking over from ${previous.name}` : ''}. Greet them by name in a few words.`, true);
    } else {
      this.voice.discard();
      this.interrupt();
      if (previous) this.voice.tell(`${previous.name} stopped talking with you. Nobody is talking with you now.`);
    }
  }

  private announce(to?: string[]): void {
    this.send({ type: 'ai_controller_changed', controller: this.controller?.identity ?? null, controllerName: this.controller?.name ?? null }, to);
  }

  private subscribeTo(identity: string | null): void {
    for (const p of this.room.remoteParticipants.values()) {
      for (const pub of p.trackPublications.values()) {
        if (pub.kind === TrackKind.KIND_AUDIO) pub.setSubscribed(p.identity === identity && pub.source === TrackSource.SOURCE_MICROPHONE);
      }
    }
  }

  // ── Listening ──────────────────────────────────────────────────────────────

  private async read(track: RemoteTrack): Promise<void> {
    this.reader?.cancel().catch(() => {});
    const mine = (this.reader = new AudioStream(track, { sampleRate: SR, numChannels: 1, frameSizeMs: FRAME_MS }).getReader());
    try {
      for (;;) {
        const { value, done } = await mine.read();
        if (done) break;
        this.lastFrameAt = Date.now();
        this.onFrame(Buffer.from(new Uint8Array(value.data.buffer, value.data.byteOffset, value.data.byteLength)));
      }
    } catch {}
  }

  // Turn detection: an energy detector on audio the controller's own client already cleaned up.
  private onFrame(frame: Buffer): void {
    if (!this.controller) return;
    let sum = 0;
    for (let i = 0; i < FRAME; i++) { const v = frame.readInt16LE(i * 2) / 32768; sum += v * v; }
    const rms = Math.sqrt(sum / FRAME);
    if (!this.capturing) this.noiseFloor = rms < this.noiseFloor ? rms : this.noiseFloor * 0.995 + rms * 0.005;
    const isLoud = rms > Math.max(0.01, this.noiseFloor * 3);
    if (!this.capturing) {
      this.preroll.push(frame); if (this.preroll.length > PREROLL) this.preroll.shift();
      this.loud = isLoud ? this.loud + 1 : 0;
      if (this.loud < START_FRAMES) return;
      this.voice.prepare();
      Object.assign(this, { capturing: true, quiet: 0, speechMs: this.loud * FRAME_MS, bargeMs: 0, turn: this.preroll, preroll: [] });
      for (const f of this.turn) this.voice.append(f);
      return;
    }
    this.turn.push(frame);
    this.voice.append(frame);
    if (isLoud) {
      this.quiet = 0; this.speechMs += FRAME_MS;
      // Talking over the colleague stops it.
      if (this.speaking() && (this.bargeMs += FRAME_MS) === BARGE_IN_MS) this.interrupt();
    } else if ((this.quiet += FRAME_MS) >= CFG.silenceMs) {
      return this.endTurn();
    }
    if (this.turn.length * FRAME_MS >= CFG.maxQuestionMs) this.endTurn();
  }

  private endTurn(): void {
    const speaker = this.controller;
    const pcm = Buffer.concat(this.turn);
    const enough = this.speechMs >= MIN_SPEECH_MS;
    Object.assign(this, { capturing: false, loud: 0, turn: [] });
    if (!enough || !speaker) return this.voice.discard();
    if (this.speaking()) this.interrupt();
    log(`[${this.roomName}] turn (${Math.round(pcm.length / 2 / SR * 1000)} ms)`);
    this.voice.commit('', pcm);
    // Kept as text so a fresh Ming session still knows what was said. Never logged.
    transcribe(pcm).then((text) => { if (text) this.voice.remember(`${speaker.name}: ${text}`); })
      .catch((e: Error) => log(`[${this.roomName}] transcribe failed:`, e.message));
  }

  // ── Speaking ───────────────────────────────────────────────────────────────

  private speaking(): boolean {
    return this.responding || Date.now() < this.playEndAt;
  }

  private play(pcm: Buffer): void {
    if (!this.source) return;
    this.playQueue.push(pcm);
    this.playEndAt = Math.max(Date.now(), this.playEndAt) + (pcm.length / 2 / SR) * 1000;
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.playQueue.length && this.source) {
        const gen = this.playGeneration;
        this.playPending = Buffer.concat([this.playPending, this.playQueue.shift()!]);
        while (this.playPending.length >= FRAME * 2 && this.source && gen === this.playGeneration) {
          const bytes = this.playPending.subarray(0, FRAME * 2);   // copied out: an Int16Array needs 2-byte alignment
          this.playPending = this.playPending.subarray(FRAME * 2);
          const samples = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
          await this.source.captureFrame(new AudioFrame(samples, SR, 1, FRAME));
        }
      }
    } catch (e) {
      log(`[${this.roomName}] playback:`, (e as Error).message);
    } finally {
      this.pumping = false;
    }
  }

  private interrupt(): void {
    this.voice.cancel();
    this.playGeneration++; this.playQueue = []; this.playPending = Buffer.alloc(0); this.playEndAt = 0;
    this.source?.clearQueue();
  }

  private send(message: Record<string, unknown>, to?: string[]): void {
    if (this.ended || !this.room.localParticipant) return;
    void this.room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify(message)), {
      reliable: true, ...(to ? { destination_identities: to } : {}),
    }).catch((e: Error) => log(`[${this.roomName}] send failed:`, e.message));
  }
}
