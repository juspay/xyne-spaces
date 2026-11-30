import { useEffect, useState } from 'react';
import type { ComposerGitRef, ComposerProject } from './ComposerContextPickers';

/** Whether this window can read local folders (the desktop app with the local harness). */
export function hasLocalGit(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.electronAPI?.localHarness?.listBranches === 'function'
  );
}

/** Folders attached on this device, most recent first. Empty outside the desktop app. */
export function useAttachedFolders(): { folders: ComposerProject[]; loaded: boolean } {
  const [folders, setFolders] = useState<ComposerProject[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const listFolders = window.electronAPI?.localHarness?.listFolders;
    if (typeof listFolders !== 'function') {
      setLoaded(true);
      return undefined;
    }
    let cancelled = false;
    void listFolders()
      .then(list => {
        if (!cancelled) setFolders(list.map(f => ({ name: f.name, path: f.path })));
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return (): void => {
      cancelled = true;
    };
  }, []);
  return { folders, loaded };
}

export type GitBranchesStatus =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'not-repo'
  | 'not-attached'
  | 'error';

/** Real branches of `folderPath`, read by the desktop app. */
export function useGitBranches(folderPath: string | null): {
  status: GitBranchesStatus;
  refs: ComposerGitRef[];
  current: string | null;
  reload: () => void;
} {
  const [state, setState] = useState<{
    status: GitBranchesStatus;
    refs: ComposerGitRef[];
    current: string | null;
  }>({
    status: 'idle',
    refs: [],
    current: null,
  });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    const listBranches = window.electronAPI?.localHarness?.listBranches;
    if (!folderPath || typeof listBranches !== 'function') {
      setState({ status: 'idle', refs: [], current: null });
      return undefined;
    }
    let cancelled = false;
    setState(prev => ({ ...prev, status: 'loading' }));
    listBranches(folderPath)
      .then(result => {
        if (cancelled) return;
        if (!result) setState({ status: 'not-attached', refs: [], current: null });
        else if (!result.isRepo) setState({ status: 'not-repo', refs: [], current: null });
        else
          setState({
            status: 'ready',
            current: result.current,
            refs: result.branches.map(b => ({
              name: b.name,
              current: b.current,
              isDefault: b.isDefault,
              worktree: b.worktree,
              remote: b.remote,
            })),
          });
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'error', refs: [], current: null });
      });
    return (): void => {
      cancelled = true;
    };
  }, [folderPath, nonce]);

  return { ...state, reload: () => setNonce(n => n + 1) };
}
