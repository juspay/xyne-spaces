import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { apiInstance } from '../../../services/clients/apiClient';
import { createPreviewUrl } from '../../../services/clients/fileFetchService';
import { inlineAuthenticatedImages } from '../../../utils/inlineAuthenticatedImages';
import { runLimited } from './thumbnailLimiter';
import { PREVIEW_TEXT_BYTES } from './thumbnailText';
import { changedFiles, type ChangedFile } from './changedFiles';

export type ThumbnailStatus = 'loading' | 'ready' | 'failed';

const PENDING_STATUS = 503;
const PENDING_RETRY_MS = 2000;
const MAX_PATCH_BYTES = 2 * 1024 * 1024;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const HIDE_PAGE_SCROLLBARS =
  '<style>html{scrollbar-width:none}::-webkit-scrollbar{display:none}</style>';

function isPending(error: unknown): boolean {
  return isAxiosError(error) && error.response?.status === PENDING_STATUS;
}

function useLimitedBlob(
  source: string,
  enabled: boolean,
): { status: ThumbnailStatus; blob: Blob | undefined } {
  const query = useQuery({
    queryKey: ['panel-card-thumbnail', source],
    queryFn: () => runLimited(() => createPreviewUrl(source)),
    enabled,
    staleTime: 10 * 60 * 1000,
    retry: (failures, error) => failures < 1 && isPending(error),
    retryDelay: PENDING_RETRY_MS,
  });
  if (query.isError) return { status: 'failed', blob: undefined };
  if (query.data) return { status: 'ready', blob: query.data };
  return { status: 'loading', blob: undefined };
}

export function useThumbnailImage(
  source: string,
  enabled: boolean,
): { status: ThumbnailStatus; url: string | null } {
  const { status, blob } = useLimitedBlob(source, enabled);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) {
      setUrl(null);
      return;
    }
    const objectUrl = URL.createObjectURL(blob);
    setUrl(objectUrl);
    return (): void => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [blob]);
  return { status: status === 'ready' && !url ? 'loading' : status, url };
}

export function useThumbnailText(
  source: string,
  enabled: boolean,
): { status: ThumbnailStatus; text: string | null } {
  const query = useQuery({
    queryKey: ['panel-card-thumbnail-text', source],
    queryFn: () =>
      runLimited(() => createPreviewUrl(source)).then(blob =>
        blob.slice(0, PREVIEW_TEXT_BYTES).text(),
      ),
    enabled,
    staleTime: 10 * 60 * 1000,
    retry: false,
  });
  if (query.isError) return { status: 'failed', text: null };
  if (typeof query.data === 'string') return { status: 'ready', text: query.data };
  return { status: 'loading', text: null };
}

class TooLargeError extends Error {
  constructor() {
    super('File too large to preview');
    this.name = 'TooLargeError';
  }
}

async function fetchTextWithin(
  source: string,
  maxBytes: number,
  signal: AbortSignal,
): Promise<string> {
  const guard = new AbortController();
  let tooLarge = false;
  const stop = (): void => {
    tooLarge = true;
    guard.abort();
  };
  try {
    const response = await apiInstance.get<Blob>(source, {
      responseType: 'blob',
      signal: AbortSignal.any([signal, guard.signal]),
      onDownloadProgress: event => {
        if ((event.total ?? 0) > maxBytes || event.loaded > maxBytes) stop();
      },
    });
    if (response.data.size > maxBytes) throw new TooLargeError();
    return await response.data.text();
  } catch (error) {
    if (tooLarge) throw new TooLargeError();
    throw error;
  }
}

export type ChangedFilesStatus = ThumbnailStatus | 'too-large';

export function useChangedFiles(
  source: string | null,
  enabled: boolean,
): { status: ChangedFilesStatus; files: ChangedFile[] } {
  const query = useQuery({
    queryKey: ['panel-change-files', source],
    queryFn: async ({ signal }) => {
      if (source === null) return [];
      const text = await runLimited(() => fetchTextWithin(source, MAX_PATCH_BYTES, signal));
      const { parsePatchFiles } = await import('@pierre/diffs');
      return changedFiles(parsePatchFiles(text));
    },
    enabled: enabled && source !== null,
    staleTime: 10 * 60 * 1000,
    retry: false,
  });
  if (query.error instanceof TooLargeError) return { status: 'too-large', files: [] };
  if (source === null || query.isError) return { status: 'failed', files: [] };
  if (query.data) return { status: 'ready', files: query.data };
  return { status: 'loading', files: [] };
}

export function usePageHtml(
  source: string,
  enabled: boolean,
): { status: ThumbnailStatus; html: string | null } {
  const query = useQuery({
    queryKey: ['panel-card-page', source],
    queryFn: async ({ signal }) => {
      const text = await runLimited(() => fetchTextWithin(source, MAX_PAGE_BYTES, signal));
      if (!text.trim()) return '';
      const { html } = await inlineAuthenticatedImages(text);
      return `${html}${HIDE_PAGE_SCROLLBARS}`;
    },
    enabled,
    staleTime: 10 * 60 * 1000,
    retry: false,
  });
  if (query.isError || query.data === '') return { status: 'failed', html: null };
  if (typeof query.data === 'string') return { status: 'ready', html: query.data };
  return { status: 'loading', html: null };
}
