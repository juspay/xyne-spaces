import { useMemo, useState, type ReactElement } from 'react';
import { GraduationHat } from '@xyne/icons';
import { CapabilitySection, type CapabilityItem } from '../CapabilitySection';
import { BrowseSkillsDialog } from './BrowseSkillsDialog';
import { disableSkill, isSkillSelected } from './skillCatalog';
import { useSkillCatalog } from './useSkillCatalog';

interface SkillsCapabilityRowProps {
  selectedIds: readonly string[];
  onChange: (next: string[]) => void;
  shown?: boolean;
  openSignal?: number;
}

export function SkillsCapabilityRow({
  selectedIds,
  onChange,
  shown,
  openSignal,
}: SkillsCapabilityRowProps): ReactElement {
  const [browseOpen, setBrowseOpen] = useState(false);
  const [browseId, setBrowseId] = useState<string | null>(null);
  const { entries, loading, isError, refetch } = useSkillCatalog();

  const selectedEntries = useMemo(
    () => entries.filter(entry => isSkillSelected(selectedIds, entry)),
    [entries, selectedIds],
  );

  const items = selectedEntries.map(
    (entry): CapabilityItem => ({
      key: entry.id,
      name: entry.label,
      description: entry.description,
      edit: {
        label: 'Details',
        onClick: (): void => {
          setBrowseId(entry.id);
          setBrowseOpen(true);
        },
      },
    }),
  );

  return (
    <CapabilitySection
      icon={<GraduationHat className='size-4' />}
      title='Skills'
      hint='Saved how-to guides it follows for specific kinds of work.'
      addLabel='Add skill'
      onAdd={() => {
        setBrowseId(null);
        setBrowseOpen(true);
      }}
      trackName='Create agent v2: browse skills'
      emptyLabel='Choose skills'
      items={items}
      shown={shown}
      openSignal={openSignal}
      onRemove={item => {
        const entry = entries.find(candidate => candidate.id === item.key);
        if (entry) onChange(disableSkill(selectedIds, entry));
      }}
    >
      <BrowseSkillsDialog
        open={browseOpen}
        onOpenChange={next => {
          setBrowseOpen(next);
          if (!next) setBrowseId(null);
        }}
        initialId={browseId}
        catalog={entries}
        loading={loading}
        isError={isError}
        onRetry={refetch}
        selectedIds={selectedIds}
        onChange={onChange}
      />
    </CapabilitySection>
  );
}
