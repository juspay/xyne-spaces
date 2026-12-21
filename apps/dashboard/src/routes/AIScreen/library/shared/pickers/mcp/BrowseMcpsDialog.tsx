import { Fragment, useEffect, useMemo, useState, type ReactElement } from 'react';
import { cn } from '@/utils/classNames';
import { searchByNameThenDescription } from '../../librarySearch';
import { BROWSE_CARD, BROWSE_CARD_IDLE, BROWSE_CARD_SELECTED } from '../../primitives/browseCard';
import { MultipleCrossCancelDefault, PlusDefault } from '@xyne/icons';
import { AGENT_CATEGORIES } from '@/services/claw/agentCategory';
import {
  BrowseDialog,
  handleBrowseDialogOpenChange,
  type FilterOption,
} from '../../primitives/BrowseDialog';
import { Pill } from '../../primitives/Pill';
import { SectionHeading, Separator } from '../../primitives/Section';
import {
  disableEntry,
  enableEntry,
  isEntryEnabled,
  scopeLabel,
  selectedTools,
  type McpCatalogEntry,
  type McpSelection,
} from './mcpCatalog';
import { connectStrategyFor } from './mcpConnectionService';
import { useMcpCredentialFields } from './useMcpCredentialFields';
import { McpChip } from './McpChip';
import { McpIdentity } from './McpIdentity';
import { McpDetailPanel } from './McpDetailPanel';
import type { SuggestedMcp } from './useMcpSuggestions';
import { Button } from '@/components/ui/Button';

const POPULAR_LIMIT = 4;

interface EntryState {
  enabled: boolean;
  selectedCount: number;
}

interface ConnectionState {
  needed: boolean;
  connected: boolean;
  orgCovered: boolean;
}

const connectionLabel = (connection: ConnectionState): string =>
  connection.connected
    ? 'Connected'
    : connection.orgCovered
      ? 'Available via org'
      : 'Not connected';

function mcpSearchFields(entry: McpCatalogEntry) {
  return {
    name: entry.label,
    description: entry.description,
    ...(entry.slug && entry.slug !== entry.label ? { aliases: [entry.slug] as const } : {}),
    extras: entry.tools.map(tool => tool.name.replace(/_/g, ' ')),
  };
}

function entrySummary(entry: McpCatalogEntry, state: EntryState): string {
  if (entry.description) return entry.description;
  if (!entry.selectable) return 'Connect this integration to load its tools';
  return state.enabled
    ? `${state.selectedCount} of ${entry.tools.length} tools selected`
    : `${entry.tools.length} tools available`;
}

const McpCard = ({
  entry,
  state,
  connection,
  onOpen,
  onToggle,
}: {
  entry: McpCatalogEntry;
  state: EntryState;
  connection: ConnectionState;
  onOpen: () => void;
  onToggle: () => void;
}): ReactElement => (
  <div className='group relative min-w-0'>
    <button
      type='button'
      onClick={onOpen}
      data-track-category='Claw Agents'
      data-track-name='Create agent v2: open MCP detail'
      className={cn(BROWSE_CARD, state.enabled ? BROWSE_CARD_SELECTED : BROWSE_CARD_IDLE)}
    >
      <span className={cn('flex w-full items-center gap-2', entry.selectable && 'pr-7')}>
        <McpIdentity
          label={entry.label}
          iconType={entry.iconType}
          trailing={
            <>
              <Pill tone={entry.scope === 'global' ? 'success' : 'neutral'}>
                {scopeLabel(entry.scope)}
              </Pill>
              {connection.needed && (
                <Pill tone={connection.connected || connection.orgCovered ? 'success' : 'warning'}>
                  {connectionLabel(connection)}
                </Pill>
              )}
            </>
          }
        />
      </span>
      <span className='w-full truncate text-xs leading-4 tracking-[-0.24px] text-muted-foreground'>
        {entrySummary(entry, state)}
      </span>
    </button>

    {entry.selectable && (
      <Button
        variant='ghost'
        size='iconSm'
        type='button'
        onClick={onToggle}
        aria-label={`${state.enabled ? 'Remove' : 'Add'} ${entry.label}`}
        title={state.enabled ? `Remove ${entry.label}` : `Add all ${entry.label} tools`}
        data-track-category='Claw Agents'
        data-track-name='Create agent v2: quick toggle MCP'
        className='absolute right-4 top-4 flex items-center justify-center opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 size-7'
      >
        {state.enabled ? (
          <MultipleCrossCancelDefault className='size-4' aria-hidden />
        ) : (
          <PlusDefault className='size-4' aria-hidden />
        )}
      </Button>
    )}
  </div>
);

interface BrowseMcpsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  catalog: readonly McpCatalogEntry[];
  connectedServerIds: ReadonlySet<string>;
  orgCoveredServerIds?: ReadonlySet<string>;
  initialSlug?: string | null;
  loading: boolean;
  isError: boolean;
  onRetry: () => void;
  selection: McpSelection;
  onSelectionChange: (next: McpSelection) => void;
  suggested: readonly SuggestedMcp[];
}

