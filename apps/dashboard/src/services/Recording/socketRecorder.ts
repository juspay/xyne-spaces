/**
 * A Scribe recording sent over the backend's socket instead of a LiveKit room. The microphone is
 * encoded to Opus and each frame encrypted with the call key here, as LiveKit would; captions come
 * back sealed for the same key. The backend and the call agent only relay ciphertext.
 */
import { BASE_URL, tabWorkspaceId } from '../clients/apiClient';
import { refreshSessionOnce } from '../clients/sessionRefresh';
import { encryptFrame, openPacket, toBase64 } from './frameCrypto';

const OPUS: AudioEncoderConfig = {
  codec: 'opus',
  sampleRate: 48_000,
  numberOfChannels: 1,
  bitrate: 32_000,
};
const BATCH_EVERY_MS = 200;
const FRAMES_PER_BATCH = BATCH_EVERY_MS / 20; // Opus frames of 20 ms
// The backend ends a dropped recording after 60 s; try a little longer than that.
const RECONNECT_DELAYS_MS = [
  500, 1_000, 2_000, 4_000, 8_000, 8_000, 8_000, 8_000, 8_000, 8_000, 8_000,
];
// Unacknowledged audio kept for the next connection: one minute, as the backend holds for the next
// agent (MAX_HELD_BATCHES in scribeStream.ts).
const MAX_UNACKED_BATCHES = 60_000 / BATCH_EVERY_MS;
const STOP_WITHIN_MS = 150_000;
// How long the backend may take to accept the recording at its start.
const OPEN_WITHIN_MS = 15_000;
// The backend says something every 10 s; a connection silent for longer is dead, whatever its state.
const SILENT_FOR_MS = 25_000;
// Close codes (CLOSE in scribeStream.ts) after which another connection would be refused too.
const OVER = 4409;
const UNAUTHORIZED = 4401;
const FINAL_CLOSE_CODES = new Set([1000, 1008, 1013, 4001, 4404, OVER, 4429]);

interface MediaStreamTrackProcessorLike {
  readable: ReadableStream<AudioData>;
}
declare const MediaStreamTrackProcessor: {
  new (init: { track: MediaStreamTrack }): MediaStreamTrackProcessorLike;
};

interface Frame {
  seq: number;
  ts: number;
  payload: string;
}

interface Batch {
  frames: Frame[];
  recordedAt: number;
}

export interface SocketRecording {
  /** The microphone in use, for its level. */
  microphone(): MediaStreamTrack;
  pause(): void;
  resume(): void;
  /**
   * Ends the recording. `received`: the backend has it all, and the page may go. `immediate`: what is
   * encrypted goes out before this returns, without waiting for the last tenth of a second or so.
   */
  stop(immediate?: boolean): { received: Promise<void>; stored: Promise<void> };
  /** Drops the recording at once (an error, the page closing). */
  close(): void;
}

export interface SocketRecordingOptions {
  streamPath: string;
  frameKey: CryptoKey;
  onCaption(payload: Uint8Array): void;
  /** The recording ended without `stop`, or could not go on. */
  onFailure(message: string): void;
}

/** Whether this browser can encode the microphone itself; otherwise the recording uses LiveKit. */
export async function socketRecordingSupported(): Promise<boolean> {
  if (typeof AudioEncoder === 'undefined' || typeof MediaStreamTrackProcessor === 'undefined')
    return false;
  try {
    return (await AudioEncoder.isConfigSupported(OPUS)).supported === true;
  } catch {
    return false;
  }
}

export function streamUrl(
  streamPath: string,
  base = BASE_URL,
  page = globalThis.location?.href,
  // A WebSocket sends no x-workspace-id header, and the last-workspace cookie is every tab's.
  workspaceId?: string,
): string {
  const url = new URL(streamPath, new URL(base, page));
  if (workspaceId) url.searchParams.set('workspaceId', workspaceId);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

async function openMicrophone(): Promise<MediaStreamTrack> {
  const media = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, sampleRate: 48_000, echoCancellation: true, noiseSuppression: true },
  });
  const [track] = media.getAudioTracks();
  if (!track) throw new Error('No microphone');
  return track;
}

