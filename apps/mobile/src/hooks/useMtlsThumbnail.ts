/**
 * useMtlsThumbnail Hook for Lotus
 *
 * Loads video thumbnails using mTLS authentication by streaming bytes to disk.
 * Used for video preview images before the user clicks to play.
 */

import { useCallback, useEffect, useState } from 'react';

import { API_BASE_URL } from '@/src/config';
import { chatOpenProfiler } from '@/src/features/chat/chatOpenProfiler';
import {
  cacheMtlsRemoteFile,
  discardCachedFile,
  isAttachmentNotReadyError,
} from '@/src/utils/mtlsDiskCache';
import { buildAttachmentResourceUrl, isValidAttachmentId } from '@/src/hooks/attachmentCachePolicy';
import {
  AttachmentSessionUnavailableError,
  pictureCacheFile,
} from '@/src/hooks/useMtlsAttachmentFile';
import { getAuthSessionGeneration } from '@/src/services/authSessionLifecycle';

interface UseMtlsThumbnailResult {
  uri: string | null;
  isLoading: boolean;
  error: Error | null;
  refetch: () => void;
}

type UseMtlsThumbnailOptions = {
  enabled?: boolean;
};

// By file path, so one member or workspace never joins another's request.
const inflightRequests = new Map<string, Promise<string>>();
const MAX_NOT_READY_RETRIES = 4;
const NOT_READY_RETRY_DELAY_MS = 1_500;

const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

export function useMtlsThumbnail(
  attachmentId: string | undefined,
  options?: UseMtlsThumbnailOptions,
): UseMtlsThumbnailResult {
  const enabled = options?.enabled ?? true;
  chatOpenProfiler.count('use_mtls_thumbnail_hook');
  if (attachmentId && enabled) {
    chatOpenProfiler.count('use_mtls_thumbnail_hook_with_attachment');
  } else if (attachmentId) {
    chatOpenProfiler.count('use_mtls_thumbnail_hook_disabled');
  }
  const requestKey = enabled ? attachmentId : undefined;
  const [state, setState] = useState<{
    key: string | undefined;
    uri: string | null;
    isLoading: boolean;
    error: Error | null;
  }>({
    key: requestKey,
    uri: null,
    isLoading: !!requestKey,
    error: null,
  });
  if (state.key !== requestKey) {
    setState({ key: requestKey, uri: null, isLoading: !!requestKey, error: null });
  }

  const fetchThumbnail = useCallback(async () => {
    const key = requestKey;
    const commit = (next: { uri: string | null; isLoading: boolean; error: Error | null }): void =>
      setState(prev => (prev.key === key ? { key, ...next } : prev));
    if (!enabled) {
      if (attachmentId) chatOpenProfiler.count('use_mtls_thumbnail_disabled');
      return;
    }
    if (!attachmentId) {
      chatOpenProfiler.count('use_mtls_thumbnail_no_attachment');
      return;
    }
    chatOpenProfiler.count('use_mtls_thumbnail_fetch_attempt');
    if (!isValidAttachmentId(attachmentId)) {
      commit({
        uri: null,
        isLoading: false,
        error: new Error('Invalid attachment id'),
      });
      return;
    }
    const startedGeneration = getAuthSessionGeneration();

    const file = pictureCacheFile('thumbnails', attachmentId);
    if (!file) {
      commit({ uri: null, isLoading: false, error: new AttachmentSessionUnavailableError() });
      return;
    }
    const localPath = file.uri;
    if (file.exists && file.size > 0) {
      chatOpenProfiler.count('use_mtls_thumbnail_file_cache_hit');
      commit({ uri: localPath, isLoading: false, error: null });
      return;
    }

    const existingRequest = inflightRequests.get(localPath);
    if (existingRequest) {
      chatOpenProfiler.count('use_mtls_thumbnail_inflight_join');
      try {
        const cachedUri = await existingRequest;
        commit({ uri: cachedUri, isLoading: false, error: null });
        return;
      } catch {
        // Let it fall through to retry
      }
    }

    setState(prev => (prev.key === key ? { ...prev, isLoading: true, error: null } : prev));

    const fetchPromise = (async (): Promise<string> => {
      const url = buildAttachmentResourceUrl(API_BASE_URL, attachmentId, 'thumbnail');
      chatOpenProfiler.count('use_mtls_thumbnail_network_fetch');

      let lastError: Error | null = null;
      for (let attempt = 0; attempt <= MAX_NOT_READY_RETRIES; attempt += 1) {
        try {
          const uri = await cacheMtlsRemoteFile({ url, localPath });
          if (getAuthSessionGeneration() !== startedGeneration) {
            discardCachedFile(uri);
            throw new Error('Attachment download is no longer valid for this session.');
          }
          return uri;
        } catch (error) {
          lastError = error instanceof Error ? error : new Error(String(error));
          if (!isAttachmentNotReadyError(lastError) || attempt === MAX_NOT_READY_RETRIES) {
            throw lastError;
          }
          await wait(NOT_READY_RETRY_DELAY_MS);
        }
      }

      throw lastError ?? new Error('Failed to fetch thumbnail');
    })();

    inflightRequests.set(localPath, fetchPromise);

    try {
      const uri = await fetchPromise;
      if (getAuthSessionGeneration() !== startedGeneration) {
        return;
      }
      commit({ uri, isLoading: false, error: null });
    } catch (error) {
      // Preview failure is a supported UI state; the attachment cell renders
      // its fallback icon and still lets the message layout settle. Keep the
      // failure observable without emitting a development error overlay for
      // every attachment whose preview endpoint is unavailable.
      chatOpenProfiler.count('use_mtls_thumbnail_fetch_failed');
      const normalized = error instanceof Error ? error : new Error(String(error));
      commit({
        uri: null,
        isLoading: false,
        error: normalized,
      });
    } finally {
      inflightRequests.delete(localPath);
    }
  }, [attachmentId, enabled, requestKey]);

  useEffect(() => {
    void fetchThumbnail();
  }, [fetchThumbnail]);

  return {
    uri: state.uri,
    isLoading: state.isLoading,
    error: state.error,
    refetch: fetchThumbnail,
  };
}
