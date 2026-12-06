// Screen sharing as an agent. ffmpeg captures the virtual screen (Xvfb, where the work browser is)
// and the frames go out as a SCREEN_SHARE video track, so the call shows it like anyone's share.
import { spawn } from 'node:child_process';
import { LocalVideoTrack, TrackPublishOptions, TrackSource, VideoBufferType, VideoFrame, VideoSource } from '@livekit/rtc-node';
import { openWork, workPage } from '../browsers.js';
import { CFG } from '../config.js';
import { log } from '../util.js';
import { onLeave, room } from './call.js';

let share = null;   // { room, ffmpeg, publication } while sharing
export const isSharing = () => !!share;

export async function setScreenShare(on) {
  if (on === isSharing()) return true;
  if (!on) { await stopSharing(); return true; }
  if (!room) throw new Error('not in a call');
  if (!workPage) await openWork(CFG.openUrl);   // give the shared screen something to show

  const { screenW: width, screenH: height, shareFps: fps } = CFG;
  const source = new VideoSource(width, height);
  const track = LocalVideoTrack.createVideoTrack('screen', source);
  const publication = await room.localParticipant.publishTrack(track, new TrackPublishOptions({
    source: TrackSource.SOURCE_SCREENSHARE,
    simulcast: false,
    videoEncoding: { maxBitrate: 3_000_000n, maxFramerate: fps },   // text stays readable
  }));

  // Raw I420 frames on stdout: width x height of luma, then two quarter-size chroma planes.
  const ffmpeg = spawn('ffmpeg', ['-loglevel', 'error', '-f', 'x11grab', '-framerate', String(fps),
    '-video_size', `${width}x${height}`, '-i', process.env.DISPLAY || ':99', '-pix_fmt', 'yuv420p', '-f', 'rawvideo', 'pipe:1']);
  const frameBytes = (width * height * 3) / 2;
  let buffered = Buffer.alloc(0);
  ffmpeg.stdout.on('data', (chunk) => {
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= frameBytes) {
      source.captureFrame(new VideoFrame(new Uint8Array(buffered.subarray(0, frameBytes)), width, height, VideoBufferType.I420));
      buffered = buffered.subarray(frameBytes);
    }
  });
  ffmpeg.stderr.on('data', (d) => log('[screen] ffmpeg:', String(d).trim().slice(0, 300)));
  ffmpeg.on('exit', (code) => { if (share?.ffmpeg === ffmpeg) { log('[screen] capture stopped, code', code); stopSharing(); } });

  share = { room, ffmpeg, publication };
  log(`[screen] sharing ${width}x${height} at ${fps} fps`);
  return true;
}

async function stopSharing() {
  const current = share;
  share = null;
  if (!current) return;
  current.ffmpeg.kill();
  if (current.publication?.sid) await current.room.localParticipant?.unpublishTrack(current.publication.sid).catch(() => {});
  log('[screen] stopped sharing');
}

onLeave(() => stopSharing());
