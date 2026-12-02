import { useCallback, useRef, useState, type ReactElement } from 'react';
import {
  ChevronDown,
  CopyDefault,
  DeleteDustbin01,
  FolderDefault,
  FolderGit,
  GitBranch,
  GitCommit,
  GitPullRequest,
  PlusDefault,
  RotateLeft,
  SearchDefault,
  ThreeDotsMenuHorizontal,
} from '@xyne/icons';
import { toast } from 'sonner';
import { Popover } from '@/components/ui/Popover/Popover';
import { cn } from '@/utils/classNames';

// The project / workspace / branch row that sits under the composer (ComposerShell `below`).

export interface ComposerProject {
  name: string;
  path: string;
  branch?: string;
}

export type ComposerWorkspaceMode = 'checkout' | 'worktree';

export interface ComposerGitRef {
  name: string;
  current?: boolean;
  isDefault?: boolean;
  worktree?: boolean;
  remote?: boolean;
}

// 24px tall to sit quietly under the composer; the ::before extends the hit area to 40px
// vertically only, so neighbouring triggers never overlap.
const TRIGGER = cn(
  'relative inline-flex h-6 max-w-[16rem] items-center gap-1.5 rounded-full px-2 text-xs text-muted-foreground',
  'before:absolute before:inset-x-0 before:-inset-y-2 before:content-[""]',
  'transition-[color,background-color,scale] duration-150 ease-out active:scale-[0.97]',
  '[@media(hover:hover)]:hover:bg-secondary [@media(hover:hover)]:hover:text-foreground data-[state=open]:bg-secondary data-[state=open]:text-foreground',
  'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-foreground/30',
);
/** Thin scrollbar for the menu lists; the thumb follows the theme's foreground. */
const SCROLL_LIST =
  'overflow-y-auto overscroll-contain [scrollbar-color:hsl(var(--foreground)/0.2)_transparent] [scrollbar-width:thin]';

/** Desktop app: the native folder dialog. Browser: a directory input, which only reveals the folder's name. */
export function useLocalFolderPicker(onPicked: (project: ComposerProject) => void): {
  pick: () => void;
  input: ReactElement;
} {
  const inputRef = useRef<HTMLInputElement>(null);
  const pick = useCallback(() => {
    const pickFolder = window.electronAPI?.localHarness?.pickFolder;
    if (typeof pickFolder === 'function') {
      void pickFolder().then(folder => {
        if (folder?.path) {
          onPicked({
            name: folder.name,
            path: folder.path,
            ...(folder.branch ? { branch: folder.branch } : {}),
          });
        }
      });
      return;
    }
    inputRef.current?.click();
  }, [onPicked]);
  const input = (
    <input
      ref={inputRef}
      type='file'
      hidden
      {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
      onChange={e => {
        const first = e.target.files?.[0] as (File & { webkitRelativePath?: string }) | undefined;
        const name = first?.webkitRelativePath?.split('/')[0];
        if (name) onPicked({ name, path: name });
        e.target.value = '';
      }}
    />
  );
  return { pick, input };
}

function copyToClipboard(text: string, what: string): void {
  if (!navigator.clipboard) {
    toast.error(`Couldn’t copy the ${what}`);
    return;
  }
  navigator.clipboard.writeText(text).then(
    () => toast.success(`Copied ${what}`),
    () => toast.error(`Couldn’t copy the ${what}`),
  );
}

// ---------------------------------------------------------------- folder

/** Search header of the simple lists (projects, branches): an inset divider sits under it. */
function ListSearch({
  value,
  onChange,
  placeholder,
  trackName,
  inputRef,
  onEnter,
  icon,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  trackName: string;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  onEnter?: () => void;
  /** Leading icon; a search glass unless the field is for something else (naming a branch). */
  icon?: ReactElement;
}): ReactElement {
  return (
    <>
      <div className='-mx-1.5 -mt-1.5 mb-1.5 flex h-11 items-center gap-2.5 px-4'>
        {icon ?? <SearchDefault className='size-4 shrink-0 text-muted-foreground' aria-hidden />}
        <input
          ref={inputRef}
          // eslint-disable-next-line jsx-a11y/no-autofocus -- the menu opens to search
          autoFocus
          value={value}
          onChange={e => onChange(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && onEnter && !e.nativeEvent.isComposing) {
              e.preventDefault();
              onEnter();
            }
          }}
          placeholder={placeholder}
          aria-label={placeholder}
          data-track-category='Composer'
          data-track-name={trackName}
          className='min-w-0 flex-1 bg-transparent text-base text-foreground outline-hidden placeholder:text-muted-foreground sm:text-sm'
        />
      </div>
      <div className='mx-1 mb-1.5 h-px bg-border' />
    </>
  );
}

