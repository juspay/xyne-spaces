const CONVERSATION_SECTIONS = new Set(['dir', 'dm', 'bookmarks', 'drafts-sent', 'activity']);

const NON_CHANNEL_SEGMENTS: Readonly<Record<string, ReadonlySet<string>>> = {
  dir: new Set(['my-tickets', 'app']),
  dm: new Set(['compose']),
  activity: new Set(['ticket']),
};

const NON_THREAD_SEGMENTS = new Set(['profile', 'group', 'tickets', 'canvas']);

export const GLOBAL_ARTIFACT_SCOPE = 'global';

interface ConversationRoute {
  channelId: string;
  conversationId: string | null;
}

const parseConversationRoute = (pathname: string): ConversationRoute | null => {
  const segments = pathname.split('/').filter(Boolean);
  const chatIndex = segments.indexOf('chat');
  if (chatIndex === -1) return null;
  const section = segments[chatIndex + 1];
  const channelId = segments[chatIndex + 2];
  if (!section || !channelId || !CONVERSATION_SECTIONS.has(section)) return null;
  if (NON_CHANNEL_SEGMENTS[section]?.has(channelId)) return null;
  const next = segments[chatIndex + 3];
  return { channelId, conversationId: next && !NON_THREAD_SEGMENTS.has(next) ? next : null };
};

export const getConversationChannelId = (pathname: string): string | null =>
  parseConversationRoute(pathname)?.channelId ?? null;

export const getArtifactScope = (pathname: string): string => {
  const route = parseConversationRoute(pathname);
  if (!route) return GLOBAL_ARTIFACT_SCOPE;
  return route.conversationId ? `thread:${route.conversationId}` : `channel:${route.channelId}`;
};
