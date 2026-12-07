// Screen sharing: Chromium's own screencast of the headless browser page (CDP
// Page.startScreencast, JPEG frames) goes out as a SCREEN_SHARE video track. No display, no ffmpeg.
import jpeg from 'jpeg-js';
import { LocalVideoTrack, TrackPublishOptions, TrackSource, VideoBufferType, VideoFrame, VideoSource, type LocalTrackPublication } from '@livekit/rtc-node';
import type { CDPSession, Page } from 'playwright-core';
import { log } from './config.ts';
import { onLeave, room } from './call.ts';

let share: { cdp: CDPSession; publication: LocalTrackPublication; timer: NodeJS.Timeout } | null = null;
export const isSharing = (): boolean => !!share;

export async function setScreenShare(on: boolean, page: Page): Promise<void> {
  if (on === isSharing()) return;
  if (!on) return stop();
  if (!room) throw new Error('not in a call');
  const source = new VideoSource(1280, 720);
  const publication = await room.localParticipant!.publishTrack(LocalVideoTrack.createVideoTrack('screen', source),
    new TrackPublishOptions({ source: TrackSource.SOURCE_SCREENSHARE, simulcast: false }));
  const cdp = await page.context().newCDPSession(page);
  let last: VideoFrame | null = null;
  const send = (): void => { if (last) source.captureFrame(last); };
  cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    const { width, height, data: rgba } = jpeg.decode(Buffer.from(data, 'base64'), { useTArray: true, formatAsRGBA: true });
    last = new VideoFrame(rgba, width, height, VideoBufferType.RGBA);
    send();
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 80, maxWidth: 1280, maxHeight: 720 });
  // Frames only come when the page changes; repeat the last one so new viewers get a picture.
  share = { cdp, publication, timer: setInterval(send, 1000) };
  log('[screen] sharing');
}

async function stop(): Promise<void> {
  const current = share;
  share = null;
  if (!current) return;
  clearInterval(current.timer);
  await current.cdp.send('Page.stopScreencast').catch(() => {});
  if (current.publication.sid) await room?.localParticipant?.unpublishTrack(current.publication.sid).catch(() => {});
  log('[screen] stopped');
}

onLeave(() => { if (share) { clearInterval(share.timer); share = null; } });
