import {
  AudioFrame,
  AudioSource,
  type E2EEOptions,
  EncryptionType,
  LocalAudioTrack,
  ParticipantKind,
  Room,
  RoomEvent,
  TrackPublishOptions,
  TrackSource,
} from "@livekit/rtc-node";
import { log } from "./log.js";
import {
  type ChatMessage,
  type ChatReply,
  MEET_CHAT_REPLY_TOPIC,
  MEET_CHAT_TOPIC,
  meetChatKey,
  openChatReply,
  sealChatMessage,
} from "./meetChat.js";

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
  /** The key the meeting's chat travels under (meetChat.ts), once connected. Never log it. */
  private chatKey: Buffer | null = null;
  disconnected = false;
  private onReply: ((reply: ChatReply) => void) | null = null;

  constructor(
    private readonly sessionId: string,
    readonly label: string,
  ) {
    this.room.on(RoomEvent.Disconnected, (reason) => {
      this.disconnected = true;
      log.warn("livekit_disconnected", { sessionId, participant: label, reason: String(reason) });
    });
    this.room.on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
      if (topic !== MEET_CHAT_REPLY_TOPIC || !this.onReply) return;
      // Only the transcription agent answers: every attendee holds the call key, but LiveKit
      // itself says which participant is an agent (a client can't claim that from its token).
      if (participant?.kind !== ParticipantKind.AGENT) {
        log.warn("meet_chat_reply_ignored", { sessionId, reason: "not_from_agent" });
        return;
      }
      const room = this.room.name;
      const reply = this.chatKey && room ? openChatReply(this.chatKey, room, payload) : null;
      if (!reply) {
        log.warn("meet_chat_reply_ignored", { sessionId, reason: "does_not_open" });
        return;
      }
      this.onReply(reply);
    });
  }

  /** `handler` gets each "@xyne" answer the agent sends (meetChat.ts), to post in the meeting. */
  onChatReply(handler: (reply: ChatReply) => void): void {
    this.onReply = handler;
  }

  /** Connects and publishes the audio track; `credentials` is awaited inside the queue. */
  connect(credentials: () => Promise<{ livekitUrl: string; token: string; callKey: string }>): Promise<void> {
    const connected = this.queue.then(async () => {
      const { livekitUrl, token, callKey } = await credentials();
      await this.room.connect(livekitUrl, token, { autoSubscribe: false, dynacast: false, encryption: e2eeOptions(callKey) });
      this.chatKey = meetChatKey(callKey);
      const track = LocalAudioTrack.createAudioTrack("google-meet", this.source);
      await this.room.localParticipant!.publishTrack(
        track,
        new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE }),
      );
      log.info("livekit_publishing", { sessionId: this.sessionId, participant: this.label, room: this.room.name });
    });
    this.queue = connected.catch((error: unknown) => {
      this.failed = true;
      log.warn("livekit_connect_failed", { sessionId: this.sessionId, participant: this.label, error: String(error) });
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
        .then(() => (this.usable ? this.source.captureFrame(frame) : undefined))
        .catch((error: unknown) =>
          log.warn("livekit_capture_failed", { sessionId: this.sessionId, participant: this.label, error: String(error) }),
        );
    }
    this.pending = all.slice(offset);
  }

  /** Sends one Google Meet chat message into the room, encrypted (meetChat.ts), after the connection. */
  sendChat(message: ChatMessage): void {
    this.queue = this.queue
      .then(async () => {
        const room = this.room.name;
        if (!this.usable || !this.chatKey || !room) return;
        await this.room.localParticipant!.publishData(sealChatMessage(this.chatKey, room, message), {
          reliable: true,
          topic: MEET_CHAT_TOPIC,
        });
      })
      .catch((error: unknown) =>
        log.warn("meet_chat_send_failed", { sessionId: this.sessionId, participant: this.label, error: String(error) }),
      );
  }

  async close(): Promise<void> {
    await this.queue;
    await this.room.disconnect().catch(() => undefined);
    await this.source.close().catch(() => undefined);
  }
}

/** Decodes the base64 little-endian PCM the page sends. */
export function decodePcm(base64: string): Int16Array {
  const bytes = Buffer.from(base64, "base64");
  return new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 2)).slice();
}
