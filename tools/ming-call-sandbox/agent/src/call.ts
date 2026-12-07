// Ming in the call: a LiveKit participant whose identity starts with agent-voice-, joined with a
// token the backend mints when someone adds Ming (no Xyne account).
import { Room, RoomEvent, type RemoteParticipant } from '@livekit/rtc-node';
import { log } from './config.ts';

export let room: Room | null = null;   // live binding: the connected Room, or null

const joinHooks: ((r: Room) => unknown)[] = [], leaveHooks: (() => void)[] = [];
export const onJoin = (fn: (r: Room) => unknown): void => { joinHooks.push(fn); };
export const onLeave = (fn: () => void): void => { leaveHooks.push(fn); };
const isPerson = (p: RemoteParticipant): boolean => !p.identity.startsWith('agent-');

// An agent keeps a room alive, so leave once nobody is there (or nobody came).
function leaveIfAlone(r: Room, afterMs: number): void {
  setTimeout(() => {
    if (room === r && ![...r.remoteParticipants.values()].some(isPerson)) void leaveCall();
  }, afterMs);
}

export async function joinCall({ url, token }: { url: string; token: string }): Promise<boolean> {
  if (room) return false;
  const next = new Room();
  next.on(RoomEvent.Disconnected, () => { if (room === next) void leaveCall(); });
  next.on(RoomEvent.ParticipantDisconnected, () => leaveIfAlone(next, 15000));
  await next.connect(url, token, { autoSubscribe: false, dynacast: true });
  room = next;
  log('[call] joined', next.name, 'as', next.localParticipant?.identity);
  leaveIfAlone(next, 120000);   // Ming joins as the call starts, before anyone may have arrived
  for (const fn of joinHooks) await fn(next);
  return true;
}

export async function leaveCall(): Promise<void> {
  const current = room;
  if (!current) return;
  room = null;
  for (const fn of leaveHooks) fn();
  await current.disconnect().catch(() => {});
  log('[call] left');
}
