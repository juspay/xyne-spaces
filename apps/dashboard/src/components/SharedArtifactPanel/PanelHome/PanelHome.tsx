import { useMemo, useState, type KeyboardEvent, type ReactElement } from 'react';
import { Globe, Search } from 'lucide-react';
import { formatRelativeTime } from '../../../utils/dateUtils';
import { homePageFor } from '../../../utils/browserAddress';
import { DelayedSpinner } from '../../ui/DelayedSpinner';
import { artifactKindIcon, artifactKindLabel } from '../../AIScreen/Workspace/artifactKinds';
import { homeSections } from '../SharedArtifactPanel.utils';
import type { PanelHomeProps } from './PanelHome.types';

const TRACK = 'SHARED_ARTIFACT_PANEL';

export function PanelHome({
  artifacts,
  isLoading,
  isError,
  showConversationItems,
  onOpenArtifact,
  onOpenBrowser,
}: PanelHomeProps): ReactElement {
  const [query, setQuery] = useState('');
  const sections = useMemo(() => homeSections(artifacts, query), [artifacts, query]);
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
    const first = sections[0]?.artifacts[0];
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
          <div className='grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3'>
            <button
              type='button'
              onClick={() => onOpenBrowser(null)}
              className='flex h-24 flex-col justify-between rounded-2xl bg-secondary/60 p-4 text-left transition-colors hover:bg-secondary'
              data-track-category={TRACK}
              data-track-name='HOME_OPEN_BROWSER'
            >
              <Globe className='size-4 text-muted-foreground' aria-hidden='true' />
              <span className='text-sm font-medium text-foreground'>Browser</span>
            </button>
          </div>
        </section>

        {showConversationItems ? (
          <section className='flex flex-col gap-3'>
            <h3 className='text-sm text-muted-foreground'>In this conversation</h3>
            {isLoading && !hasAny ? (
              <DelayedSpinner className='flex justify-center py-6' />
            ) : isError && !hasAny ? (
              <p className='text-sm text-muted-foreground'>
                {"Couldn't load this conversation's items."}
              </p>
            ) : !hasAny ? (
              <p className='text-sm text-muted-foreground'>
                Files, apps, pages and changes the agent makes here will show up in this list.
              </p>
            ) : sections.length === 0 ? (
              <p className='text-sm text-muted-foreground'>{`Nothing matches "${query.trim()}".`}</p>
            ) : (
              <div className='flex flex-col gap-4'>
                {sections.map(section => (
                  <div key={section.id} className='flex flex-col'>
                    {sections.length > 1 && (
                      <p className='px-2 pb-1 text-xs text-muted-foreground'>{section.label}</p>
                    )}
                    {section.artifacts.map(artifact => (
                      <button
                        key={artifact.id}
                        type='button'
                        onClick={() => onOpenArtifact(artifact.id)}
                        title={artifact.title}
                        className='flex min-w-0 items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-secondary/60'
                        data-track-category={TRACK}
                        data-track-name='HOME_OPEN_ARTIFACT'
                      >
                        {artifactKindIcon(artifact.kind, 'size-4 shrink-0 text-muted-foreground')}
                        <span className='min-w-0 flex-1 truncate text-sm text-foreground'>
                          {artifact.title}
                        </span>
                        <span className='shrink-0 text-xs text-muted-foreground'>
                          {artifactKindLabel(artifact.kind)} ·{' '}
                          {formatRelativeTime(new Date(artifact.updatedAt))}
                        </span>
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </section>
        ) : null}
      </div>
    </div>
  );
}
