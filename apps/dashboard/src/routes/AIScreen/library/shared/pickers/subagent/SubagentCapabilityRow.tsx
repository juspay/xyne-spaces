import { useMemo, useState, type ReactElement } from 'react';
import { Ai01, UserBot } from '@xyne/icons';
import { Tooltip } from '@/components/ui/Tooltip/Tooltip';
import { DotGridLoader } from '../mcp/DotGridLoader';
import { CapabilitySection, SuggestedRow, type CapabilityItem } from '../CapabilitySection';
import { BrowseSubagentsDialog } from './BrowseSubagentsDialog';
import { SubagentChip } from './SubagentChip';
import {
  disableSubagent,
  enableSubagent,
  isSubagentSelected,
  type SubagentSelection,
} from './subagentCatalog';
import { useSubagentCatalog } from './useSubagentCatalog';
import { useSubagentSuggestions } from './useSubagentSuggestions';

interface SubagentCapabilityRowProps {
  selection: SubagentSelection;
  onSelectionChange: (next: SubagentSelection) => void;
  suggestContext: { systemPrompt: string; description: string };
  showSuggestions?: boolean;
  shown?: boolean;
  openSignal?: number;
}

export function SubagentCapabilityRow({
  selection,
  onSelectionChange,
  suggestContext,
  showSuggestions = true,
  shown,
  openSignal,
}: SubagentCapabilityRowProps): ReactElement {
  const [browseOpen, setBrowseOpen] = useState(false);
  const [browseName, setBrowseName] = useState<string | null>(null);
  const { entries, loading, isError, refetch } = useSubagentCatalog();
  const suggestions = useSubagentSuggestions(entries, suggestContext);

  const selectedEntries = useMemo(
    () => entries.filter(entry => isSubagentSelected(selection, entry)),
    [entries, selection],
  );
  const suggestedChips = useMemo(
    () => suggestions.suggested.filter(entry => !isSubagentSelected(selection, entry)),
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
            Couldn&apos;t suggest subagents{suggestions.error ? ` — ${suggestions.error}` : ''}
          </span>
          <button
            type='button'
            onClick={suggestions.run}
            data-track-category='Claw Agents'
            data-track-name='Create agent v2: retry subagent suggestions'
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
        data-track-name='Create agent v2: suggest subagents'
        className='flex items-center gap-1.5 rounded-lg px-1 py-0.5 text-xs leading-5 tracking-[-0.24px] text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-50'
      >
        <Ai01 className='size-3.5 shrink-0' aria-hidden />
        {suggestions.status === 'ready' ? 'Suggest again' : 'Suggest subagents'}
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

  const items = selectedEntries.map(
    (entry): CapabilityItem => ({
      key: entry.name,
      name: entry.name,
      description: entry.description,
      edit: {
        label: 'Details',
        onClick: (): void => {
          setBrowseName(entry.name);
          setBrowseOpen(true);
        },
      },
    }),
  );

  const suggestionNote =
    suggestedChips.length > 0 ? (
      <SuggestedRow>
        {suggestedChips.map(entry => (
          <SubagentChip
            key={`suggested-${entry.name}`}
            label={entry.name}
            selected={false}
            onToggle={() => onSelectionChange(enableSubagent(selection, entry))}
          />
        ))}
      </SuggestedRow>
    ) : suggestions.status === 'ready' && suggestions.suggested.length === 0 ? (
      <p className='text-xs text-muted-foreground'>
        No subagent matched this agent — add one yourself from the full list.
      </p>
    ) : null;

  return (
    <CapabilitySection
      icon={<UserBot className='size-4' />}
      title='Subagents'
      hint='Specialist helpers it can hand a whole task to.'
      addLabel='Add subagent'
      onAdd={() => {
        setBrowseName(null);
        setBrowseOpen(true);
      }}
      trackName='Create agent v2: browse subagents'
      emptyLabel='Choose subagents'
      items={items}
      onRemove={item => {
        const entry = entries.find(candidate => candidate.name === item.key);
        if (entry) onSelectionChange(disableSubagent(selection, entry));
      }}
      shown={shown}
      openSignal={openSignal}
      {...(showSuggestions ? { headerAction: renderSuggestAction() } : {})}
      below={suggestionNote}
    >
      <BrowseSubagentsDialog
        open={browseOpen}
        onOpenChange={next => {
          setBrowseOpen(next);
          if (!next) setBrowseName(null);
        }}
        initialName={browseName}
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
