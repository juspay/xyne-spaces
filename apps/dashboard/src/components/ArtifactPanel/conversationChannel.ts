const NON_CHANNEL_SEGMENTS: Readonly<Record<string, ReadonlySet<string>>> = {
  dir: new Set(['my-tickets', 'app']),
  dm: new Set(['compose']),
};

export const getConversationChannelId = (pathname: string): string | null => {
  const segments = pathname.split('/').filter(Boolean);
  const chatIndex = segments.indexOf('chat');
  if (chatIndex === -1) return null;
  const section = segments[chatIndex + 1];
  const candidate = segments[chatIndex + 2];
  if (!section || !candidate) return null;
  const reserved = NON_CHANNEL_SEGMENTS[section];
  if (!reserved || reserved.has(candidate)) return null;
  return candidate;
};
