import {
  AudioFrame,
  AudioSource,
  type E2EEOptions,
  EncryptionType,
  LocalAudioTrack,
  Room,
  RoomEvent,
  TrackPublishOptions,
  TrackSource,
} from "@livekit/rtc-node";
import { LevelMeter } from "./audioDiagnostics.js";
import { log } from "./log.js";

/** Sample rate of the PCM the meeting page sends (see inpage/meet-capture.js). */
export const CAPTURE_SAMPLE_RATE = 48_000;
// LiveKit takes audio in 10 ms frames.
const FRAME_SAMPLES = CAPTURE_SAMPLE_RATE / 100;

/** livekit.proto.KeyProviderOptions.key_ring_size, as the Python SDK's DEFAULT_KEY_RING_SIZE. */
const KEY_RING_SIZE = 16;
/** livekit.proto.KeyDerivationFunction.PBKDF2, as every other participant (the key string through PBKDF2). */
const PBKDF2 = 0;

/**
 * End-to-end encryption with the call's key, as every other participant of the call uses it
 * (the dashboard's key provider, the transcription agent's shared_key): the key string's
 * UTF-8 bytes, no ratcheting. LiveKit only ever forwards ciphertext.
 */
export function e2eeOptions(callKey: string): E2EEOptions {
  if (!callKey) throw new Error("No call key: the bot never publishes in clear");
  const keyProviderOptions = {
    sharedKey: new TextEncoder().encode(callKey),
    ratchetSalt: new TextEncoder().encode("LKFrameEncryptionKey"),
    ratchetWindowSize: 0,
    failureTolerance: -1,
    // Required by the FFI protocol but missing from rtc-node 0.13's types and defaults: without
    // them connect fails ("key_ring_size ... required field not set"). The agent's SDK defaults.
    keyRingSize: KEY_RING_SIZE,
    keyDerivationFunction: PBKDF2,
  };
  return { keyProviderOptions, encryptionType: EncryptionType.GCM };
}

/**
 * One LiveKit participant publishing audio from Node, with LiveKit's native SDK.
 * (livekit-client can't run inside Meet's page: Meet locks down the browser objects
 * it needs.) Audio pushed before the connection is up is queued, not dropped.
 */
export class LivekitPublisher {
  private readonly room = new Room();
  private readonly source = new AudioSource(CAPTURE_SAMPLE_RATE, 1);
  private pending = new Int16Array(0);
  private queue: Promise<unknown> = Promise.resolve();
  private failed = false;
  private framesSent = 0;
  private readonly level = new LevelMeter();
  disconnected = false;

  /** `kind` is what the logs call it: "default", or "speaker" (never the speaker's name). */
  constructor(
    private readonly sessionId: string,
    private readonly kind: "default" | "speaker",
  ) {
    this.room.on(RoomEvent.Disconnected, (reason) => {
      this.disconnected = true;
      log.warn("livekit_disconnected", { sessionId, participant: this.kind, reason: String(reason) });
    });
  }

  /** Connects and publishes the audio track; `credentials` is awaited inside the queue. */
  connect(credentials: () => Promise<{ livekitUrl: string; token: string; callKey: string }>): Promise<void> {
    const connected = this.queue.then(async () => {
      const { livekitUrl, token, callKey } = await credentials();
      await this.room.connect(livekitUrl, token, { autoSubscribe: false, dynacast: false, encryption: e2eeOptions(callKey) });
      const track = LocalAudioTrack.createAudioTrack("google-meet", this.source);
      await this.room.localParticipant!.publishTrack(
        track,
        new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE }),
      );
      log.info("livekit_publishing", { sessionId: this.sessionId, participant: this.kind, room: this.room.name });
    });
    this.queue = connected.catch((error: unknown) => {
      this.failed = true;
      log.warn("livekit_connect_failed", { sessionId: this.sessionId, participant: this.kind, error: String(error) });
    });
    return connected;
  }

  get usable(): boolean {
    return !this.failed && !this.disconnected;
  }

  /** Queues 16-bit mono PCM at CAPTURE_SAMPLE_RATE, sent on in 10 ms frames. */
  push(samples: Int16Array): void {
    if (!this.usable) return;
    const all = new Int16Array(this.pending.length + samples.length);
    all.set(this.pending);
    all.set(samples, this.pending.length);
    let offset = 0;
    for (; offset + FRAME_SAMPLES <= all.length; offset += FRAME_SAMPLES) {
      const frame = new AudioFrame(all.slice(offset, offset + FRAME_SAMPLES), CAPTURE_SAMPLE_RATE, 1, FRAME_SAMPLES);
      this.queue = this.queue
        .then(async () => {
          if (!this.usable) return;
          await this.source.captureFrame(frame);
          this.framesSent += 1;
          this.level.add(frame.data);
        })
        .catch((error: unknown) =>
          log.warn("livekit_capture_failed", { sessionId: this.sessionId, participant: this.kind, error: String(error) }),
        );
    }
    this.pending = all.slice(offset);
  }

  async close(): Promise<void> {
    await this.queue;
    log.info("livekit_audio_sent", {
      sessionId: this.sessionId,
      participant: this.kind,
      audioSeconds: Math.round(this.framesSent / 100),
      ...this.level.read(),
      failed: this.failed,
      disconnected: this.disconnected,
    });
    await this.room.disconnect().catch(() => undefined);
    await this.source.close().catch(() => undefined);
  }
}

/** Decodes the base64 little-endian PCM the page sends. */
export function decodePcm(base64: string): Int16Array {
  const bytes = Buffer.from(base64, "base64");
  return new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 2)).slice();
}
