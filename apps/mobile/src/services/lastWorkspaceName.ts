/**
 * Chat V3: the current workspace's name as last loaded, so the header still names it while the
 * workspace list cannot load (it comes from REST, so not offline). The store is passed in (MMKV in
 * the app) so this stays pure.
 */
export type NameStore = {
  getString: (key: string) => string | undefined;
  set: (key: string, value: string) => void;
};

const keyOf = (workspaceId: string): string => `lastWorkspaceName:${workspaceId}`;

export function rememberWorkspaceName(store: NameStore, workspaceId: string, name: string): void {
  if (store.getString(keyOf(workspaceId)) !== name) store.set(keyOf(workspaceId), name);
}

/** The loaded name; else, under V3, the last known one; else 'Workspace' (as with V3 off). */
export const workspaceNameShown = (
  store: NameStore,
  workspaceId: string,
  loaded: string | undefined,
  isV3: boolean,
): string => loaded ?? (isV3 ? store.getString(keyOf(workspaceId)) : undefined) ?? 'Workspace';
