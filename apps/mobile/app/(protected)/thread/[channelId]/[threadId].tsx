/**
 * The thread at the app's root, pushed over whatever screen shows: where a
 * parked thread's bubble opens it, so leaving lands back there. Only the
 * redesigned thread opens here; the fallbacks keep a stale link working if
 * the flag is off.
 */
export { default } from '../../chat/[channelId]/[threadId]';
