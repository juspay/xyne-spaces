import { useEffect, useMemo, useRef } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { getChannelById } from '@/src/hooks/useChannels';
import {
  isDeskActivityChannel,
  openDeskRoute,
} from '@/src/features/xyne-desks/navigation/openDeskRoute';
import { TICKET_ROUTE } from '@/src/notifications/config';

import { firstParam } from '../intent/openIntentSchema';
import { useLocalChannel } from '../local/directory/useDirectory';
import { recordFromSearchParams } from './searchParams';
import { useOpenIntent } from './useOpenIntent';
import { useRememberLastOpenChannel } from './useRememberLastOpenChannel';
import { useResolveLocation } from './useResolveLocation';

/**
 * Parse + resolve. Ticket redirect happens from the resolved surface before
 * the conversation mounts — never after rows are painted.
 */
export const useThreadSurfaceGate = (): {
  parsed: ReturnType<typeof useOpenIntent>;
  location: ReturnType<typeof useResolveLocation>;
  channelId: string;
  threadId: string;
  isTranscript: boolean;
  isResolverHost: boolean;
} => {
  const router = useRouter();
  const params = useLocalSearchParams();
  const raw = useMemo(() => recordFromSearchParams(params), [params]);
  const parsed = useOpenIntent(raw);
  const location = useResolveLocation(parsed.ok ? parsed.value : null);
  const channelId = firstParam(params['channelId']);
  const threadId = firstParam(params['threadId']);
  const isTranscript = firstParam(params['isTranscript']) === 'true';
  const redirected = useRef<string | null>(null);
  const messageId = firstParam(params['messageId']);
  const from = firstParam(params['from']);
  const source = firstParam(params['source'] || params['from']);
  const createdAt = firstParam(params['createdAt']);
  const ticketId =
    location?.ok && location.value.surface.kind === 'ticket-thread'
      ? location.value.surface.ticketId
      : null;
  // V3 resolves in place, so a deeplink host has no resolver to wait for once it is going to the ticket.
  const isResolverHost = firstParam(params['resolving']) === '1' && !ticketId;
  const openKey = `${channelId}:${threadId}:${messageId}:${ticketId ?? ''}`;
  useRememberLastOpenChannel(channelId);
  // SQLite first: on a cold start the app store may not hold the channel yet.
  const channelType = useLocalChannel(channelId)?.type ?? getChannelById(channelId)?.type;

  useEffect(() => {
    if (!ticketId || redirected.current === openKey) {
      return;
    }
    redirected.current = openKey;
    if (isDeskActivityChannel(channelType)) {
      openDeskRoute(
        {
          channelId,
          ticketId,
          tab: 'messages',
          ...(threadId ? { conversationId: threadId } : {}),
          ...(messageId ? { messageId } : {}),
        },
        'replace',
      );
      return;
    }
    const jumpFromReplies = from === 'channel_thread';
    router.replace({
      pathname: TICKET_ROUTE,
      params: {
        ticketId,
        selectedTab: 'thread',
        channelId,
        threadId,
        ...(messageId && !jumpFromReplies ? { messageId } : {}),
        ...(from ? { from } : {}),
        ...(source ? { source } : {}),
        ...(createdAt && Number(createdAt) > 0 ? { createdAt } : {}),
      },
    });
  }, [
    channelId,
    channelType,
    createdAt,
    from,
    messageId,
    openKey,
    router,
    source,
    threadId,
    ticketId,
  ]);

  return { parsed, location, channelId, threadId, isTranscript, isResolverHost };
};
