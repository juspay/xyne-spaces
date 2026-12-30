import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  CALL_AUDIT_QUERY_KEYS,
  getRecordingFile,
  type AuditedCallDetails,
} from '@/services/clients/callAuditApi';

/**
 * `none`: a desk call whose recording is gone. `deleted`: an uploaded recording that was deleted.
 * `loading`, `failed`: an uploaded recording's file is read before it plays.
 */
export type CallRecording =
  | { state: 'ready'; url: string; isUpload: boolean }
  | { state: 'none' }
  | { state: 'deleted' }
  | { state: 'loading' }
  | { state: 'failed' };

/**
 * Where a call's recording plays from. A desk call's is at the phone provider. An uploaded one is read
 * through the API, as only the person who uploaded it may have it, and played from memory.
 */
export function useCallRecording(
  call: AuditedCallDetails | undefined,
): CallRecording & { retry: () => void } {
  const upload = call?.recording && !call.recording.deleted ? call.recording : null;
  const uploadId = upload?.id ?? '';
  const contentType = upload?.contentType ?? '';
  const file = useQuery({
    queryKey: CALL_AUDIT_QUERY_KEYS.recordingFile(uploadId),
    queryFn: () => getRecordingFile(uploadId),
    enabled: !!uploadId,
    // The file of a recording never changes.
    staleTime: Infinity,
  });
  const [fileUrl, setFileUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!file.data) return undefined;
    // Typed by what the recording is: the download itself can come as plain bytes.
    const url = URL.createObjectURL(new Blob([file.data], { type: contentType }));
    setFileUrl(url);
    return (): void => {
      URL.revokeObjectURL(url);
      setFileUrl(null);
    };
  }, [file.data, contentType]);

  const retry = (): void => void file.refetch();
  if (call?.recording?.deleted) return { state: 'deleted', retry };
  if (upload) {
    if (fileUrl) return { state: 'ready', url: fileUrl, isUpload: true, retry };
    return { state: file.isError ? 'failed' : 'loading', retry };
  }
  return call?.recordingUrl
    ? { state: 'ready', url: call.recordingUrl, isUpload: false, retry }
    : { state: 'none', retry };
}
