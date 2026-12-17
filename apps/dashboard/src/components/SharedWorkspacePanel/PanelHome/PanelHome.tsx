import { useMemo, useState, type KeyboardEvent, type ReactElement } from 'react';
import { Globe, Search } from 'lucide-react';
import { formatRelativeTime } from '../../../utils/dateUtils';
import { homePageFor } from '../../../utils/browserAddress';
import { DelayedSpinner } from '../../ui/DelayedSpinner';
import { artifactKindIcon, artifactKindLabel } from '../../AIScreen/Workspace/artifactKinds';
import { homeItems } from '../SharedWorkspacePanel.utils';
import type { PanelHomeProps } from './PanelHome.types';

const TRACK = 'SHARED_WORKSPACE_PANEL';

const CARD_GRID = 'grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-x-4 gap-y-5';
const CARD =
  'group flex min-w-0 flex-col gap-2.5 rounded-xl text-left outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-background';
const CARD_TILE =
  'flex aspect-[16/10] w-full items-center justify-center rounded-xl bg-muted transition-colors group-hover:bg-border/70';
const CARD_ICON = 'size-6 text-muted-foreground/70';
const CARD_TEXT = 'flex min-w-0 flex-col gap-0.5 px-0.5';
const CARD_TITLE = 'truncate text-sm font-medium text-foreground';
const CARD_META = 'truncate text-xs text-muted-foreground';

function createdLabel(createdAt: string): string {
  const relative = formatRelativeTime(new Date(createdAt));
  return `Created ${relative === 'Just now' ? 'just now' : relative}`;
}

export function PanelHome({
  artifacts,
  isLoading,
  isError,
  showConversationItems,
  onOpenArtifact,
  onOpenBrowser,
}: PanelHomeProps): ReactElement {
  const [query, setQuery] = useState('');
  const items = useMemo(() => homeItems(artifacts, query), [artifacts, query]);
  const hasAny = artifacts.length > 0;
  const placeholder = showConversationItems
    ? 'Search this conversation, or enter a URL'
    : 'Enter a URL or search the web';

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Escape' && query) {
      event.preventDefault();
      event.stopPropagation();
      setQuery('');
      return;
    }
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const url = homePageFor(query);
    if (url) {
      onOpenBrowser(url);
      return;
    }
    const first = items[0];
    if (first) onOpenArtifact(first.id);
  };

  return (
    <div data-component='PanelHome' className='h-full overflow-y-auto bg-background'>
      <div className='mx-auto flex w-full max-w-2xl flex-col gap-8 px-6 pb-10 pt-16'>
        <label className='flex h-12 items-center gap-3 rounded-2xl border border-border bg-background px-4 transition-colors focus-within:border-ring'>
          <Search className='size-4 shrink-0 text-muted-foreground' aria-hidden='true' />
          <input
            value={query}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder={placeholder}
            aria-label={placeholder}
            className='min-w-0 flex-1 bg-transparent text-sm text-foreground outline-hidden placeholder:text-muted-foreground'
            data-track-category={TRACK}
            data-track-name='HOME_SEARCH'
          />
        </label>

        <section className='flex flex-col gap-3'>
          <h3 className='text-sm text-muted-foreground'>Open</h3>
          <div className={CARD_GRID}>
            <button
              type='button'
              onClick={() => onOpenBrowser(null)}
              className={CARD}
              data-track-category={TRACK}
              data-track-name='HOME_OPEN_BROWSER'
            >
              <span className={CARD_TILE}>
                <Globe className={CARD_ICON} aria-hidden='true' />
              </span>
              <span className={CARD_TEXT}>
                <span className={CARD_TITLE}>Browser</span>
                <span className={CARD_META}>Open a web page</span>
              </span>
            </button>
          </div>
        </section>

        {showConversationItems ? (
          <section className='flex flex-col gap-3'>
            <h3 className='text-sm text-muted-foreground'>
              In this conversation{hasAny ? ` · ${items.length}` : ''}
            </h3>
            {isLoading && !hasAny ? (
              <DelayedSpinner className='flex justify-center py-6' />
            ) : isError && !hasAny ? (
              <p className='text-sm text-muted-foreground'>
                {"Couldn't load this conversation's items."}
              </p>
            ) : !hasAny ? (
              <p className='text-sm text-muted-foreground'>
                Files, apps, pages and changes the agent makes here will show up here.
              </p>
            ) : items.length === 0 ? (
              <p className='text-sm text-muted-foreground'>{`Nothing matches "${query.trim()}".`}</p>
            ) : (
              <div className={CARD_GRID}>
                {items.map(artifact => (
                  <button
                    key={artifact.id}
                    type='button'
                    onClick={() => onOpenArtifact(artifact.id)}
                    title={artifact.title}
                    className={CARD}
                    data-track-category={TRACK}
                    data-track-name='HOME_OPEN_ARTIFACT'
                  >
                    <span className={CARD_TILE}>{artifactKindIcon(artifact.kind, CARD_ICON)}</span>
                    <span className={CARD_TEXT}>
                      <span className={CARD_TITLE}>{artifact.title}</span>
                      <span className={CARD_META}>
                        {artifactKindLabel(artifact.kind)} · {createdLabel(artifact.createdAt)}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        ) : null}
      </div>
    </div>
  );
}
