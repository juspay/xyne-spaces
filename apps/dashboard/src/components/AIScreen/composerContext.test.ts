import { describe, expect, it, vi } from 'vitest';

vi.mock('../GlobalCommandMenu/GlobalCommandMenu', () => ({ default: () => null }));
vi.mock('../../utils/contextPickerRecents', () => ({ saveRecents: () => undefined }));
vi.mock('sonner', () => ({ toast: { error: () => undefined, success: () => undefined } }));

vi.mock('../../utils/logger', () => ({
  default: {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    debug: () => undefined,
  },
  logger: {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    debug: () => undefined,
  },
}));
vi.stubGlobal('__APP_VERSION__', 'test');
vi.stubGlobal('window', {
  location: {
    protocol: 'http:',
    hostname: 'localhost',
    origin: 'http://localhost',
    href: 'http://localhost/',
  },
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
});

const { DETACHED_LOCAL_FOLDER, EMPTY_COMPOSER_CONTEXT, toStreamOverrides } =
  await import('./composerContext');
const { attachedContextToSelections } =
  await import('../Chat/XyneAISidebar/components/ContextPickerPanel');

const worktreeFolder = {
  path: '/Users/me/repo',
  name: 'repo',
  branch: 'main',
  workspaceMode: 'worktree' as const,
  baseBranch: 'main',
  worktreeBranch: 'xyne/abcd1234',
  startFromRemote: true,
};

describe('toStreamOverrides', () => {
  it('sends the permission mode only when one is set', () => {
    expect(toStreamOverrides(EMPTY_COMPOSER_CONTEXT).permissionMode).toBeUndefined();
    expect(
      toStreamOverrides({ ...EMPTY_COMPOSER_CONTEXT, permissionMode: 'approval-required' })
        .permissionMode,
    ).toBe('approval-required');
  });

  it('sends plan mode on a folder chat only', () => {
    expect(
      toStreamOverrides({
        ...EMPTY_COMPOSER_CONTEXT,
        permissionMode: 'approval-required',
        planMode: true,
      }).permissionMode,
    ).toBe('plan');
    expect(
      toStreamOverrides({ ...EMPTY_COMPOSER_CONTEXT, planMode: true }).permissionMode,
    ).toBeUndefined();
  });

  it('carries the worktree choice on the folder context', () => {
    const overrides = toStreamOverrides({
      ...EMPTY_COMPOSER_CONTEXT,
      localFolders: [worktreeFolder],
    });
    const folder = overrides.attachedContext?.find(item => item.type === 'local-folder');
    expect(folder?.metadata).toEqual({
      path: '/Users/me/repo',
      branch: 'main',
      workspaceMode: 'worktree',
      baseBranch: 'main',
      worktreeBranch: 'xyne/abcd1234',
      startFromRemote: true,
    });
  });

  it('sends the no-folder marker only after the folder was removed', () => {
    const removed = toStreamOverrides({ ...EMPTY_COMPOSER_CONTEXT, localFolderDetached: true });
    expect(removed.attachedContext).toContainEqual(DETACHED_LOCAL_FOLDER);
    expect(removed.displayAttachedContext).not.toContainEqual(DETACHED_LOCAL_FOLDER);
    const picked = toStreamOverrides({
      ...EMPTY_COMPOSER_CONTEXT,
      localFolderDetached: true,
      localFolders: [worktreeFolder],
    });
    expect(picked.attachedContext).not.toContainEqual(DETACHED_LOCAL_FOLDER);
  });
});

describe('attachedContextToSelections', () => {
  it('restores a worktree folder with its branch choices', () => {
    const overrides = toStreamOverrides({
      ...EMPTY_COMPOSER_CONTEXT,
      localFolders: [worktreeFolder],
    });
    expect(attachedContextToSelections(overrides.attachedContext ?? []).localFolders).toEqual([
      worktreeFolder,
    ]);
  });

  it('reads the no-folder marker as no folder', () => {
    expect(attachedContextToSelections([DETACHED_LOCAL_FOLDER]).localFolders).toEqual([]);
  });
});
