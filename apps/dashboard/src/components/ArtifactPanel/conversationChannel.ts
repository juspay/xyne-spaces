const CONVERSATION_SECTIONS = new Set(['dir', 'dm', 'bookmarks', 'drafts-sent', 'activity']);

const NON_CHANNEL_SEGMENTS: Readonly<Record<string, ReadonlySet<string>>> = {
  dir: new Set(['my-tickets', 'app', 'unreads', 'canvas']),
  dm: new Set(['compose']),
  activity: new Set(['ticket']),
};

const CONVERSATION_LIST_SEGMENTS: Readonly<Record<string, ReadonlySet<string>>> = {
  dir: new Set(['threads']),
};

export const GLOBAL_ARTIFACT_SCOPE = 'global';

export const getConversationChannelId = (pathname: string): string | null => {
  const segments = pathname.split('/').filter(Boolean);
  const chatIndex = segments.indexOf('chat');
  if (chatIndex === -1) return null;
  const section = segments[chatIndex + 1];
  if (!section || !CONVERSATION_SECTIONS.has(section)) return null;
  const listSegment = segments[chatIndex + 2];
  const channelIndex =
    listSegment && CONVERSATION_LIST_SEGMENTS[section]?.has(listSegment)
      ? chatIndex + 3
      : chatIndex + 2;
  const channelId = segments[channelIndex];
  if (!channelId || NON_CHANNEL_SEGMENTS[section]?.has(channelId)) return null;
  return channelId;
};

export const getArtifactScope = (pathname: string): string => {
  const channelId = getConversationChannelId(pathname);
  return channelId ? `channel:${channelId}` : GLOBAL_ARTIFACT_SCOPE;
};
