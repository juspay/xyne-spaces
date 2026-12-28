import { useState, type ReactElement } from 'react';
import { UserQuestionMark } from '@xyne/icons';
import { ChevronDown } from 'lucide-react';
import { UNMATCHED_AGENT } from '@xyne/shared';
import Avatar from '@/components/ui/Avatar/Avatar';
import { Button } from '@/components/ui/Button';
import { SearchableMultiSelect } from '@/components/ui/SearchableMultiSelect/SearchableMultiSelect';
import { cn } from '@/utils/classNames';
import { CALL_AUDIT_TRACK } from './callAudit.utils';
import type { AuditAgent } from './useDeskAudit';

/** The agent's photo; a plain icon for calls matched to nobody. */
export const AgentAvatar = ({ agentId }: { agentId: string }): ReactElement =>
  agentId === UNMATCHED_AGENT ? (
    <UserQuestionMark className='size-5 shrink-0 text-muted-foreground' aria-hidden />
  ) : (
    <Avatar userId={agentId} size='sm' showActiveStatus={false} />
  );

interface AgentPickerProps {
  id: string;
  agents: AuditAgent[];
  selectedIds: string[];
  onChange: (agentIds: string[]) => void;
  /** Shown while nobody is picked. */
  placeholder: string;
  invalid: boolean;
}

export const AgentPicker = ({
  id,
  agents,
  selectedIds,
  onChange,
  placeholder,
  invalid,
}: AgentPickerProps): ReactElement => {
  const [isOpen, setIsOpen] = useState(false);
  const selectedNames = agents
    .filter(agent => selectedIds.includes(agent.id))
    .map(agent => agent.name)
    .join(', ');

  return (
    <SearchableMultiSelect
      options={agents.map(agent => ({
        value: agent.id,
        label: agent.name,
        icon: <AgentAvatar agentId={agent.id} />,
      }))}
      selectedValues={selectedIds}
      onSelectedValuesChange={onChange}
      isOpen={isOpen}
      onOpenChange={setIsOpen}
      searchPlaceholder='Search agents...'
      searchAriaLabel='Search agents'
      listAriaLabel='Agents'
      emptyMessage='No agents found'
      className='w-(--radix-popover-trigger-width)'
      trackCategory={CALL_AUDIT_TRACK}
      trackName='Toggle_Agent'
      trigger={
        <Button
          id={id}
          type='button'
          variant='outline'
          disabled={agents.length === 0}
          aria-invalid={invalid || undefined}
          className='w-full justify-between border-input bg-transparent px-3 font-normal'
          data-track-category={CALL_AUDIT_TRACK}
          data-track-name='Open_Agents'
        >
          <span className={cn('truncate', !selectedNames && 'text-muted-foreground')}>
            {selectedNames || placeholder}
          </span>
          <ChevronDown className='size-4 opacity-50' aria-hidden />
        </Button>
      }
    />
  );
};
