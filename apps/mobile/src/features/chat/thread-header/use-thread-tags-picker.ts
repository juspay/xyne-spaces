import { useRef, useState } from 'react';
import { Alert } from 'react-native';
import { useQuery as useRemoteQuery } from '@tanstack/react-query';
import {
  normalizeThreadTypeName,
  parseAppliedTags,
  visibleTags,
  type ThreadTypeEntry,
} from '@xyne/shared';

import { useAuth } from '@/src/contexts/AuthContext';
import { useQuery } from '@/src/hooks/useQuery';
import { useZero } from '@/src/hooks/useZero';
import { apiGet } from '@/src/services/apiClient';
import { awaitMutation } from '@/src/zero/awaitMutation';
import { mutators } from '@/src/zero/mutators';
import { queries } from '@/src/zero/queries';

import { applyThreadTagEdits } from './thread-tag-edits';

type Options = {
  channelId: string;
  threadId: string;
  canEdit: boolean;
  /** After a save (or a Save with nothing changed): put the picker away. */
  onDone: () => void;
};

type ThreadTagRow = { name: string; label: string; summary: string | undefined };

type ThreadTagsPicker = {
  search: string;
  setSearch: (search: string) => void;
  /** Every tag: the workspace's, then any custom ones applied or added. */
  rows: ThreadTagRow[];
  /** `rows` matching the search. */
  visibleRows: ThreadTagRow[];
  selected: ReadonlySet<string>;
  toggle: (name: string) => void;
  /** The search as a new tag's name, offered when no tag has it. */
  proposed: string;
  canCreate: boolean;
  /** Adds `proposed` and clears the search. */
  create: () => void;
  /** The thread is loaded, in this channel, and the user may edit it. */
  canEdit: boolean;
  saving: boolean;
  isThreadLoaded: boolean;
  isVocabularyPending: boolean;
  isVocabularyError: boolean;
  retryVocabulary: () => void;
  save: () => Promise<void>;
};

/**
 * The thread tags picker's vocabulary, edits and save, shared by the classic
 * sheet and the conversation's tray so both list, add and save tags the same way.
 */
export function useThreadTagsPicker({
  channelId,
  threadId,
  canEdit: canEditThread,
  onDone,
}: Options): ThreadTagsPicker {
  const zero = useZero();
  const { user } = useAuth();
  const [conversation, details] = useQuery(
    queries.getConversationById({ conversationId: threadId }),
  );
  const vocabulary = useRemoteQuery({
    queryKey: ['thread-type-vocabulary', user?.workspaceId],
    queryFn: async () =>
      (await apiGet<{ entries: ThreadTypeEntry[] }>('/thread-type-vocabulary')).entries,
    staleTime: 15 * 60 * 1000,
  });
  const [search, setSearch] = useState('');
  // Store edits, not a snapshot: unrelated tags arriving while the picker is open survive Save.
  const [edits, setEdits] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const applied = visibleTags(parseAppliedTags(conversation?.threadType)).map(tag => tag.name);
  const selected = new Set(applyThreadTagEdits(applied, edits));
  const entries = vocabulary.data ?? [];
  const knownNames = new Set(entries.map(entry => entry.name));
  const customNames = [...new Set([...applied, ...Object.keys(edits)])].filter(
    name => !knownNames.has(name),
  );
  const rows = [
    ...entries.map(entry => ({ name: entry.name, label: entry.label, summary: entry.summary })),
    ...customNames.map(name => ({ name, label: name, summary: undefined })),
  ];
  const visibleRows = rows.filter(row =>
    `${row.label} ${row.name}`.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const proposed = normalizeThreadTypeName(search).slice(0, 40);
  const canCreate =
    proposed.length > 0 && !rows.some(row => normalizeThreadTypeName(row.name) === proposed);
  const canEdit =
    canEditThread && conversation?.channelId === channelId && details.type === 'complete';
  const toggle = (name: string): void =>
    setEdits(current => ({ ...current, [name]: !selected.has(name) }));
  const create = (): void => {
    setEdits(current => ({ ...current, [proposed]: true }));
    setSearch('');
  };
  const save = async (): Promise<void> => {
    if (!canEdit || savingRef.current) return;
    if (!Object.keys(edits).length) {
      onDone();
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      await awaitMutation(
        zero.mutate(
          mutators.threadTag.setTypes({
            conversationId: threadId,
            types: [...selected],
            timestamp: Date.now(),
          }),
        ),
      );
      onDone();
    } catch (error) {
      Alert.alert(
        'Could not update thread tags',
        error instanceof Error ? error.message : 'Please try again.',
      );
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  return {
    search,
    setSearch,
    rows,
    visibleRows,
    selected,
    toggle,
    proposed,
    canCreate,
    create,
    canEdit,
    saving,
    isThreadLoaded: details.type === 'complete',
    isVocabularyPending: vocabulary.isPending,
    isVocabularyError: vocabulary.isError,
    retryVocabulary: () => void vocabulary.refetch(),
    save,
  };
}
