import {
  FileText,
  Hash,
  MessageSquare,
  Ticket,
  UserRound,
  type LucideIcon,
} from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { MessageType } from '@xyne/shared';
import { v4 as uuidv4 } from 'uuid';

import {
  useChannelsSearch,
  usePeopleSearch,
} from '@/src/features/global-search/hooks/use-directory-search';
import { useSearchResults } from '@/src/features/global-search/hooks/use-search-results';
import { buildSearchRequest } from '@/src/features/global-search/utils/search-request';
import { useZero } from '@/src/hooks/useZero';
import { awaitMutation } from '@/src/zero/awaitMutation';
import { mutators } from '@/src/zero/mutators';

import {
  buildThreadContextMessage,
  contextItemFromResult,
  type ThreadContextItem,
} from './thread-context';

type ThreadContextCategory = 'channels' | 'people' | 'messages' | 'tickets' | 'files';
export const threadContextCategoryLabels: Record<ThreadContextCategory, string> = {
  channels: 'Channels',
  people: 'People',
  messages: 'Messages',
  tickets: 'Tickets',
  files: 'Files',
};
export const threadContextCategories: ThreadContextCategory[] = [
  'channels',
  'people',
  'messages',
  'tickets',
  'files',
];

/** The picture for a context row, by what it points at. */
export function threadContextItemIcon(type: ThreadContextItem['type']): LucideIcon {
  return type === 'channel'
    ? Hash
    : type === 'user'
      ? UserRound
      : type === 'ticket'
        ? Ticket
        : type === 'attachment'
          ? FileText
          : MessageSquare;
}

type Options = {
  threadId: string;
  canEdit: boolean;
  /** After the context is posted: put the picker away. */
  onDone: () => void;
};

type ThreadContextPicker = {
  tab: ThreadContextCategory;
  setTab: (tab: ThreadContextCategory) => void;
  query: string;
  setQuery: (query: string) => void;
  rows: ThreadContextItem[];
  /** Kept across categories. */
  selected: ThreadContextItem[];
  isSelected: (id: string) => boolean;
  /** Ignored while sending. */
  toggle: (item: ThreadContextItem) => void;
  remove: (id: string) => void;
  clear: () => void;
  sending: boolean;
  /** The thread can take a context message. */
  canSend: boolean;
  /** Messages, tickets and files search the server; channels and people are local. */
  searchStatus: ReturnType<typeof useSearchResults>['status'];
  retrySearch: () => void;
  send: () => Promise<void>;
};

/**
 * The thread context picker's search, selection and send, shared by the
 * classic sheet and the conversation's tray so both find, post and fail the
 * same way.
 */
export function useThreadContextPicker({
  threadId,
  canEdit,
  onDone,
}: Options): ThreadContextPicker {
  const zero = useZero();
  const [tab, setTab] = useState<ThreadContextCategory>('channels');
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [selected, setSelected] = useState<ThreadContextItem[]>([]);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query), 250);
    return (): void => clearTimeout(timer);
  }, [query]);
  const channels = useChannelsSearch(tab === 'channels' ? query : null);
  const people = usePeopleSearch(tab === 'people' ? query : null);
  const remote = useSearchResults(
    tab === 'channels' || tab === 'people'
      ? null
      : buildSearchRequest({
          tab,
          query: debounced,
          chips: [],
          onlyMyChannels: false,
          includeBotMessages: false,
          exactMatch: false,
          scope: null,
        }),
  );
  const local = tab === 'channels' ? channels : people;
  const rows = useMemo(
    () =>
      tab === 'channels' || tab === 'people'
        ? local.flatMap(item => {
            const value = contextItemFromResult({
              id: item.id,
              type: tab === 'channels' ? 'channel' : 'user',
              title: tab === 'people' ? (item.name ?? item.title) : item.title,
              subtitle: '',
              metadata: {},
              relevanceScore: 0,
            });
            return value ? [value] : [];
          })
        : remote.data.flatMap(result => {
            const value = contextItemFromResult(result);
            return value ? [value] : [];
          }),
    [tab, local, remote.data],
  );
  const canSend = canEdit && !!threadId;
  const isSelected = useCallback(
    (id: string): boolean => selected.some(value => value.id === id),
    [selected],
  );
  const toggle = useCallback(
    (item: ThreadContextItem): void => {
      if (sending) return;
      const checked = selected.some(value => value.id === item.id);
      setSelected(current =>
        checked ? current.filter(value => value.id !== item.id) : [...current, item],
      );
    },
    [selected, sending],
  );
  const remove = useCallback(
    (id: string): void => setSelected(current => current.filter(value => value.id !== id)),
    [],
  );
  const clear = useCallback((): void => setSelected([]), []);
  const send = async (): Promise<void> => {
    if (!canSend || !selected.length || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    try {
      await awaitMutation(
        zero.mutate(
          mutators.messages.send({
            conversationId: threadId,
            content: buildThreadContextMessage(selected),
            type: MessageType.USER,
            showInChannel: false,
            timestamp: Date.now(),
            messageId: uuidv4(),
            attachmentIds: [],
          }),
        ),
      );
      onDone();
    } catch (error) {
      Alert.alert(
        'Could not add context',
        error instanceof Error ? error.message : 'Please try again.',
      );
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };
  return {
    tab,
    setTab,
    query,
    setQuery,
    rows,
    selected,
    isSelected,
    toggle,
    remove,
    clear,
    sending,
    canSend,
    searchStatus: remote.status,
    retrySearch: remote.retry,
    send,
  };
}