export function BrowseMcpsDialog({
  open,
  onOpenChange,
  catalog,
  connectedServerIds,
  orgCoveredServerIds,
  initialSlug,
  loading,
  isError,
  onRetry,
  selection,
  onSelectionChange,
  suggested,
}: BrowseMcpsDialogProps): ReactElement {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [openSlug, setOpenSlug] = useState<string | null>(null);
  const { fieldsFor } = useMcpCredentialFields();

  useEffect(() => {
    if (open) setOpenSlug(initialSlug ?? null);
  }, [open, initialSlug]);

  const openEntry = catalog.find(entry => entry.slug === openSlug) ?? null;

  const entryStates = useMemo(() => {
    const states = new Map<string, EntryState>();
    for (const entry of catalog) {
      const count = selectedTools(selection, entry).length;
      states.set(entry.slug, { enabled: count > 0, selectedCount: count });
    }
    return states;
  }, [catalog, selection]);

  const stateOf = (entry: McpCatalogEntry): EntryState =>
    entryStates.get(entry.slug) ?? { enabled: false, selectedCount: 0 };

  // Mirrors what McpDetailPanel decides, so a card and its detail never
  // disagree about whether a connector still needs a key.
  const connectionOf = (entry: McpCatalogEntry): ConnectionState => {
    const server = entry.server;
    if (!server) return { needed: false, connected: false, orgCovered: false };
    return {
      needed: connectStrategyFor(server) === 'oauth' || fieldsFor(server).length > 0,
      connected: connectedServerIds.has(server.id),
      orgCovered: !!orgCoveredServerIds?.has(server.id),
    };
  };

  const q = query.trim();
  const searchFiltered = useMemo(
    () => searchByNameThenDescription(catalog, q, mcpSearchFields),
    [catalog, q],
  );

  const filterOptions = useMemo<readonly FilterOption[]>(
    () => [
      { id: null, label: 'All' },
      ...AGENT_CATEGORIES.filter(definition =>
        searchFiltered.some(entry => entry.category === definition.id),
      ).map(definition => ({ id: definition.id as string, label: definition.label })),
    ],
    [searchFiltered],
  );

  const effectiveCategory =
    category && filterOptions.some(option => option.id === category) ? category : null;

  const sections = useMemo(() => {
    const scoped = effectiveCategory
      ? searchFiltered.filter(entry => entry.category === effectiveCategory)
      : searchFiltered;

    const groups: Array<{ key: string; label: string; entries: McpCatalogEntry[] }> = [];

    if (!q && !effectiveCategory) {
      const popular = [...scoped]
        .filter(entry => entry.usageCount > 0)
        .sort((a, b) => b.usageCount - a.usageCount)
        .slice(0, POPULAR_LIMIT);
      if (popular.length > 0) groups.push({ key: 'popular', label: 'Popular', entries: popular });
    }

    for (const definition of AGENT_CATEGORIES) {
      const entries = scoped.filter(entry => entry.category === definition.id);
      if (entries.length > 0) groups.push({ key: definition.id, label: definition.label, entries });
    }
    return groups;
  }, [searchFiltered, effectiveCategory, q]);

  const selectedEntries = useMemo(
    () => catalog.filter(entry => isEntryEnabled(selection, entry)),
    [catalog, selection],
  );
  const suggestedChips = useMemo(
    () => suggested.filter(match => !isEntryEnabled(selection, match.entry)),
    [suggested, selection],
  );

  const toggleEntry = (entry: McpCatalogEntry): void =>
    onSelectionChange(
      isEntryEnabled(selection, entry)
        ? disableEntry(catalog, selection, entry)
        : enableEntry(catalog, selection, entry),
    );

  const hasChips = selectedEntries.length > 0 || suggestedChips.length > 0;

  return (
    <BrowseDialog
      open={open}
      onOpenChange={next =>
        handleBrowseDialogOpenChange(next, onOpenChange, () => {
          setQuery('');
          setCategory(null);
          setOpenSlug(null);
        })
      }
      title='Browse MCPs'
      description='Search and select the MCP integrations this agent can use.'
      testId='browse-mcps-dialog'
      {...(openEntry && {
        detail: {
          label: openEntry.label,
          onBack: () => setOpenSlug(null),
          content: (
            <McpDetailPanel
              entry={openEntry}
              catalog={catalog}
              selection={selection}
              onSelectionChange={onSelectionChange}
              connected={!!openEntry.server && connectedServerIds.has(openEntry.server.id)}
              orgCovered={!!openEntry.server && !!orgCoveredServerIds?.has(openEntry.server.id)}
            />
          ),
        },
      })}
      query={query}
      onQueryChange={setQuery}
      filterOptions={filterOptions}
      activeFilter={effectiveCategory}
      onFilterChange={setCategory}
      chips={
        hasChips ? (
          <div className='flex flex-wrap gap-2 px-2'>
            {selectedEntries.map(entry => (
              <McpChip
                key={`selected-${entry.slug}`}
                label={entry.label}
                iconType={entry.iconType}
                selected
                onOpen={() => setOpenSlug(entry.slug)}
                onToggle={() => onSelectionChange(disableEntry(catalog, selection, entry))}
              />
            ))}
            {suggestedChips.map(match => (
              <McpChip
                key={`suggested-${match.entry.slug}`}
                label={match.entry.label}
                iconType={match.entry.iconType}
                selected={false}
                onToggle={() =>
                  onSelectionChange(enableEntry(catalog, selection, match.entry, match.tools))
                }
              />
            ))}
          </div>
        ) : null
      }
      loading={loading}
      isError={isError}
      onRetry={onRetry}
      emptyMessage={
        sections.length === 0
          ? q
            ? `No integrations match “${query.trim()}”.`
            : 'No integrations available yet.'
          : null
      }
    >
      {sections.map((section, index) => (
        <Fragment key={section.key}>
          {index > 0 && <Separator className='px-2.5' />}
          <section className='flex flex-col gap-2'>
            <SectionHeading label={section.label} className='px-2.5' />
            <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
              {section.entries.map(entry => (
                <McpCard
                  key={`${section.key}-${entry.slug}`}
                  entry={entry}
                  state={stateOf(entry)}
                  connection={connectionOf(entry)}
                  onOpen={() => setOpenSlug(entry.slug)}
                  onToggle={() => toggleEntry(entry)}
                />
              ))}
            </div>
          </section>
        </Fragment>
      ))}
    </BrowseDialog>
  );
}
