import { useMemo, useState, type ReactElement } from 'react';
import { FolderDefault } from '@xyne/icons';
import { useClawKnowledgeBaseTree } from '@/hooks/useClawKnowledgeBaseTree';
import type { KbSelection } from '@/services/claw/clawKnowledgeBaseTypes';
import { CapabilitySection, type CapabilityItem } from '../CapabilitySection';
import { BrowseKnowledgeDialog } from './BrowseKnowledgeDialog';
import { buildKbIndex, describeGrants, removeGrant, type KbScope } from './knowledgeCatalog';

interface KnowledgeCapabilityRowProps {
  scope: KbScope;
  onScopeChange: (next: KbScope) => void;
  grants: KbSelection[];
  onGrantsChange: (next: KbSelection[]) => void;
  shown?: boolean;
  openSignal?: number;
}

export function KnowledgeCapabilityRow({
  scope,
  onScopeChange,
  grants,
  onGrantsChange,
  shown,
  openSignal,
}: KnowledgeCapabilityRowProps): ReactElement {
  const [browseOpen, setBrowseOpen] = useState(false);
  const tree = useClawKnowledgeBaseTree();

  const labels = useMemo(() => {
    const index = buildKbIndex(tree.data?.collections ?? []);
    return describeGrants(grants, index);
  }, [tree.data?.collections, grants]);

  // "Each person's own access" is a choice, not a grant, so it shows as its own row.
  const USER_SCOPE_KEY = 'user-scope';
  const change = { label: 'Change', onClick: (): void => setBrowseOpen(true) };
  const items: CapabilityItem[] =
    scope === 'USER'
      ? [
          {
            key: USER_SCOPE_KEY,
            name: 'Each person’s own access',
            description: 'It reads whatever the person using it can read.',
            edit: change,
          },
        ]
      : labels.map(grant => ({
          key: grant.key,
          name: grant.label,
          description: grant.detail ?? '',
          edit: change,
        }));

  return (
    <CapabilitySection
      icon={<FolderDefault className='size-4' />}
      title='Knowledge'
      hint='Documents and folders it can read to answer questions.'
      addLabel='Add knowledge'
      onAdd={() => setBrowseOpen(true)}
      trackName='Create agent v2: browse knowledge'
      emptyLabel='Choose documents and folders'
      items={items}
      shown={shown}
      openSignal={openSignal}
      onRemove={item => {
        if (item.key === USER_SCOPE_KEY) {
          onScopeChange('COLLECTIONS');
          return;
        }
        const grant = labels.find(candidate => candidate.key === item.key);
        if (grant) onGrantsChange(removeGrant(grants, grant.selection));
      }}
    >
      <BrowseKnowledgeDialog
        open={browseOpen}
        onOpenChange={setBrowseOpen}
        scope={scope}
        onScopeChange={onScopeChange}
        grants={grants}
        onGrantsChange={onGrantsChange}
      />
    </CapabilitySection>
  );
}