/** Resolves once the backend accepted the recording. */
export async function startSocketRecording(
  options: SocketRecordingOptions,
): Promise<SocketRecording> {
  let track = await openMicrophone();
  const sender = new FrameSender(
    options,
    streamUrl(options.streamPath, undefined, undefined, tabWorkspaceId()),
  );
  let reader: ReadableStreamDefaultReader<AudioData> | null = null;
  let paused = false;
  let released = false;
  let seq = 0;
  let ts = 0;
  let format = '';
  // Encrypting is async; the chain keeps frames in the order they were encoded.
  let sealing: Promise<void> = Promise.resolve();

  const encoder = new AudioEncoder({
    output: (chunk): void => {
      const opus = new Uint8Array(chunk.byteLength);
      chunk.copyTo(opus);
      const frame = { seq: seq++ & 0xffff, ts: ts >>> 0 };
      ts += Math.round(((chunk.duration ?? 20_000) * 48_000) / 1_000_000);
      if (opus.length === 0) return;
      sealing = sealing
        .then(() => encryptFrame(options.frameKey, opus))
        .then(sealed => sender.add({ ...frame, payload: toBase64(sealed) }))
        .catch(() => sender.fail('The microphone could not be encrypted'));
    },
    error: (err): void => sender.fail(`The microphone could not be encoded: ${err.message}`),
  });

  const encode = (audio: AudioData): void => {
    if (paused || encoder.state === 'closed') return;
    // Another microphone, or the same one switched, may have another format.
    const current = `${audio.sampleRate}/${audio.numberOfChannels}`;
    if (current !== format) {
      encoder.configure({
        ...OPUS,
        sampleRate: audio.sampleRate,
        numberOfChannels: audio.numberOfChannels,
      });
      format = current;
    }
    encoder.encode(audio);
  };

  /** Encodes `track` until it ends, then goes on with the default microphone, or fails. */
  const listen = async (): Promise<void> => {
    while (!released) {
      reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done || !value) break;
        try {
          encode(value);
        } finally {
          value.close();
        }
      }
      if (released) return;
      const next = await openMicrophone();
      if (released) next.stop();
      else track = next;
    }
  };
  listen().catch((error: unknown) => {
    if (released) return;
    sender.fail(
      track.readyState === 'ended'
        ? 'The microphone was disconnected'
        : `The microphone could not be read: ${error instanceof Error ? error.message : String(error)}`,
    );
  });

  const release = (): void => {
    released = true;
    track.stop();
    void reader?.cancel().catch(() => undefined);
    if (encoder.state !== 'closed') encoder.close();
  };
  sender.onDone = release;
  await sender.opened;

  return {
    microphone: () => track,
    pause: (): void => {
      paused = true;
    },
    resume: (): void => {
      paused = false;
    },
    stop: (immediate = false): { received: Promise<void>; stored: Promise<void> } => {
      paused = true;
      if (immediate) {
        const stored = sender.stop();
        release();
        return { received: Promise.race([sender.stopReceived, stored]), stored };
      }
      const last = (async (): Promise<void> => {
        if (encoder.state === 'configured') await encoder.flush().catch(() => undefined);
        await sealing;
        release();
      })();
      const stored = last.then(() => sender.stop());
      return { received: Promise.race([sender.stopReceived, stored]), stored };
    },
    close: (): void => {
      release();
      sender.close();
    },
  };
}

/**
 * Frames to the backend in numbered batches, each kept until an agent acknowledged it, so a dropped
 * connection loses nothing: the next one sends again what was not acknowledged.
 */
export class FrameSender {
  onDone: () => void = () => undefined;
  /** The backend accepted the recording; rejects if it never does. */
  readonly opened: Promise<void>;
  /** The backend has the stop, and all the audio before it. */
  readonly stopReceived: Promise<void>;
  private open: { resolve(): void; reject(e: Error): void } | null = null;
  private onStopReceived: () => void = () => undefined;
  private ws: WebSocket | null = null;
  /** The current connection was accepted: audio may go out. */
  private accepted = false;
  private lastHeard = 0;
  private lastAdded = 0;
  private refreshed = false;
  private batch: Frame[] = [];
  private unacked = new Map<number, Batch>();
  private nextId = 1;
  private attempts = 0;
  private stopping = false;
  private stopConfirmed = false;
  private finished = false;
  private stopped: { resolve(): void; reject(e: Error): void } | null = null;
  private readonly flushTimer: ReturnType<typeof setInterval>;
  private readonly openTimer: ReturnType<typeof setTimeout>;
  private readonly options: SocketRecordingOptions;
  private readonly url: string;

  constructor(options: SocketRecordingOptions, url = streamUrl(options.streamPath)) {
    this.options = options;
    this.url = url;
    this.opened = new Promise((resolve, reject) => {
      this.open = { resolve, reject };
    });
    this.opened.catch(() => undefined); // whoever awaits it hears of it
    this.stopReceived = new Promise(resolve => {
      this.onStopReceived = resolve;
    });
    this.openTimer = setTimeout(
      () => this.fail('The recording could not reach the server'),
      OPEN_WITHIN_MS,
    );
    this.flushTimer = setInterval(() => this.tick(), BATCH_EVERY_MS);
    this.connect();
  }

  add(frame: Frame): void {
    if (this.stopping || this.finished) return;
    this.batch.push(frame);
    this.lastAdded = Date.now();
    // Sent from here, not by the timer: a hidden tab's timers run once a second, later once a minute.
    if (this.batch.length >= FRAMES_PER_BATCH) this.flush();
  }