/** A row in the project list: the name only; the selected one sits on a grey fill. */
const PROJECT_ROW =
  'flex h-9 w-full items-center gap-2.5 rounded-xl px-2.5 text-left text-sm text-foreground transition-[background-color] duration-150 ease-out [@media(hover:hover)]:hover:bg-secondary focus-visible:bg-secondary focus-visible:outline-hidden';

export function ComposerFolderPicker({
  value,
  projects,
  onSelect,
  onOpenFolder,
  onClear,
  disabledReason,
}: {
  value: ComposerProject | null;
  projects: ComposerProject[];
  onSelect: (project: ComposerProject) => void;
  onOpenFolder: () => void;
  onClear?: () => void;
  disabledReason?: string | null;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const filtered = projects.filter(p => p.name.toLowerCase().includes(q));
  const close = (): void => {
    setOpen(false);
    setQuery('');
  };

  return (
    <Popover
      open={open}
      onOpenChange={o => (o ? setOpen(true) : close())}
      side='top'
      align='start'
      sideOffset={8}
      className='w-[19.5rem] rounded-2xl p-1.5'
      trigger={
        <button
          type='button'
          className={cn(TRIGGER, 'disabled:pointer-events-none disabled:opacity-60')}
          title={disabledReason ?? value?.path ?? 'Choose project'}
          disabled={Boolean(disabledReason)}
          data-track-category='Composer'
          data-track-name='open-folder-picker'
        >
          <FolderDefault className='size-3.5 shrink-0' aria-hidden />
          <span className='truncate'>{value?.name ?? 'Choose project'}</span>
        </button>
      }
    >
      <ListSearch
        value={query}
        onChange={setQuery}
        placeholder='Search projects'
        trackName='search-projects'
      />

      <div
        role='listbox'
        data-theme-tokens=''
        aria-label='Projects'
        className={cn(SCROLL_LIST, 'max-h-56')}
      >
        {filtered.map(p => {
          const selected = value?.path === p.path;
          return (
            <button
              key={p.path}
              type='button'
              role='option'
              data-theme-tokens=''
              aria-selected={selected}
              title={p.path}
              onClick={() => {
                onSelect(p);
                close();
              }}
              className={cn(PROJECT_ROW, selected && 'bg-secondary')}
              data-track-category='Composer'
              data-track-name='select-project'
            >
              <FolderDefault className='size-4 shrink-0 text-muted-foreground' aria-hidden />
              <span className='truncate'>{p.name}</span>
            </button>
          );
        })}
        {filtered.length === 0 && (
          <div className='px-2.5 py-2 text-sm text-muted-foreground'>
            {q ? `No projects match “${query.trim()}”` : 'No projects yet'}
          </div>
        )}
      </div>

      <div className='mx-1 my-1.5 h-px bg-border' />
      {value && onClear && (
        <button
          type='button'
          onClick={() => {
            close();
            onClear();
          }}
          className={cn(
            PROJECT_ROW,
            'text-muted-foreground [@media(hover:hover)]:hover:text-foreground',
          )}
          data-track-category='Composer'
          data-track-name='clear-project'
        >
          <FolderDefault className='size-4 shrink-0' aria-hidden />
          No project
        </button>
      )}
      <button
        type='button'
        onClick={() => {
          close();
          onOpenFolder();
        }}
        className={cn(
          PROJECT_ROW,
          'text-muted-foreground [@media(hover:hover)]:hover:text-foreground',
        )}
        data-track-category='Composer'
        data-track-name='new-project'
      >
        <PlusDefault className='size-4 shrink-0' aria-hidden />
        New project
      </button>
    </Popover>
  );
}

export interface ComposerWorktreeStatus {
  changedFiles: number;
  commits: number;
  pullRequestUrl?: string;
}

const MENU_ROW =
  'flex h-9 w-full items-center gap-2.5 rounded-xl px-2.5 text-left text-sm text-foreground transition-[background-color] duration-150 ease-out [@media(hover:hover)]:hover:bg-secondary focus-visible:bg-secondary focus-visible:outline-hidden disabled:pointer-events-none disabled:opacity-50';

export function ComposerWorktreeMenu({
  status,
  busy,
  onOpen,
  onCommit,
  onDiscard,
  onRemove,
  onPush,
  onOpenPullRequest,
}: {
  status: ComposerWorktreeStatus | null;
  busy: boolean;
  onOpen: () => void;
  onCommit: () => void;
  onDiscard: () => void;
  onRemove: () => void;
  onPush: () => void;
  onOpenPullRequest: (url: string) => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const run = (action: () => void): void => {
    setOpen(false);
    action();
  };
  const summary = !status
    ? 'Checking the worktree…'
    : `${status.changedFiles} changed ${status.changedFiles === 1 ? 'file' : 'files'} · ${status.commits} ${status.commits === 1 ? 'commit' : 'commits'} on this branch`;
  return (
    <Popover
      open={open}
      onOpenChange={next => {
        setOpen(next);
        if (next) onOpen();
      }}
      side='top'
      align='end'
      sideOffset={8}
      className='w-72 rounded-2xl p-1.5'
      trigger={
        <button
          type='button'
          className={cn(TRIGGER, 'px-1.5')}
          aria-label='Worktree actions'
          title='Worktree actions'
          disabled={busy}
          data-track-category='Composer'
          data-track-name='open-worktree-menu'
        >
          <ThreeDotsMenuHorizontal className='size-3.5 shrink-0' aria-hidden />
        </button>
      }
    >
      <div className='px-2.5 pb-1.5 pt-1 text-xs text-muted-foreground'>{summary}</div>
      <button
        type='button'
        className={MENU_ROW}
        disabled={!status || status.changedFiles === 0}
        onClick={() => run(onCommit)}
        data-track-category='Composer'
        data-track-name='worktree-commit'
      >
        <GitCommit className='size-4 shrink-0 text-muted-foreground' aria-hidden />
        Commit changes
      </button>
      <button
        type='button'
        className={MENU_ROW}
        disabled={!status || status.changedFiles === 0}
        onClick={() => run(onDiscard)}
        data-track-category='Composer'
        data-track-name='worktree-discard'
      >
        <RotateLeft className='size-4 shrink-0 text-muted-foreground' aria-hidden />
        Discard changes
      </button>
      {status && status.commits === 0 && status.pullRequestUrl ? (
        <button
          type='button'
          className={MENU_ROW}
          onClick={() => run(() => onOpenPullRequest(status.pullRequestUrl ?? ''))}
          data-track-category='Composer'
          data-track-name='worktree-open-pr'
        >
          <GitPullRequest className='size-4 shrink-0 text-muted-foreground' aria-hidden />
          Open pull request
        </button>
      ) : (
        <button
          type='button'
          className={MENU_ROW}
          disabled={!status || status.commits === 0}
          onClick={() => run(onPush)}
          title={
            status && status.changedFiles > 0
              ? 'Pushes the commits on this branch; uncommitted changes stay here'
              : undefined
          }
          data-track-category='Composer'
          data-track-name='worktree-push'
        >
          <GitPullRequest className='size-4 shrink-0 text-muted-foreground' aria-hidden />
          Push and open PR
        </button>
      )}
      <div className='mx-1 my-1.5 h-px bg-border' />
      <button
        type='button'
        className={MENU_ROW}
        disabled={!status}
        onClick={() => run(onRemove)}
        data-track-category='Composer'
        data-track-name='worktree-remove'
      >
        <DeleteDustbin01 className='size-4 shrink-0 text-muted-foreground' aria-hidden />
        Delete worktree
      </button>
    </Popover>
  );
}

export function ComposerBranchLabel({ branch }: { branch: string }): ReactElement {
  return (
    <span
      className='inline-flex h-6 max-w-[14rem] items-center gap-1.5 px-2 text-xs text-muted-foreground'
      title={`On branch ${branch}`}
    >
      <GitBranch className='size-3.5 shrink-0' aria-hidden />
      <span className='truncate'>{branch}</span>
    </span>
  );
}

// ---------------------------------------------------------------- workspace

const WORKSPACE_OPTIONS: Array<{ mode: ComposerWorkspaceMode; label: string; hint: string }> = [
  { mode: 'checkout', label: 'Current checkout', hint: 'Work directly in the project folder' },
  { mode: 'worktree', label: 'New worktree', hint: 'An isolated copy on its own branch' },
];

export function ComposerWorkspacePicker({
  value,
  onChange,
  projectPath,
}: {
  value: ComposerWorkspaceMode;
  onChange: (mode: ComposerWorkspaceMode) => void;
  projectPath: string | null;
}): ReactElement {
  const [open, setOpen] = useState(false);

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side='top'
      align='start'
      sideOffset={8}
      className='w-60 rounded-2xl p-1.5'
      trigger={
        <button
          type='button'
          className={TRIGGER}
          data-track-category='Composer'
          data-track-name='open-workspace-picker'
        >
          {value === 'worktree' ? (
            <FolderGit className='size-3.5 shrink-0' aria-hidden />
          ) : (
            <FolderDefault className='size-3.5 shrink-0' aria-hidden />
          )}
          <span className='truncate'>
            {value === 'worktree' ? 'New worktree' : 'Current checkout'}
          </span>
        </button>
      }
    >
      <div role='listbox' data-theme-tokens='' aria-label='Workspace'>
        {WORKSPACE_OPTIONS.map(option => {
          const selected = value === option.mode;
          return (
            <button
              key={option.mode}
              type='button'
              role='option'
              data-theme-tokens=''
              aria-selected={selected}
              title={option.hint}
              onClick={() => {
                onChange(option.mode);
                setOpen(false);
              }}
              className={cn(PROJECT_ROW, selected && 'bg-secondary')}
              data-track-category='Composer'
              data-track-name={`workspace-${option.mode}`}
            >
              {option.mode === 'worktree' ? (
                <FolderGit className='size-4 shrink-0 text-muted-foreground' aria-hidden />
              ) : (
                <FolderDefault className='size-4 shrink-0 text-muted-foreground' aria-hidden />
              )}
              <span className='truncate'>{option.label}</span>
            </button>
          );
        })}
      </div>
      {projectPath && (
        <>
          <div className='mx-1 my-1.5 h-px bg-border' />
          <button
            type='button'
            title={projectPath}
            onClick={() => {
              copyToClipboard(projectPath, 'path');
              setOpen(false);
            }}
            className={cn(
              PROJECT_ROW,
              'text-muted-foreground [@media(hover:hover)]:hover:text-foreground',
            )}
            data-track-category='Composer'
            data-track-name='copy-folder-path'
          >
            <CopyDefault className='size-4 shrink-0' aria-hidden />
            Copy full path
          </button>
        </>
      )}
    </Popover>
  );
}

// ---------------------------------------------------------------- branch

export function ComposerBranchPicker({
  value,
  refs,
  onChange,
  onCreate,
  showStartFromRemote,
  startFromRemote,
  onStartFromRemoteChange,
  status = 'ready',
  onRetry,
}: {
  value: string;
  refs: ComposerGitRef[];
  onChange: (branch: string) => void;
  onCreate: (branch: string) => void;
  showStartFromRemote: boolean;
  startFromRemote: boolean;
  onStartFromRemoteChange: (v: boolean) => void;
  /** Where the list stands, so "loading" and "no branches" never look the same. */
  status?: 'loading' | 'ready' | 'not-repo' | 'not-attached' | 'error';
  onRetry?: () => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  // "New branch" turns the search box into a name field; Enter creates.
  const [naming, setNaming] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const q = query.trim();
  const filtered = refs.filter(r => r.name.toLowerCase().includes(q.toLowerCase()));
  const exists = refs.some(r => r.name === q);
  const close = (): void => {
    setOpen(false);
    setQuery('');
    setNaming(false);
  };
  const create = (): void => {
    if (!q || exists) return;
    onCreate(q);
    close();
  };
  const canBranch = status !== 'not-repo' && status !== 'not-attached';
  const backToList = (): void => {
    setNaming(false);
    setQuery('');
    inputRef.current?.focus();
  };
  const openFresh = (): void => {
    setQuery('');
    setNaming(false);
    setOpen(true);
  };

  return (
    <Popover
      open={open}
      onOpenChange={o => (o ? openFresh() : close())}
      onEscapeKeyDown={e => {
        if (!naming) return;
        e.preventDefault();
        backToList();
      }}
      side='top'
      align='end'
      sideOffset={8}
      className='w-[19.5rem] rounded-2xl p-1.5'
      trigger={
        <button
          type='button'
          className={cn(TRIGGER, 'pr-1.5')}
          title={`Branch: ${value}`}
          data-track-category='Composer'
          data-track-name='open-branch-picker'
        >
          <GitBranch className='size-3.5 shrink-0' aria-hidden />
          <span className='truncate'>{value}</span>
          <ChevronDown className='size-3 shrink-0 opacity-70' aria-hidden />
        </button>
      }
    >
      <ListSearch
        value={query}
        onChange={setQuery}
        placeholder={naming ? 'Name the new branch' : 'Search branches'}
        trackName={naming ? 'name-branch' : 'search-branches'}
        inputRef={inputRef}
        {...(naming
          ? {
              onEnter: create,
              icon: <GitBranch className='size-4 shrink-0 text-muted-foreground' aria-hidden />,
            }
          : {})}
      />

      {naming ? (
        // Naming: one action under the field. It stays put while typing and says what
        // Enter will do, so the menu doesn't change shape as the name grows.
        <>
          <button
            type='button'
            onClick={create}
            disabled={!q || exists}
            className={cn(
              PROJECT_ROW,
              'disabled:cursor-default disabled:text-muted-foreground disabled:hover:bg-transparent',
            )}
            data-track-category='Composer'
            data-track-name='create-branch'
          >
            <PlusDefault className='size-4 shrink-0 text-muted-foreground' aria-hidden />
            <span className='min-w-0 flex-1 truncate'>
              {exists ? 'Branch already exists' : 'Create branch'}
            </span>
            <span className='shrink-0 truncate text-xs text-muted-foreground'>from {value}</span>
          </button>
          {showStartFromRemote && (
            <label className={cn(PROJECT_ROW, 'cursor-pointer justify-between')}>
              <span>Start from remote</span>
              <input
                type='checkbox'
                checked={startFromRemote}
                onChange={e => onStartFromRemoteChange(e.target.checked)}
                data-track-category='Composer'
                data-track-name='start-from-remote'
                className='size-4 accent-primary'
              />
            </label>
          )}
        </>
      ) : (
        <>
          <div
            role='listbox'
            data-theme-tokens=''
            aria-label='Branches'
            className={cn(SCROLL_LIST, 'max-h-56')}
          >
            {status === 'loading' && refs.length === 0 && (
              // Rows shaped like the branches that replace them, so the menu doesn't jump.
              <div role='status' aria-label='Loading branches'>
                {[64, 48, 56].map(w => (
                  <div key={w} className='flex h-9 items-center gap-2.5 px-2.5'>
                    <span className='size-4 shrink-0 animate-pulse rounded bg-secondary' />
                    <span
                      className='h-3 animate-pulse rounded bg-secondary'
                      style={{ width: `${w}%` }}
                    />
                  </div>
                ))}
              </div>
            )}
            {status === 'not-repo' && (
              <div className='px-2.5 py-2 text-sm text-muted-foreground'>
                <p className='text-foreground'>This folder isn’t a git repository.</p>
                <p className='mt-0.5 text-xs'>Run git init in it to pick branches.</p>
              </div>
            )}
            {status === 'not-attached' && (
              <div className='px-2.5 py-2 text-sm text-muted-foreground'>
                Open this project again to read its branches.
              </div>
            )}
            {status === 'error' && (
              <div className='flex items-center justify-between gap-2 px-2.5 py-1.5 text-sm text-muted-foreground'>
                <span>Couldn’t read branches.</span>
                {onRetry && (
                  <button
                    type='button'
                    onClick={onRetry}
                    className='rounded-lg px-2 py-1 text-xs text-foreground transition-[background-color] duration-150 ease-out [@media(hover:hover)]:hover:bg-secondary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-foreground/30'
                    data-track-category='Composer'
                    data-track-name='retry-branches'
                  >
                    Try again
                  </button>
                )}
              </div>
            )}

            {canBranch && q && !exists && (
              <button
                type='button'
                onClick={create}
                className={PROJECT_ROW}
                data-track-category='Composer'
                data-track-name='create-branch'
              >
                <PlusDefault className='size-4 shrink-0 text-muted-foreground' aria-hidden />
                <span className='truncate'>Create “{q}”</span>
              </button>
            )}
            {filtered.map(r => {
              const selected = value === r.name;
              return (
                <button
                  key={r.name}
                  type='button'
                  role='option'
                  data-theme-tokens=''
                  aria-selected={selected}
                  title={r.name}
                  onClick={() => {
                    onChange(r.name);
                    close();
                  }}
                  className={cn(PROJECT_ROW, selected && 'bg-secondary')}
                  data-track-category='Composer'
                  data-track-name='select-branch'
                >
                  <GitBranch className='size-4 shrink-0 text-muted-foreground' aria-hidden />
                  <span className='truncate'>{r.name}</span>
                </button>
              );
            })}
            {status === 'ready' && filtered.length === 0 && !q && (
              <div className='px-2.5 py-2 text-sm text-muted-foreground'>No branches yet</div>
            )}
          </div>

          {canBranch && (
            <>
              <div className='mx-1 my-1.5 h-px bg-border' />
              {showStartFromRemote && (
                <label className={cn(PROJECT_ROW, 'cursor-pointer justify-between')}>
                  <span>Start from remote</span>
                  <input
                    type='checkbox'
                    checked={startFromRemote}
                    onChange={e => onStartFromRemoteChange(e.target.checked)}
                    data-track-category='Composer'
                    data-track-name='start-from-remote'
                    className='size-4 accent-primary'
                  />
                </label>
              )}
              <button
                type='button'
                onClick={() => {
                  setNaming(true);
                  setQuery('');
                  inputRef.current?.focus();
                }}
                className={cn(
                  PROJECT_ROW,
                  'text-muted-foreground [@media(hover:hover)]:hover:text-foreground',
                )}
                data-track-category='Composer'
                data-track-name='new-branch'
              >
                <PlusDefault className='size-4 shrink-0' aria-hidden />
                New branch
              </button>
            </>
          )}
        </>
      )}
    </Popover>
  );
}
