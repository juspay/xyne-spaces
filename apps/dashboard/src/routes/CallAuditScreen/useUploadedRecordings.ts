import { useState } from 'react';
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
  type InfiniteData,
  type UseMutationResult,
} from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  CALL_AUDIT_QUERY_KEYS,
  deleteRecording,
  listDeskRecordings,
  type DeskRecording,
  type DeskRecordings,
  type UploadedRecording,
  type UploadLimits,
} from '@/services/clients/callAuditApi';
import { getApiErrorMessage } from '@/utils/apiError';
import { failedWith } from './callAudit.utils';
import { isPicked } from './recordings.utils';

type Pages = InfiniteData<DeskRecordings, string | null>;

export interface UploadedRecordings {
  /** The desk's recordings so far loaded, newest first. Undefined until the first of them are here. */
  recordings: DeskRecording[] | undefined;
  /** What can be uploaded. Undefined until the list is here. */
  limits: UploadLimits | undefined;
  isLoadingError: boolean;
  refetch: () => void;
  hasOlder: boolean;
  isLoadingOlder: boolean;
  loadOlder: () => void;
  /** Those that go into the next audit. */
  pickedIds: string[];
  isPicked: (recording: DeskRecording) => boolean;
  toggle: (recordingId: string) => void;
  /** Picks all that are loaded, or none of them. */
  pickAll: (picked: boolean) => void;
  /** Puts a new upload on top of its desk's list. */
  addUploaded: (deskId: string, recording: UploadedRecording) => void;
  remove: UseMutationResult<void, unknown, DeskRecording>;
}

/** The recordings uploaded for a desk, and which of them the next audit takes. Empty `deskId`: none. */
export function useUploadedRecordings(deskId: string): UploadedRecordings {
  const queryClient = useQueryClient();
  const [flippedIds, setFlippedIds] = useState<ReadonlySet<string>>(new Set());
  const { data, ...list } = useInfiniteQuery({
    queryKey: CALL_AUDIT_QUERY_KEYS.deskRecordings(deskId),
    queryFn: ({ pageParam }) => listDeskRecordings(deskId, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.nextCursor,
    enabled: !!deskId,
    // Other managers of the desk add and delete too: read them again on every visit.
    staleTime: 0,
  });
  const recordings = data?.pages.flatMap(page => page.recordings);

  const changeList = (
    ofDeskId: string,
    change: (recordings: DeskRecording[], pageIndex: number) => DeskRecording[],
  ): void => {
    queryClient.setQueryData<Pages>(
      CALL_AUDIT_QUERY_KEYS.deskRecordings(ofDeskId),
      current =>
        current && {
          ...current,
          pages: current.pages.map((page, index) => ({
            ...page,
            recordings: change(page.recordings, index),
          })),
        },
    );
  };

  const remove = useMutation({
    mutationFn: ({ id }: DeskRecording) => deleteRecording(id),
    onSuccess: (_done, { id }) => changeList(deskId, page => page.filter(one => one.id !== id)),
    onError: (error: unknown) => {
      // Another manager deleted it meanwhile: the list is read again, and no longer has it.
      if (failedWith(error, 404)) void list.refetch();
      else toast.error(getApiErrorMessage(error, 'Could not delete the recording'));
    },
  });

  return {
    recordings,
    limits: data?.pages[0]?.accepts,
    isLoadingError: list.isLoadingError,
    refetch: () => void list.refetch(),
    hasOlder: list.hasNextPage,
    isLoadingOlder: list.isFetchingNextPage,
    loadOlder: () => void list.fetchNextPage(),
    pickedIds: (recordings ?? []).filter(one => isPicked(one, flippedIds)).map(({ id }) => id),
    isPicked: recording => isPicked(recording, flippedIds),
    toggle: recordingId =>
      setFlippedIds(current => {
        const next = new Set(current);
        if (!next.delete(recordingId)) next.add(recordingId);
        return next;
      }),
    pickAll: picked =>
      setFlippedIds(
        new Set(
          (recordings ?? []).filter(one => isPicked(one, new Set()) !== picked).map(({ id }) => id),
        ),
      ),
    addUploaded: (ofDeskId, recording) =>
      changeList(ofDeskId, (page, index) =>
        index === 0 ? [{ ...recording, auditCount: 0 }, ...page] : page,
      ),
    remove,
  };
}