  stop(): Promise<void> {
    this.flush();
    if (this.finished) return Promise.reject(new Error('The recording lost its connection'));
    this.stopping = true;
    this.send({ type: 'stop' });
    return new Promise<void>((resolve, reject) => {
      this.stopped = { resolve, reject };
      setTimeout(() => this.finish(new Error('The recording did not end in time')), STOP_WITHIN_MS);
    });
  }

  close(): void {
    this.finish(null);
  }

  fail(message: string): void {
    this.finish(new Error(message));
  }

  private tick(): void {
    // What a pause left behind.
    if (Date.now() - this.lastAdded >= BATCH_EVERY_MS) this.flush();
    // After a network change or a sleep the socket can stay open and carry nothing.
    if (Date.now() - this.lastHeard > SILENT_FOR_MS) this.reconnect(this.ws);
  }

  private flush(): void {
    if (this.batch.length === 0 || this.finished) return;
    const id = this.nextId++;
    const batch = { frames: this.batch, recordedAt: Date.now() };
    this.batch = [];
    this.unacked.set(id, batch);
    if (this.unacked.size > MAX_UNACKED_BATCHES) {
      this.fail('The recording lost its connection');
      return;
    }
    this.sendBatch(id, batch);
  }

  private sendBatch(id: number, { frames, recordedAt }: Batch): void {
    this.send({ type: 'frames', id, age: Math.max(0, Date.now() - recordedAt), frames });
  }

  private send(msg: object): void {
    if (this.accepted && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private connect(): void {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    this.lastHeard = Date.now();
    ws.onmessage = (event): void => void this.onMessage(ws, event.data);
    ws.onclose = (event): void => this.reconnect(ws, event.code);
  }

  /** `ws` is lost, or was refused with `code`. */
  private reconnect(ws: WebSocket | null, code?: number): void {
    if (!ws || this.ws !== ws || this.finished) return;
    this.ws = null;
    this.accepted = false;
    ws.close();
    if (this.stopping && this.stopConfirmed) {
      this.finish(null); // the backend has it all, and goes on without this page
      return;
    }
    if (this.stopping && code === OVER) {
      // It ended by the stop, or a minute after the connection was lost: then what was left is gone.
      this.finish(this.unacked.size === 0 ? null : new Error('The last words did not arrive'));
      return;
    }
    if (code === UNAUTHORIZED && !this.refreshed) {
      this.refreshed = true;
      void refreshSessionOnce().then(outcome => {
        if (this.finished) return;
        if (outcome === 'dead') this.fail('You are signed out');
        else this.connect();
      });
      return;
    }
    const delay = RECONNECT_DELAYS_MS[this.attempts++];
    if ((code !== undefined && FINAL_CLOSE_CODES.has(code)) || delay === undefined) {
      this.fail('The recording lost its connection');
      return;
    }
    setTimeout(() => {
      if (!this.finished) this.connect();
    }, delay);
  }

  private onOpen(): void {
    this.accepted = true;
    this.attempts = 0;
    this.refreshed = false;
    clearTimeout(this.openTimer);
    this.open?.resolve();
    this.open = null;
    for (const [id, batch] of this.unacked) this.sendBatch(id, batch);
    if (this.stopping) this.send({ type: 'stop' });
  }

  private async onMessage(ws: WebSocket, data: unknown): Promise<void> {
    if (ws !== this.ws) return;
    this.lastHeard = Date.now();
    let msg: { type?: string; id?: number; packet?: { iv: string; value: string }; code?: string };
    try {
      msg = JSON.parse(String(data)) as typeof msg;
    } catch {
      return;
    }
    if (msg.type === 'open') {
      this.onOpen();
    } else if (msg.type === 'ack' && typeof msg.id === 'number') {
      this.unacked.delete(msg.id);
    } else if (msg.type === 'packet' && msg.packet) {
      const opened = await openPacket(this.options.frameKey, msg.packet);
      if (opened?.topic === 'transcriptions') this.options.onCaption(opened.payload);
    } else if (msg.type === 'stopping') {
      this.stopConfirmed = true;
      this.onStopReceived();
    } else if (msg.type === 'ended') {
      this.finish(this.stopping ? null : new Error('The recording ended'));
    } else if (msg.type === 'error') {
      this.fail(
        msg.code === 'agent_unavailable' ? 'Transcription is unavailable' : 'The recording failed',
      );
    }
  }

  private finish(error: Error | null): void {
    if (this.finished) return;
    this.finished = true;
    clearInterval(this.flushTimer);
    clearTimeout(this.openTimer);
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000);
    this.onDone();
    if (this.open) {
      this.open.reject(error ?? new Error('The recording was closed'));
      this.open = null;
    } else if (this.stopped) {
      if (error) this.stopped.reject(error);
      else this.stopped.resolve();
    } else if (error) {
      this.options.onFailure(error.message);
    }
  }
}
