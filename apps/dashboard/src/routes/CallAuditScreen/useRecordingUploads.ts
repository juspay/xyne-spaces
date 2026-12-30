import { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import {
  uploadRecording,
  type UploadedRecording,
  type UploadLimits,
} from '@/services/clients/callAuditApi';
import { getApiErrorMessage } from '@/utils/apiError';
import { failedWith } from './callAudit.utils';
import { tooLarge, uploadProblem } from './recordings.utils';

/** Files sent at once. The rest wait their turn. */
const AT_ONCE = 3;

export interface RecordingUpload {
  key: string;
  file: File;
  /** `held`: not checked yet, for what can be uploaded is not known so far. */
  status: 'held' | 'waiting' | 'uploading' | 'failed';
  /** How much of it is sent, 0 to 1. */
  sent: number;
  /** Why it failed, in words for the user. */
  error: string | null;
  /** Whether sending it again could work. Not when the file itself was refused. */
  canRetry: boolean;
}

export interface RecordingUploads {
  /** The files on their way, and those that failed. An uploaded one leaves the list. */
  uploads: RecordingUpload[];
  isUploading: boolean;
  add: (files: File[]) => void;
  retry: (key: string) => void;
  /** Stops an upload, or takes a failed one off the list. */
  remove: (key: string) => void;
}

let lastKey = 0;

/**
 * Uploads recordings, a few at a time. Those on their way go on when the page is left: `onUploaded`
 * is told of each.
 */
export function useRecordingUploads(
  limits: UploadLimits | undefined,
  onUploaded: (recording: UploadedRecording) => void,
): RecordingUploads {
  const [uploads, setUploads] = useState<RecordingUpload[]>([]);
  const stops = useRef(new Map<string, AbortController>());
  const onUploadedRef = useRef(onUploaded);
  useEffect(() => {
    onUploadedRef.current = onUploaded;
  });

  // Checks the held files as soon as it is known what can be uploaded.
  useEffect(() => {
    if (!limits || !uploads.some(one => one.status === 'held')) return;
    setUploads(current =>
      current.map(one => {
        if (one.status !== 'held') return one;
        const error = uploadProblem(one.file, limits);
        return { ...one, status: error ? 'failed' : 'waiting', error };
      }),
    );
  }, [uploads, limits]);

  // Starts the next waiting files whenever fewer than AT_ONCE are on their way.
  useEffect(() => {
    if (!limits) return;
    const change = (key: string, next: Partial<RecordingUpload>): void =>
      setUploads(current => current.map(one => (one.key === key ? { ...one, ...next } : one)));
    const free = AT_ONCE - uploads.filter(one => one.status === 'uploading').length;
    const next = uploads
      .filter(one => one.status === 'waiting' && !stops.current.has(one.key))
      .slice(0, Math.max(free, 0));

    for (const { key, file } of next) {
      const stop = new AbortController();
      stops.current.set(key, stop);
      change(key, { status: 'uploading' });
      uploadRecording(file, {
        signal: stop.signal,
        onProgress: sent => change(key, { sent }),
      })
        .then(recording => {
          onUploadedRef.current(recording);
          setUploads(current => current.filter(one => one.key !== key));
        })
        .catch((error: unknown) => {
          if (axios.isCancel(error)) return;
          const isTooLarge = failedWith(error, 413);
          const wasRefused = isTooLarge || failedWith(error, 400) || failedWith(error, 403);
          const refusal = isTooLarge
            ? tooLarge(limits)
            : getApiErrorMessage(error, 'This file was refused');
          change(key, {
            status: 'failed',
            canRetry: !wasRefused,
            error: wasRefused ? refusal : 'Could not be uploaded. Check your connection.',
          });
        })
        .finally(() => stops.current.delete(key));
    }
  }, [uploads, limits]);

  return {
    uploads,
    isUploading: uploads.some(one => one.status !== 'failed'),
    add: (files): void => {
      const added = files.map((file): RecordingUpload => {
        lastKey += 1;
        return {
          key: `upload-${lastKey}`,
          file,
          status: 'held',
          sent: 0,
          error: null,
          canRetry: false,
        };
      });
      setUploads(current => [...current, ...added]);
    },
    retry: key =>
      setUploads(current =>
        current.map(one =>
          one.key === key ? { ...one, status: 'waiting', sent: 0, error: null } : one,
        ),
      ),
    remove: (key): void => {
      stops.current.get(key)?.abort();
      setUploads(current => current.filter(one => one.key !== key));
    },
  };
}
