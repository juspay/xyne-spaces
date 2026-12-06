// Call audio in and Ming's voice out, as LiveKit tracks.
//
//   in:  the owner's microphone track (control.js) ─► 24 kHz mono ─► 20 ms frames ─► the bridge
//   out: Ming's PCM from the bridge ─► AudioSource ─► Ming's microphone track ─► the call
//
// Ming subscribes to the owner's microphone only; the mix also skips anyone else, in case a track
// is still arriving after a handover. Agents are never listened to, so two bots never talk.
import { AudioFrame, AudioSource, AudioStream, LocalAudioTrack, RoomEvent, TrackKind, TrackPublishOptions, TrackSource } from '@livekit/rtc-node';
import { SAMPLE_RATE } from '../ming/client.js';
import { log } from '../util.js';
import { onJoin, onLeave, room } from './call.js';
import { control } from './control.js';

const FRAME = SAMPLE_RATE / 50;          // 480 samples = 20 ms of PCM16 mono
const FRAME_MS = 20;
const MAX_QUEUED = FRAME * 25;           // half a second per speaker; older audio is dropped if we fall behind

// The owner's audio as one stream of 20 ms frames (PCM16 mono Buffers), the same shape the
// bridge's turn detection reads; silence while nobody owns Ming. Returns a function that stops listening.
export function listenToCall(onFrame) {
  const r = room;
  if (!r) throw new Error('not in a call');
  const queues = new Map();   // track sid -> { identity, chunks: Int16Array[], length, reader }
  let stopped = false;

  async function read(sid, track, identity) {
    if (queues.has(sid)) return;
    const reader = new AudioStream(track, { sampleRate: SAMPLE_RATE, numChannels: 1, frameSizeMs: FRAME_MS }).getReader();
    const q = { identity, chunks: [], length: 0, reader };
    queues.set(sid, q);
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done || stopped) break;
        q.chunks.push(value.data);
        q.length += value.data.length;
        while (q.length > MAX_QUEUED) q.length -= q.chunks.shift().length;
      }
    } catch (e) {
      if (!stopped) log('[audio] stream ended:', e.message);
    } finally {
      queues.delete(sid);
    }
  }

  const onSubscribed = (track, publication, participant) => {
    if (track.kind === TrackKind.KIND_AUDIO && !participant.identity.startsWith('agent-')) read(publication.sid, track, participant.identity);
  };
  const onUnsubscribed = (_track, publication) => queues.get(publication.sid)?.reader.cancel().catch(() => {});
  r.on(RoomEvent.TrackSubscribed, onSubscribed);
  r.on(RoomEvent.TrackUnsubscribed, onUnsubscribed);
  for (const participant of r.remoteParticipants.values()) {
    for (const publication of participant.trackPublications.values()) {
      if (publication.track) onSubscribed(publication.track, publication, participant);
    }
  }

  // One mixed frame every 20 ms, paced against the clock rather than setInterval's drift.
  let next = Date.now();
  const tick = () => {
    if (stopped) return;
    const sum = new Int32Array(FRAME);
    for (const q of queues.values()) {
      if (q.identity === control.owner?.id) take(q, sum);
      else { q.chunks = []; q.length = 0; }
    }
    const pcm = new Int16Array(FRAME);
    for (let i = 0; i < FRAME; i++) pcm[i] = Math.max(-32768, Math.min(32767, sum[i]));
    onFrame(Buffer.from(pcm.buffer));
    next += FRAME_MS;
    if (Date.now() - next > 200) next = Date.now();   // after a stall, carry on instead of bursting
    setTimeout(tick, Math.max(0, next - Date.now()));
  };
  tick();

  return () => {
    stopped = true;
    r.off(RoomEvent.TrackSubscribed, onSubscribed);
    r.off(RoomEvent.TrackUnsubscribed, onUnsubscribed);
    for (const q of queues.values()) q.reader.cancel().catch(() => {});
    queues.clear();
  };
}

// Adds up to one frame of a speaker's queued audio into `sum`.
function take(q, sum) {
  let i = 0;
  while (i < FRAME && q.chunks.length) {
    const chunk = q.chunks[0], n = Math.min(FRAME - i, chunk.length);
    for (let k = 0; k < n; k++) sum[i + k] += chunk[k];
    if (n === chunk.length) q.chunks.shift(); else q.chunks[0] = chunk.subarray(n);
    q.length -= n;
    i += n;
  }
}

// Ming's voice: PCM the bridge queues, fed to LiveKit in 20 ms frames. Muting unpublishes the
// track, so the call shows Ming's mic as off.
class Voice {
  source = null; publication = null; muted = false;
  chunks = []; pending = Buffer.alloc(0); pumping = false; generation = 0;

  async publish() {
    if (!room || this.muted || this.publication) return;
    this.source = new AudioSource(SAMPLE_RATE, 1);
    const track = LocalAudioTrack.createAudioTrack('ming-voice', this.source);
    this.publication = await room.localParticipant.publishTrack(track, new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE }));
    log('[audio] Ming\'s mic is on');
  }

  async unpublish() {
    const { publication, source } = this;
    this.publication = null; this.source = null;
    this.clear();
    if (publication?.sid) await room?.localParticipant.unpublishTrack(publication.sid).catch(() => {});
    await source?.close().catch(() => {});
  }

  async setMuted(muted) {
    this.muted = muted;
    if (muted) await this.unpublish(); else await this.publish();
    return true;
  }

  write(pcm) {
    if (!this.source) return;
    this.chunks.push(pcm);
    this.pump();
  }

  // Drops everything not yet played (barge-in).
  clear() {
    this.generation++;
    this.chunks = []; this.pending = Buffer.alloc(0);
    this.source?.clearQueue();
  }

  async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.chunks.length && this.source) {
        const generation = this.generation;
        this.pending = Buffer.concat([this.pending, this.chunks.shift()]);
        while (this.pending.length >= FRAME * 2 && this.source && generation === this.generation) {
          // Copy out of the Buffer: its offset may not be 2-byte aligned for an Int16Array view.
          const bytes = this.pending.subarray(0, FRAME * 2);
          const samples = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
          this.pending = this.pending.subarray(FRAME * 2);
          await this.source.captureFrame(new AudioFrame(samples, SAMPLE_RATE, 1, FRAME));
        }
      }
    } catch (e) {
      log('[audio] playback:', e.message);
    } finally {
      this.pumping = false;
    }
  }
}

export const voice = new Voice();
onJoin(() => voice.publish());
onLeave(() => { voice.publication = null; voice.source = null; voice.clear(); });
