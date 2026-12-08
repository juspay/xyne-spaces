import { useMemo, useState, type ReactElement } from 'react';
import { Ai01, PluginAddonDefault } from '@xyne/icons';
import { Tooltip } from '@/components/ui/Tooltip/Tooltip';
import {
  CapabilitySection,
  SuggestedRow,
  toolCountMeta,
  type CapabilityItem,
} from '../CapabilitySection';
import {
  disableEntry,
  enableEntry,
  humanizeToolName,
  isEntryEnabled,
  selectedTools,
  type McpSelection,
} from './mcpCatalog';
import { BrowseMcpsDialog } from './BrowseMcpsDialog';
import { DotGridLoader } from './DotGridLoader';
import { McpChip } from './McpChip';
import { useMcpCatalog } from './useMcpCatalog';
import { useMcpSuggestions } from './useMcpSuggestions';

interface McpCapabilityRowProps {
  selection: McpSelection;
  onSelectionChange: (next: McpSelection) => void;
  suggestContext: { systemPrompt: string; description: string };
  showSuggestions?: boolean;
  shown?: boolean;
  openSignal?: number;
}

export function McpCapabilityRow({
  selection,
  onSelectionChange,
  suggestContext,
  showSuggestions = true,
  shown,
  openSignal,
}: McpCapabilityRowProps): ReactElement {
  const [browseOpen, setBrowseOpen] = useState(false);
  const [browseSlug, setBrowseSlug] = useState<string | null>(null);
  const { entries, connectedServerIds, orgCoveredServerIds, loading, isError, refetch } =
    useMcpCatalog();
  const suggestions = useMcpSuggestions(entries, suggestContext);

  const selectedEntries = useMemo(
    () => entries.filter(entry => isEntryEnabled(selection, entry)),
    [entries, selection],
  );
  const suggestedChips = useMemo(
    () => suggestions.suggested.filter(match => !isEntryEnabled(selection, match.entry)),
    [suggestions.suggested, selection],
  );

  const renderSuggestAction = (): ReactElement => {
    if (suggestions.status === 'loading') {
      return (
        <span className='flex items-center gap-2'>
          <DotGridLoader />
          <span className='text-xs leading-5 tracking-[-0.24px] text-muted-foreground'>
            Loading suggestions
          </span>
        </span>
      );
    }

    if (suggestions.status === 'error') {
      return (
        <span className='flex items-center gap-2 text-xs leading-5 tracking-[-0.24px]'>
          <span className='text-muted-foreground'>
            Couldn&apos;t suggest MCPs{suggestions.error ? ` — ${suggestions.error}` : ''}
          </span>
          <button
            type='button'
            onClick={suggestions.run}
            data-track-category='Claw Agents'
            data-track-name='Create agent v2: retry MCP suggestions'
            className='font-medium text-foreground underline-offset-2 hover:underline'
          >
            Try again
          </button>
        </span>
      );
    }

    const action = (
      <button
        type='button'
        onClick={suggestions.run}
        disabled={!suggestions.canRun || loading}
        data-track-category='Claw Agents'
        data-track-name='Create agent v2: suggest MCPs'
        className='flex items-center gap-1.5 rounded-lg px-1 py-0.5 text-xs leading-5 tracking-[-0.24px] text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-50'
      >
        <Ai01 className='size-3.5 shrink-0' aria-hidden />
        {suggestions.status === 'ready' ? 'Suggest again' : 'Suggest MCPs'}
      </button>
    );

    return suggestions.canRun ? (
      action
    ) : (
      <Tooltip side='top' content='Describe what this agent does first'>
        <span className='inline-flex'>{action}</span>
      </Tooltip>
    );
  };

  const openBrowse = (slug: string | null): void => {
    setBrowseSlug(slug);
    setBrowseOpen(true);
  };

  // Each app says which of its tools are on, so picking three of forty never reads as all forty.
  const items = selectedEntries.map((entry): CapabilityItem => {
    const picked = selectedTools(selection, entry);
    return {
      key: entry.slug,
      iconType: entry.iconType,
      name: entry.label,
      meta: toolCountMeta(picked.length, entry.tools.length),
      tools: picked.map(tool => ({
        key: tool.slug,
        name: humanizeToolName(tool.name),
        description: tool.description,
      })),
      edit: { label: 'Change tools', onClick: () => openBrowse(entry.slug) },
    };
  });

  // Suggestions sit under the chips; "none matched" only shows after a run.
  const suggestionNote =
    suggestedChips.length > 0 ? (
      <SuggestedRow>
        {suggestedChips.map(match => (
          <McpChip
            key={`suggested-${match.entry.slug}`}
            label={match.entry.label}
            iconType={match.entry.iconType}
            selected={false}
            onToggle={() =>
              onSelectionChange(enableEntry(entries, selection, match.entry, match.tools))
            }
          />
        ))}
      </SuggestedRow>
    ) : suggestions.status === 'ready' && suggestions.suggested.length === 0 ? (
      <p className='text-xs text-muted-foreground'>
        No app matched this agent — add one yourself from the full list.
      </p>
    ) : null;

  return (
    <CapabilitySection
      icon={<PluginAddonDefault className='size-4' />}
      title='MCP'
      hint='MCP connectors, like GitHub, Jira or Google, that it can read from or act in.'
      addLabel='Add MCP connector'
      onAdd={() => openBrowse(null)}
      trackName='Create agent v2: browse MCPs'
      emptyLabel='Choose connectors, like GitHub or Jira'
      items={items}
      onRemove={item => {
        const entry = entries.find(candidate => candidate.slug === item.key);
        if (entry) onSelectionChange(disableEntry(entries, selection, entry));
      }}
      shown={shown}
      openSignal={openSignal}
      {...(showSuggestions ? { headerAction: renderSuggestAction() } : {})}
      below={suggestionNote}
    >
      <BrowseMcpsDialog
        open={browseOpen}
        onOpenChange={next => {
          setBrowseOpen(next);
          if (!next) setBrowseSlug(null);
        }}
        initialSlug={browseSlug}
        catalog={entries}
        connectedServerIds={connectedServerIds}
        orgCoveredServerIds={orgCoveredServerIds}
        loading={loading}
        isError={isError}
        onRetry={refetch}
        selection={selection}
        onSelectionChange={onSelectionChange}
        suggested={suggestions.suggested}
      />
    </CapabilitySection>
  );
}
