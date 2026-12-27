import { useState, type ReactElement } from 'react';
import { Bot } from '@xyne/icons';
import { BrowseCallableAgentsDialog } from './BrowseCallableAgentsDialog';
import { CapabilitySection, type CapabilityItem } from '../CapabilitySection';
import { useCallableAgents } from './useCallableAgents';

interface CallableAgentCapabilityRowProps {
  agentId: string;
  agentSlug: string;
  agentOwnerUserId: string | null;
  selected: string[];
  onSelectedChange: (next: string[]) => void;
  shown?: boolean;
  openSignal?: number;
}

export function CallableAgentCapabilityRow({
  agentId,
  agentSlug,
  agentOwnerUserId,
  selected,
  onSelectedChange,
  shown,
  openSignal,
}: CallableAgentCapabilityRowProps): ReactElement {
  const [browseOpen, setBrowseOpen] = useState(false);
  const [browseSlug, setBrowseSlug] = useState<string | null>(null);
  const callable = useCallableAgents({
    agentId,
    agentSlug,
    agentOwnerUserId,
    selected,
    onSelectedChange,
  });

  const openBrowse = (slug: string | null): void => {
    setBrowseSlug(slug);
    setBrowseOpen(true);
  };

  const items = callable.catalog
    .filter(entry => entry.status !== null)
    .map(
      (entry): CapabilityItem => ({
        key: entry.slug,
        name: entry.name,
        ...(entry.status === 'pending' ? { meta: 'Waiting for approval' } : {}),
        edit: { label: 'Details', onClick: () => openBrowse(entry.slug) },
      }),
    );

  return (
    <CapabilitySection
      icon={<Bot className='size-4' />}
      title='Agents'
      hint='Hand a whole task to another agent, once its owner approves.'
      addLabel='Add agent'
      onAdd={() => openBrowse(null)}
      trackName='Create agent v2: browse callable agents'
      emptyLabel='Choose agents it can hand work to'
      items={items}
      onRemove={item => callable.remove(item.key)}
      shown={shown}
      openSignal={openSignal}
    >
      <BrowseCallableAgentsDialog
        open={browseOpen}
        onOpenChange={next => {
          setBrowseOpen(next);
          if (!next) setBrowseSlug(null);
        }}
        initialSlug={browseSlug}
        catalog={callable.catalog}
        loading={callable.loading}
        isError={callable.isError}
        onRetry={callable.refetch}
        busySlug={callable.busySlug}
        onAdd={callable.add}
        onRemove={callable.remove}
      />
    </CapabilitySection>
  );
}
