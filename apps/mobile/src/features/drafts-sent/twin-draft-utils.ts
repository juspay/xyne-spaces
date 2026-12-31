import { stripDraftHtml, truncatePreview, type DraftMessageRow } from './drafts-sent-utils';

export type TwinDraftAction = 'react' | 'reply' | 'react_and_reply';

export type TwinDestinationKind =
  'origin_thread' | 'origin_channel' | 'channel' | 'thread' | 'dm_sender' | 'dm' | string;

/**
 * Owner-facing twin proposal parsed from `draft_messages.metadata`
 * (origin === 'twin'). `id` is always the Zero row id used for approve/decline.
 */
export type TwinReplyDraftView = {
  id: string;
  channelId: string;
  conversationId: string;
  action: TwinDraftAction;
  message?: string;
  emoji?: string;
  reasoning?: string;
  clawCitations?: Array<{ toolCallId: string; citations: unknown[] }>;
  clawCitationIcons?: Record<string, string>;
  destinationKind: TwinDestinationKind;
  destinationChannelId?: string;
  destinationUserId?: string;
  destinationReason?: string;
  sourceMessageId?: string;
  senderId?: string;
  senderName?: string;
  agentSlug?: string;
  sessionId?: string;
  createdAt: number;
};

type TwinMetadata = Partial<Omit<TwinReplyDraftView, 'id' | 'channelId' | 'createdAt'>> & {
  createdAt?: number;
  conversationId?: string;
  destinationConversationId?: string;
};

const TWIN_ACTIONS = new Set<string>(['react', 'reply', 'react_and_reply']);

export const isTwinDraftRow = (row: { origin?: string | null }): boolean => row.origin === 'twin';

export const partitionUserDrafts = (
  rows: readonly DraftMessageRow[],
): { userDrafts: DraftMessageRow[]; twinDraftRows: DraftMessageRow[] } => {
  const userDrafts: DraftMessageRow[] = [];
  const twinDraftRows: DraftMessageRow[] = [];
  for (const row of rows) {
    if (isTwinDraftRow(row)) twinDraftRows.push(row);
    else userDrafts.push(row);
  }
  return { userDrafts, twinDraftRows };
};

const parseMetadata = (raw: unknown): TwinMetadata | null => {
  if (raw == null) return null;
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed as TwinMetadata;
      return null;
    } catch {
      return null;
    }
  }
  if (typeof raw === 'object') return raw as TwinMetadata;
  return null;
};

/** The backend (`targetOf` in twinReplyDelivery.ts) sends to the source chat when an id is missing. */
const destinationKindOf = (meta: TwinMetadata): TwinDestinationKind => {
  const {
    destinationKind = 'origin_thread',
    destinationChannelId,
    destinationConversationId,
  } = meta;
  if (destinationKind === 'channel' && !destinationChannelId) return 'origin_channel';
  if (destinationKind === 'thread' && !(destinationChannelId && destinationConversationId)) {
    return 'origin_thread';
  }
  return destinationKind;
};

export const rowToTwinReplyDraftView = (row: DraftMessageRow): TwinReplyDraftView | null => {
  if (!isTwinDraftRow(row)) return null;
  const meta = parseMetadata(row.metadata);
  if (!meta) return null;

  const conversationId = row.conversationId ?? meta.conversationId;
  if (!conversationId) return null;

  const action = TWIN_ACTIONS.has(String(meta.action)) ? (meta.action as TwinDraftAction) : 'reply';

  const sourceMessageId =
    typeof meta.sourceMessageId === 'string' && meta.sourceMessageId.trim().length > 0
      ? meta.sourceMessageId.trim()
      : typeof (row as { messageId?: unknown }).messageId === 'string' &&
          (row as { messageId: string }).messageId.trim().length > 0
        ? (row as { messageId: string }).messageId.trim()
        : undefined;

  return {
    id: row.id,
    channelId: row.channelId,
    conversationId,
    action,
    ...(meta.message !== undefined ? { message: meta.message } : {}),
    ...(meta.emoji !== undefined ? { emoji: meta.emoji } : {}),
    ...(meta.reasoning !== undefined ? { reasoning: meta.reasoning } : {}),
    ...(meta.clawCitations !== undefined ? { clawCitations: meta.clawCitations } : {}),
    ...(meta.clawCitationIcons !== undefined ? { clawCitationIcons: meta.clawCitationIcons } : {}),
    destinationKind: destinationKindOf(meta),
    ...(meta.destinationChannelId !== undefined
      ? { destinationChannelId: meta.destinationChannelId }
      : {}),
    ...(meta.destinationUserId !== undefined ? { destinationUserId: meta.destinationUserId } : {}),
    ...(meta.destinationReason !== undefined ? { destinationReason: meta.destinationReason } : {}),
    ...(sourceMessageId !== undefined ? { sourceMessageId } : {}),
    ...(meta.senderId !== undefined ? { senderId: meta.senderId } : {}),
    ...(meta.senderName !== undefined ? { senderName: meta.senderName } : {}),
    ...(meta.agentSlug !== undefined ? { agentSlug: meta.agentSlug } : {}),
    ...(meta.sessionId !== undefined ? { sessionId: meta.sessionId } : {}),
    createdAt: typeof meta.createdAt === 'number' ? meta.createdAt : row.createdAt,
  };
};

