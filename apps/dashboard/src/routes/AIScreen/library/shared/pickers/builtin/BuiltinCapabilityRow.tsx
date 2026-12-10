import { useMemo, useState, type ReactElement } from 'react';
import { Ai01, Tools } from '@xyne/icons';
import { Tooltip } from '@/components/ui/Tooltip/Tooltip';
import { DotGridLoader } from '../mcp/DotGridLoader';
import { BrowseBuiltinToolsDialog } from './BrowseBuiltinToolsDialog';
import { BuiltinChip } from './BuiltinChip';
import {
  CapabilitySection,
  SuggestedRow,
  toolCountMeta,
  type CapabilityItem,
} from '../CapabilitySection';
import { humanizeToolName } from '../mcp/mcpCatalog';
import {
  disableEntry,
  enableEntry,
  isEntryEnabled,
  selectedTools,
  type BuiltinSelection,
} from './builtinCatalog';
import { useBuiltinCatalog } from './useBuiltinCatalog';
import { useBuiltinSuggestions } from './useBuiltinSuggestions';

interface BuiltinCapabilityRowProps {
  selection: BuiltinSelection;
  onSelectionChange: (next: BuiltinSelection) => void;
  suggestContext: { systemPrompt: string; description: string };
  showSuggestions?: boolean;
  shown?: boolean;
  openSignal?: number;
}

export function BuiltinCapabilityRow({
  selection,
  onSelectionChange,
  suggestContext,
  showSuggestions = true,
  shown,
  openSignal,
}: BuiltinCapabilityRowProps): ReactElement {
  const [browseOpen, setBrowseOpen] = useState(false);
  const [browseSource, setBrowseSource] = useState<string | null>(null);
  const { entries, loading, isError, refetch } = useBuiltinCatalog();
  const suggestions = useBuiltinSuggestions(entries, suggestContext);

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
            Couldn&apos;t suggest tools{suggestions.error ? ` — ${suggestions.error}` : ''}
          </span>
          <button
            type='button'
            onClick={suggestions.run}
            data-track-category='Claw Agents'
            data-track-name='Create agent v2: retry built-in suggestions'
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
        data-track-name='Create agent v2: suggest built-in tools'
        className='flex items-center gap-1.5 rounded-lg px-1 py-0.5 text-xs leading-5 tracking-[-0.24px] text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-50'
      >
        <Ai01 className='size-3.5 shrink-0' aria-hidden />
        {suggestions.status === 'ready' ? 'Suggest again' : 'Suggest tools'}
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

  const openBrowse = (source: string | null): void => {
    setBrowseSource(source);
    setBrowseOpen(true);
  };

  const items = selectedEntries.map((entry): CapabilityItem => {
    const picked = selectedTools(selection, entry);
    return {
      key: entry.source,
      name: entry.label,
      meta: toolCountMeta(picked.length, entry.tools.length),
      tools: picked.map(tool => ({
        key: tool.slug,
        name: humanizeToolName(tool.name),
        description: tool.description,
      })),
      edit: { label: 'Change tools', onClick: () => openBrowse(entry.source) },
    };
  });

  const suggestionNote =
    suggestedChips.length > 0 ? (
      <SuggestedRow>
        {suggestedChips.map(match => (
          <BuiltinChip
            key={`suggested-${match.entry.source}`}
            label={match.entry.label}
            selected={false}
            onToggle={() => onSelectionChange(enableEntry(selection, match.entry, match.tools))}
          />
        ))}
      </SuggestedRow>
    ) : suggestions.status === 'ready' && suggestions.suggested.length === 0 ? (
      <p className='text-xs text-muted-foreground'>
        No built-in tool matched this agent — add one yourself from the full list.
      </p>
    ) : null;

  return (
    <CapabilitySection
      icon={<Tools className='size-4' />}
      title='Built-in tools'
      hint='Tools that come with Xyne and need no setup, like reading and writing files.'
      addLabel='Add built-in tools'
      onAdd={() => openBrowse(null)}
      trackName='Create agent v2: browse built-in tools'
      emptyLabel='Choose built-in tools'
      items={items}
      onRemove={item => {
        const entry = entries.find(candidate => candidate.source === item.key);
        if (entry) onSelectionChange(disableEntry(selection, entry));
      }}
      shown={shown}
      openSignal={openSignal}
      {...(showSuggestions ? { headerAction: renderSuggestAction() } : {})}
      below={suggestionNote}
    >
      <BrowseBuiltinToolsDialog
        open={browseOpen}
        onOpenChange={next => {
          setBrowseOpen(next);
          if (!next) setBrowseSource(null);
        }}
        initialSource={browseSource}
        catalog={entries}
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
