import { useEffect, useState } from 'react';

export interface ProjectFolder {
  name: string;
  path: string;
}

export interface ProjectEntry {
  path: string;
  kind: 'file' | 'dir';
}

const SEARCH_DELAY_MS = 80;

export function useProjectFiles(
  folder: ProjectFolder | null,
  query: string,
  enabled: boolean,
): { entries: ProjectEntry[]; loading: boolean; unavailable: boolean } {
  const [state, setState] = useState<{
    key: string;
    entries: ProjectEntry[];
    unavailable: boolean;
  }>({ key: '', entries: [], unavailable: false });
  const path = folder && enabled ? folder.path : null;
  const key = path ? `${path}\n${query}` : '';

  useEffect(() => {
    const search = window.electronAPI?.localHarness?.searchFiles;
    if (!path || typeof search !== 'function') return undefined;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      search(path, query)
        .then(result => {
          if (cancelled) return;
          setState({ key, entries: result ?? [], unavailable: result === null });
        })
        .catch(() => {
          if (!cancelled) setState({ key, entries: [], unavailable: false });
        });
    }, SEARCH_DELAY_MS);
    return (): void => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [path, query, key]);

  const fresh = state.key === key;
  return {
    entries: key ? state.entries : [],
    loading: key !== '' && !fresh,
    unavailable: fresh && state.unavailable,
  };
}
