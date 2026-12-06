// The call whiteboard's LiveKit data messages (topic "call-whiteboard"; the dashboard side is
// apps/dashboard/src/components/Call/CallWhiteboard/CallWhiteboardSync.tsx). Tracks whether the
// board is open and which page is showing, and sends messages as Ming.
import { RoomEvent } from '@livekit/rtc-node';
import { CFG } from '../config.js';
import { log } from '../util.js';
import { onJoin, room } from './call.js';

const TOPIC = 'call-whiteboard';
const DEFAULT_PAGE_ID = 'whiteboard-page-1';   // the page every board starts with (callWhiteboardStore.ts)

export const board = { isOpen: false, activePageId: DEFAULT_PAGE_ID };

// Receivers drop messages whose participantIdentity isn't the sender's, so it is always Ming's.
export function sendWhiteboard(message) {
  if (!room) throw new Error('not in a call');
  const body = JSON.stringify({ ...message, participantIdentity: CFG.identity, timestamp: Date.now() });
  return room.localParticipant.publishData(new TextEncoder().encode(body), { reliable: true, topic: TOPIC });
}

onJoin((r) => {
  board.isOpen = false;
  board.activePageId = DEFAULT_PAGE_ID;
  r.on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
    if (topic !== TOPIC || !participant) return;
    let m;
    try { m = JSON.parse(new TextDecoder().decode(payload)); } catch { return; }
    switch (m.type) {
      case 'WHITEBOARD_VISIBILITY': board.isOpen = !!m.isOpen; break;
      case 'WHITEBOARD_PAGE_CREATE': board.activePageId = m.activePageId || m.page?.id || board.activePageId; break;
      case 'WHITEBOARD_PAGE_SELECT': board.activePageId = m.pageId; break;
      case 'WHITEBOARD_PAGE_DELETE': if (board.activePageId === m.pageId) board.activePageId = m.nextActivePageId; break;
      case 'WHITEBOARD_SYNC_STATE': board.isOpen = !!m.isOpen; board.activePageId = m.activePageId || board.activePageId; break;
    }
  });
  // Whoever is in the call answers with the board's state (open or not, current page). Sent after a
  // moment: the others drop data from a participant they haven't seen join yet.
  setTimeout(() => {
    if (room === r) sendWhiteboard({ type: 'WHITEBOARD_SYNC_REQUEST' }).catch((e) => log('[whiteboard] sync request:', e.message));
  }, 1500);
});