export const twinDraftPreview = (view: TwinReplyDraftView, contentFallback = ''): string => {
  if (view.action === 'react') {
    return view.emoji ? `Reacts ${view.emoji}` : 'Twin reaction';
  }
  const fromMeta = stripDraftHtml(view.message ?? '');
  if (fromMeta.length > 0) return truncatePreview(fromMeta);
  const fromContent = stripDraftHtml(contentFallback);
  if (fromContent.length > 0) return truncatePreview(fromContent);
  return '(no message)';
};

export const compareTwinDrafts = (a: TwinReplyDraftView, b: TwinReplyDraftView): number => {
  const created = b.createdAt - a.createdAt;
  if (created !== 0) return created;
  return b.id.localeCompare(a.id);
};

export const listTwinDraftViews = (rows: readonly DraftMessageRow[]): TwinReplyDraftView[] =>
  rows
    .map(rowToTwinReplyDraftView)
    .filter((view): view is TwinReplyDraftView => view !== null)
    .sort(compareTwinDrafts);

type Named = { id: string; name?: string };

/**
 * The channel or person the reply goes to, looked up by the id the server sends to. The
 * draft's own names are the agent's words and can name another place.
 */
export const twinDestinationName = (
  view: TwinReplyDraftView,
  places: {
    users: readonly Named[];
    allChannels: readonly (Named & { scopeType: string })[];
    visibleChannels: readonly (Named & { scopeType: string })[];
  },
): string | undefined => {
  if (view.destinationKind === 'dm' || view.destinationKind === 'dm_sender') {
    const id = view.destinationKind === 'dm' ? view.destinationUserId : view.senderId;
    return places.users.find(user => user.id === id)?.name;
  }
  if (!view.destinationChannelId) return undefined;
  const isDestination = (channel: Named): boolean => channel.id === view.destinationChannelId;
  const channel =
    places.allChannels.find(isDestination) ?? places.visibleChannels.find(isDestination);
  return channel?.scopeType === 'DEFAULT' ? `#${channel.name}` : undefined;
};

/**
 * Where approving the draft sends its reply. `source` names the draft's own chat, for
 * places outside it; `destination` is its `twinDestinationName`; `isSent` words the label as done.
 * A reaction sent with the reply comes first, where a long label is not cut.
 */
export const formatTwinDestinationLabel = (
  view: TwinReplyDraftView,
  options: { source?: string; destination?: string | undefined; isSent?: boolean } = {},
): string => {
  const { source, destination, isSent = false } = options;
  if (view.action === 'react_and_reply' && view.emoji) {
    const replyLabel = formatTwinDestinationLabel({ ...view, action: 'reply' }, options);
    return `${isSent ? 'Reacted' : 'React'} ${view.emoji} · ${replyLabel}`;
  }
  const [post, send, reply] = isSent ? ['Posted', 'Sent', 'Replied'] : ['Post', 'Send', 'Reply'];
  switch (view.destinationKind) {
    case 'origin_channel':
      return `${post} to ${source ?? 'this channel'}`;
    case 'channel':
      return `${post} to ${destination ?? 'another chat'}`;
    case 'thread':
      return `${post} to a thread in ${destination ?? 'another chat'}`;
    case 'dm_sender':
      return `${send} as DM to ${destination ?? 'the sender'}`;
    case 'dm':
      return `${send} as DM to ${destination ?? 'someone else'}`;
    case 'origin_thread':
    default:
      return `${reply} in ${source ?? 'this thread'}`;
  }
};
