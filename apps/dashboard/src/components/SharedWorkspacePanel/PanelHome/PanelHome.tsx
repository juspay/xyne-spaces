import {
  useEffect,
  useMemo,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { ArrowLeft, Folder, GitCompare, Globe, Link2, Monitor, Search, Shapes } from 'lucide-react';
import { formatRelativeTime } from '../../../utils/dateUtils';
import { hostOf } from '../../../utils/browserAddress';
import { cn } from '../../../utils/classNames';
import { Button } from '../../ui/Button';
import { DelayedSpinner } from '../../ui/DelayedSpinner';
import { ShortcutHint } from '../../ui/ShortcutHint';
import type { ShortcutId } from '../../../shortcuts';
import { artifactKindLabel } from '../../AIScreen/Workspace/artifactKinds';
import type { ConversationArtifact } from '../../../services/XyneAI/XyneAIArtifactsService';
import { filterByTitle, homeEntries } from '../SharedWorkspacePanel.utils';
import type { HomeEntry, HomeEntryId } from '../SharedWorkspacePanel.types';
import type { PanelHomeProps, PanelHomeScope } from './PanelHome.types';
import { CardTile } from './CardTile';
import { ChangesList } from './ChangesList';

const TRACK = 'SHARED_WORKSPACE_PANEL';

const MENU_ICON = 'size-4 shrink-0 text-muted-foreground';
const MENU_ROW =
  'flex h-10 w-full min-w-0 items-center gap-3 rounded-lg px-3 text-left outline-hidden transition-colors hover:bg-muted focus-visible:bg-muted';

const CARD_GRID = 'grid grid-cols-1 gap-x-3 gap-y-4 @sm:grid-cols-2 @xl:grid-cols-3';
const CARD =
  'group flex min-w-0 flex-col gap-2 rounded-lg text-left outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background';

const ENTRY_LABELS: Record<HomeEntryId, string> = {
  changes: 'Changes',
  previews: 'Previews',
  artifacts: 'Artifacts',
  links: 'Links',
};

const ENTRY_ICONS: Record<HomeEntryId, typeof Globe> = {
  changes: GitCompare,
  previews: Monitor,
  artifacts: Shapes,
  links: Link2,
};

export const ENTRY_SHORTCUTS: Record<HomeEntryId, ShortcutId> = {
  changes: 'workspacePanel.changes',
  previews: 'workspacePanel.previews',
  artifacts: 'workspacePanel.artifacts',
  links: 'workspacePanel.links',
};

const CHANNEL_ENTRY_IDS: readonly HomeEntryId[] = ['artifacts', 'links'];

const CHANNEL_ENTRY_LABELS: Partial<Record<HomeEntryId, string>> = { artifacts: 'Files' };

const CHANNEL_ENTRY_ICONS: Partial<Record<HomeEntryId, typeof Globe>> = { artifacts: Folder };

function entryLabel(id: HomeEntryId, scope: PanelHomeScope): string {
  return (scope === 'channel' ? CHANNEL_ENTRY_LABELS[id] : undefined) ?? ENTRY_LABELS[id];
}

function entryIcon(id: HomeEntryId, scope: PanelHomeScope): typeof Globe {
  return (scope === 'channel' ? CHANNEL_ENTRY_ICONS[id] : undefined) ?? ENTRY_ICONS[id];
}

const CHANNEL_EMPTY_MESSAGES: Partial<Record<HomeEntryId, string>> = {
  artifacts: 'Files shared in this channel will appear here.',
  links: 'Links saved to this channel will appear here.',
};

const LOAD_ERROR: Record<PanelHomeScope, string> = {
  conversation: "Couldn't load this conversation's items.",
  channel: "Couldn't load this channel's items.",
};

function LoadError({
  scope,
  onRetry,
  className,
}: {
  scope: PanelHomeScope;
  onRetry: (() => void) | undefined;
  className: string;
}): ReactElement {
  return (
    <div className={cn('flex flex-col items-center gap-3 text-center', className)}>
      <p className='text-sm text-muted-foreground'>{LOAD_ERROR[scope]}</p>
      {onRetry && (
        <Button
          size='sm'
          variant='outline'
          onClick={onRetry}
          data-track-category='THREAD_PANEL'
          data-track-name='PANEL_HOME_LOAD_RETRY'
        >
          Retry
        </Button>
      )}
    </div>
  );
}

const EMPTY_MESSAGES: Record<HomeEntryId, string> = {
  changes: 'When the agent edits code in this conversation, its changes will appear here.',
  previews: 'When the agent builds and runs an app, its live preview will appear here.',
  artifacts: 'Designs, canvases, apps and files the agent makes or shares will appear here.',
  links: 'Docs, pull requests and pages the agent creates or opens will appear here.',
};

function createdLabel(createdAt: string): string {
  const relative = formatRelativeTime(new Date(createdAt));
  return `Created ${relative === 'Just now' ? 'just now' : relative}`;
}

function MenuRow({
  icon,
  label,
  count,
  shortcut,
  onClick,
  trackName,
}: {
  icon: ReactNode;
  label: string;
  count?: number;
  shortcut: ShortcutId;
  onClick: () => void;
  trackName: string;
}): ReactElement {
  return (
    <button
      type='button'
      onClick={onClick}
      className={MENU_ROW}
      data-track-category={TRACK}
      data-track-name={trackName}
    >
      {icon}
      <span className='min-w-0 truncate text-sm text-foreground'>{label}</span>
      {count !== undefined && count > 0 ? (
        <span className='shrink-0 text-xs tabular-nums text-muted-foreground'>{count}</span>
      ) : null}
      <ShortcutHint
        shortcut={shortcut}
        className='ml-auto shrink-0 text-xs text-muted-foreground'
      />
    </button>
  );
}

function ArtifactCard({
  artifact,
  onOpen,
}: {
  artifact: ConversationArtifact;
  onOpen: (artifactId: string) => void;
}): ReactElement {
  return (
    <button
      type='button'
      onClick={() => onOpen(artifact.id)}
      title={artifact.title}
      className={CARD}
      data-track-category={TRACK}
      data-track-name='HOME_OPEN_ARTIFACT'
    >
      <CardTile artifact={artifact} />
      <span className='flex min-w-0 flex-col gap-0.5 px-0.5'>
        <span className='truncate text-sm font-medium text-foreground'>{artifact.title}</span>
        <span className='truncate text-xs text-muted-foreground'>
          {artifactKindLabel(artifact.kind)} · {createdLabel(artifact.createdAt)}
        </span>
      </span>
    </button>
  );
}

function LinkFavicon({ src }: { src: string | null }): ReactElement {
  const [broken, setBroken] = useState(false);
  if (!src || broken) {
    return <Globe className={MENU_ICON} aria-hidden='true' />;
  }
  return (
    <img
      src={src}
      alt=''
      draggable={false}
      loading='lazy'
      referrerPolicy='no-referrer'
      onError={() => setBroken(true)}
      className='size-4 shrink-0 rounded-[3px]'
    />
  );
}

function LinkRow({
  artifact,
  onOpen,
}: {
  artifact: ConversationArtifact;
  onOpen: (artifactId: string) => void;
}): ReactElement {
  const host = hostOf(artifact.url ?? undefined);
  return (
    <li>
      <button
        type='button'
        onClick={() => onOpen(artifact.id)}
        title={artifact.url ?? artifact.title}
        className={MENU_ROW}
        data-track-category={TRACK}
        data-track-name='HOME_OPEN_LINK'
      >
        <LinkFavicon src={artifact.favicon ?? null} />
        <span className='min-w-0 flex-1 truncate text-sm text-foreground'>{artifact.title}</span>
        <span className='max-w-[40%] shrink-0 truncate text-xs text-muted-foreground'>
          {host || artifactKindLabel(artifact.kind)}
        </span>
        <span className='shrink-0 text-xs tabular-nums text-muted-foreground'>
          {formatRelativeTime(new Date(artifact.createdAt))}
        </span>
      </button>
    </li>
  );
}

function EntryEmpty({ entry, scope }: { entry: HomeEntry; scope: PanelHomeScope }): ReactElement {
  const Icon = entryIcon(entry.id, scope);
  return (
    <div className='flex flex-col items-center gap-2 px-6 py-12 text-center'>
      <span className='mb-1 flex size-10 items-center justify-center rounded-xl bg-muted'>
        <Icon className='size-5 text-muted-foreground' aria-hidden='true' />
      </span>
      <p className='text-sm font-medium text-foreground'>
        No {entryLabel(entry.id, scope).toLowerCase()} yet
      </p>
      <p className='max-w-xs text-sm text-muted-foreground'>
        {(scope === 'channel' ? CHANNEL_EMPTY_MESSAGES[entry.id] : undefined) ??
          EMPTY_MESSAGES[entry.id]}
      </p>
    </div>
  );
}

function EntryView({
  entry,
  scope,
  isLoading,
  isError,
  onRetry,
  onBack,
  onOpenArtifact,
}: {
  entry: HomeEntry;
  scope: PanelHomeScope;
  isLoading: boolean;
  isError: boolean;
  onRetry: (() => void) | undefined;
  onBack: () => void;
  onOpenArtifact: (artifactId: string) => void;
}): ReactElement {
  const [query, setQuery] = useState('');
  const items = useMemo(() => filterByTitle(entry.items, query), [entry.items, query]);
  const label = entryLabel(entry.id, scope);
  const searchLabel = `Search ${label.toLowerCase()}`;

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Escape' && query) {
      event.preventDefault();
      event.stopPropagation();
      setQuery('');
      return;
    }
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const first = items[0];
    if (first) onOpenArtifact(first.id);
  };

  const hasItems = entry.items.length > 0;

  return (
    <div className='flex min-h-full flex-col'>
      <div className='sticky top-0 z-10 flex h-11 shrink-0 items-center gap-1.5 border-b border-border bg-background px-2'>
        <button
          type='button'
          onClick={onBack}
          aria-label='Back to home'
          title='Back to home'
          className='flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden transition-colors hover:bg-muted hover:text-foreground focus-visible:bg-muted'
          data-track-category={TRACK}
          data-track-name='HOME_ENTRY_BACK'
        >
          <ArrowLeft className='size-4' aria-hidden='true' />
        </button>
        <h3 className='shrink-0 text-sm font-medium text-foreground'>
          {label} <span className='font-normal text-muted-foreground'>· {entry.items.length}</span>
        </h3>
        {hasItems ? (
          <label className='ml-auto flex h-7 w-full max-w-56 min-w-0 items-center gap-2 rounded-md border border-border bg-background px-2 transition-colors focus-within:border-ring'>
            <Search className='size-3.5 shrink-0 text-muted-foreground' aria-hidden='true' />
            <input
              value={query}
              onChange={event => setQuery(event.target.value)}
              onKeyDown={onKeyDown}
              placeholder={searchLabel}
              aria-label={searchLabel}
              className='min-w-0 flex-1 bg-transparent text-xs text-foreground outline-hidden placeholder:text-muted-foreground'
              data-track-category={TRACK}
              data-track-name='HOME_ENTRY_SEARCH'
            />
          </label>
        ) : null}
      </div>

      <div className='@container flex-1 p-4'>
        {!hasItems ? (
          isLoading ? (
            <DelayedSpinner className='flex justify-center py-12' />
          ) : isError ? (
            <LoadError scope={scope} onRetry={onRetry} className='py-12' />
          ) : (
            <EntryEmpty entry={entry} scope={scope} />
          )
        ) : items.length === 0 ? (
          <p className='py-12 text-center text-sm text-muted-foreground'>
            {`Nothing matches "${query.trim()}".`}
          </p>
        ) : entry.id === 'changes' ? (
          <ChangesList items={items} onOpenArtifact={onOpenArtifact} />
        ) : entry.id === 'links' ? (
          <ul aria-label={label} className='-mx-2 flex flex-col'>
            {items.map(artifact => (
              <LinkRow key={artifact.id} artifact={artifact} onOpen={onOpenArtifact} />
            ))}
          </ul>
        ) : (
          <div className={CARD_GRID}>
            {items.map(artifact => (
              <ArtifactCard key={artifact.id} artifact={artifact} onOpen={onOpenArtifact} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function PanelHome({
  artifacts,
  isLoading,
  isError,
  onRetry,
  scope,
  onOpenArtifact,
  onOpenBrowser,
  sectionRequest,
  onSectionShown,
}: PanelHomeProps): ReactElement {
  const [openEntryId, setOpenEntryId] = useState<HomeEntryId | null>(null);
  const entries = useMemo(
    () =>
      scope === null
        ? []
        : homeEntries(artifacts).filter(
            entry => scope === 'conversation' || CHANNEL_ENTRY_IDS.includes(entry.id),
          ),
    [artifacts, scope],
  );
  const openEntry = entries.find(entry => entry.id === openEntryId) ?? null;
  const changes = entries.find(entry => entry.id === 'changes') ?? null;
  const others = entries.filter(entry => entry.id !== 'changes');

  const requestedEntryId = sectionRequest?.entryId ?? null;
  const requestSeq = sectionRequest?.seq ?? null;
  useEffect(() => {
    if (requestSeq === null || !requestedEntryId) return;
    setOpenEntryId(requestedEntryId);
    onSectionShown();
  }, [requestSeq, requestedEntryId, onSectionShown]);

  const entryRow = (entry: HomeEntry): ReactElement => {
    const rowScope = scope ?? 'conversation';
    const Icon = entryIcon(entry.id, rowScope);
    return (
      <MenuRow
        key={entry.id}
        icon={<Icon className={MENU_ICON} aria-hidden='true' />}
        label={entryLabel(entry.id, rowScope)}
        count={entry.items.length}
        shortcut={ENTRY_SHORTCUTS[entry.id]}
        onClick={() => setOpenEntryId(entry.id)}
        trackName={`HOME_OPEN_${entry.id.toUpperCase()}`}
      />
    );
  };

  return (
    <div data-component='PanelHome' className='h-full overflow-y-auto bg-background'>
      {openEntry ? (
        <EntryView
          key={openEntry.id}
          entry={openEntry}
          scope={scope ?? 'conversation'}
          isLoading={isLoading}
          isError={isError}
          onRetry={onRetry}
          onBack={() => setOpenEntryId(null)}
          onOpenArtifact={onOpenArtifact}
        />
      ) : (
        <div className='flex min-h-full items-center justify-center px-6 py-10'>
          <nav aria-label='Panel home' className='flex w-full max-w-sm flex-col gap-0.5'>
            {changes ? entryRow(changes) : null}
            <MenuRow
              icon={<Globe className={MENU_ICON} aria-hidden='true' />}
              label='Browser'
              shortcut='workspacePanel.browser'
              onClick={() => onOpenBrowser(null)}
              trackName='HOME_OPEN_BROWSER'
            />
            {others.map(entryRow)}
            {scope !== null && isError && artifacts.length === 0 ? (
              <LoadError scope={scope} onRetry={onRetry} className='px-3 pt-4' />
            ) : null}
          </nav>
        </div>
      )}
    </div>
  );
}
