/**
 * A Scribe recording sent over the backend's socket instead of a LiveKit room. The microphone is
 * encoded to Opus and each frame encrypted with the call key here, as LiveKit would; captions come
 * back sealed for the same key. The backend and the call agent only relay ciphertext.
 */
import { BASE_URL } from '../clients/apiClient';
import { encryptFrame, openPacket, toBase64 } from './frameCrypto';

const OPUS: AudioEncoderConfig = {
  codec: 'opus',
  sampleRate: 48_000,
  numberOfChannels: 1,
  bitrate: 32_000,
};
const BATCH_EVERY_MS = 200;
// The backend ends a dropped recording after 60 s; try a little longer than that.
const RECONNECT_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000, 8_000, 8_000, 8_000, 8_000, 8_000];
// Unacknowledged audio kept for the next connection: one minute.
const MAX_UNACKED_BATCHES = 60_000 / BATCH_EVERY_MS;
const STOP_WITHIN_MS = 150_000;
// Close codes after which another connection would be refused too.
const FINAL_CLOSE_CODES = new Set([1000, 1008, 1013]);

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

export interface SocketRecording {
  pause(): void;
  resume(): void;
  /** Ends the recording and resolves once the transcript is stored. */
  stop(): Promise<void>;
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
): string {
  const url = new URL(streamPath, new URL(base, page));
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

export async function startSocketRecording(
  options: SocketRecordingOptions,
): Promise<SocketRecording> {
  const media = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, sampleRate: 48_000, echoCancellation: true, noiseSuppression: true },
  });
  const [track] = media.getAudioTracks();
  if (!track) throw new Error('No microphone');
  const sender = new FrameSender(options);
  let paused = false;
  let seq = 0;
  let ts = 0;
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
        .catch(() => undefined);
    },
    error: (err): void => sender.fail(`The microphone could not be encoded: ${err.message}`),
  });

  const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
  void (async (): Promise<void> => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done || !value) return;
      if (!paused && encoder.state !== 'closed') {
        if (encoder.state === 'unconfigured') {
          encoder.configure({
            ...OPUS,
            sampleRate: value.sampleRate,
            numberOfChannels: value.numberOfChannels,
          });
        }
        encoder.encode(value);
      }
      value.close();
    }
  })();

  const release = (): void => {
    track.stop();
    void reader.cancel().catch(() => undefined);
    if (encoder.state !== 'closed') encoder.close();
  };
  sender.onDone = release;

  return {
    pause: (): void => {
      paused = true;
    },
    resume: (): void => {
      paused = false;
    },
    stop: async (): Promise<void> => {
      paused = true;
      if (encoder.state === 'configured') await encoder.flush().catch(() => undefined);
      await sealing;
      release();
      await sender.stop();
    },
    close: (): void => {
      release();
      sender.close();
    },
  };
}

/**
 * Frames to the backend in numbered batches, each kept until acknowledged, so a dropped connection
 * loses nothing: the next one sends again what was not acknowledged.
 */
export class FrameSender {
  onDone: () => void = () => undefined;
  private ws: WebSocket | null = null;
  private batch: Frame[] = [];
  private unacked = new Map<number, string>();
  private nextId = 1;
  private attempts = 0;
  private stopping = false;
  private finished = false;
  private stopped: { resolve(): void; reject(e: Error): void } | null = null;
  private readonly flushTimer: ReturnType<typeof setInterval>;
  private readonly options: SocketRecordingOptions;
  private readonly url: string;

  constructor(options: SocketRecordingOptions, url = streamUrl(options.streamPath)) {
    this.options = options;
    this.url = url;
    this.flushTimer = setInterval(() => this.flush(), BATCH_EVERY_MS);
    this.connect();
  }

  add(frame: Frame): void {
    if (this.stopping || this.finished) return;
    this.batch.push(frame);
  }

  stop(): Promise<void> {
    this.flush();
    this.stopping = true;
    this.send(JSON.stringify({ type: 'stop' }));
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

  private flush(): void {
    if (this.batch.length === 0 || this.finished) return;
    const id = this.nextId++;
    const data = JSON.stringify({ type: 'frames', id, frames: this.batch.splice(0, 100) });
    this.unacked.set(id, data);
    if (this.unacked.size > MAX_UNACKED_BATCHES) {
      this.fail('The recording lost its connection');
      return;
    }
    this.send(data);
  }

  private send(data: string): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(data);
  }

  private connect(): void {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = (): void => {
      this.attempts = 0;
      for (const data of this.unacked.values()) ws.send(data);
      if (this.stopping) ws.send(JSON.stringify({ type: 'stop' }));
    };
    ws.onmessage = (event): void => void this.onMessage(event.data);
    ws.onclose = (event): void => {
      if (this.ws !== ws || this.finished) return;
      this.ws = null;
      const delay = RECONNECT_DELAYS_MS[this.attempts++];
      if (FINAL_CLOSE_CODES.has(event.code) || delay === undefined) {
        this.fail('The recording lost its connection');
        return;
      }
      setTimeout(() => {
        if (!this.finished) this.connect();
      }, delay);
    };
  }

  private async onMessage(data: unknown): Promise<void> {
    let msg: { type?: string; id?: number; packet?: { iv: string; value: string }; code?: string };
    try {
      msg = JSON.parse(String(data)) as typeof msg;
    } catch {
      return;
    }
    if (msg.type === 'ack' && typeof msg.id === 'number') {
      this.unacked.delete(msg.id);
    } else if (msg.type === 'packet' && msg.packet) {
      const opened = await openPacket(this.options.frameKey, msg.packet);
      if (opened?.topic === 'transcriptions') this.options.onCaption(opened.payload);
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
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000);
    this.onDone();
    if (this.stopped) {
      if (error) this.stopped.reject(error);
      else this.stopped.resolve();
    } else if (error) {
      this.options.onFailure(error.message);
    }
  }
}
