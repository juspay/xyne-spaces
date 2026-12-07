// Audio as LiveKit tracks. In: the microphone of whoever controls Ming (the only track it
// subscribes to), as 20 ms PCM16 frames at 24 kHz. Out: Ming's voice on its own microphone track.
import {
  AudioFrame, AudioSource, AudioStream, LocalAudioTrack, RoomEvent, TrackKind, TrackPublishOptions, TrackSource,
  type RemoteParticipant, type RemoteTrack,
} from '@livekit/rtc-node';
import { log } from './config.ts';
import { onJoin, onLeave, room } from './call.ts';

export const SAMPLE_RATE = 24000;
const FRAME = 480;
const SILENCE = Buffer.alloc(FRAME * 2);

let speaker: string | null = null, lastFrameAt = 0;
let reader: ReadableStreamDefaultReader<AudioFrame> | null = null;
let sink: (frame: Buffer) => void = () => {};
export const onAudio = (fn: (frame: Buffer) => void): void => { sink = fn; };

// Hears `identity`'s microphone from now on (null: nobody).
export function listenTo(identity: string | null): void {
  speaker = identity;
  for (const p of room?.remoteParticipants.values() ?? []) {
    for (const pub of p.trackPublications.values()) {
      if (pub.kind === TrackKind.KIND_AUDIO) pub.setSubscribed(p.identity === speaker && pub.source === TrackSource.SOURCE_MICROPHONE);
    }
  }
}

async function read(track: RemoteTrack): Promise<void> {
  reader?.cancel().catch(() => {});
  const mine = (reader = new AudioStream(track, { sampleRate: SAMPLE_RATE, numChannels: 1, frameSizeMs: 20 }).getReader());
  try {
    for (;;) {
      const { value, done } = await mine.read();
      if (done) break;
      lastFrameAt = Date.now();
      sink(Buffer.from(new Uint8Array(value.data.buffer, value.data.byteOffset, value.data.byteLength)));
    }
  } catch {}
}

// A muted or silent microphone sends nothing, and turn detection needs the silence to end a turn.
setInterval(() => { if (room && speaker && Date.now() - lastFrameAt > 60) sink(SILENCE); }, 20);

// Ming's voice: PCM queued by the bridge, sent in 20 ms frames. clear() drops what isn't played yet.
let source: AudioSource | null = null, queue: Buffer[] = [], pending = Buffer.alloc(0), pumping = false, generation = 0;
export const voice = {
  write(pcm: Buffer): void { if (source) { queue.push(pcm); void pump(); } },
  clear(): void { generation++; queue = []; pending = Buffer.alloc(0); source?.clearQueue(); },
};

async function pump(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    while (queue.length && source) {
      const gen = generation;
      pending = Buffer.concat([pending, queue.shift()!]);
      while (pending.length >= FRAME * 2 && source && gen === generation) {
        const bytes = pending.subarray(0, FRAME * 2);   // copied out: an Int16Array needs 2-byte alignment
        pending = pending.subarray(FRAME * 2);
        const samples = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
        await source.captureFrame(new AudioFrame(samples, SAMPLE_RATE, 1, FRAME));
      }
    }
  } catch (e) {
    log('[audio] playback:', (e as Error).message);
  } finally {
    pumping = false;
  }
}

onJoin(async (r) => {
  r.on(RoomEvent.TrackPublished, () => listenTo(speaker));
  r.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub: unknown, p: RemoteParticipant) => {
    if (track.kind === TrackKind.KIND_AUDIO && p.identity === speaker) void read(track);
  });
  r.on(RoomEvent.TrackUnsubscribed, () => { reader?.cancel().catch(() => {}); reader = null; });
  source = new AudioSource(SAMPLE_RATE, 1);
  await r.localParticipant!.publishTrack(LocalAudioTrack.createAudioTrack('ming-voice', source),
    new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE }));
});
onLeave(() => { speaker = null; source = null; voice.clear(); reader?.cancel().catch(() => {}); });
