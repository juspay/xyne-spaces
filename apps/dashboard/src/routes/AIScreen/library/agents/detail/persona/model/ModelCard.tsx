import { useState, type ReactElement } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ChevronDown, PencilEditLine } from '@xyne/icons';
import { Loader2 } from 'lucide-react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/Select/index';
import { clawAgentDetailKey } from '@/hooks/useClawAgentDetail';
import { updateClawAgent } from '@/services/claw/clawAuthAgentsService';
import { clawErrorText } from '@/services/claw/clawRequest';
import {
  PROVIDER_DISPLAY,
  THINKING_OPTIONS,
  validateModelProvider,
} from '@/services/claw/modelProviderConfig';
import type { Agent } from '@/services/claw/clawAuthAgentTypes';
import {
  DetailCard,
  DetailRow,
  DetailSection,
  DetailLockedNote,
  DetailValue,
  ReadOnlyBadge,
} from '../../../../shared/primitives/DetailPrimitives';
import { ProviderOrderDialog } from './ProviderOrderDialog';
import {
  applyModelCard,
  AUTOMATION_OPTIONS,
  ALWAYS_ON_OPTIONS,
  readModelCardDraft,
  SUBAGENT_OPTIONS,
  type ModelCardDraft,
} from './modelConfig';

const RowSelect = <T extends string>({
  value,
  options,
  editable,
  onChange,
  label,
  trackName,
}: {
  value: T;
  options: ReadonlyArray<{ value: string; label: string }>;
  editable: boolean;
  onChange: (next: T) => void;
  label: string;
  trackName: string;
}): ReactElement =>
  !editable ? (
    <DetailValue>{options.find(o => o.value === value)?.label ?? value}</DetailValue>
  ) : (
    <Select value={value} onValueChange={next => onChange(next as T)}>
      <SelectTrigger
        size='sm'
        aria-label={label}
        data-track-category='Claw Agents'
        data-track-name={trackName}
        className='h-9 w-auto min-w-0 gap-2 rounded-[10px]'
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent align='end'>
        {options.map(option => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

const DEFAULT_THINKING = 'default';
const THINKING_ROWS = THINKING_OPTIONS.map(o => ({
  value: o.value || DEFAULT_THINKING,
  label: o.label,
}));

/** Commits on blur so a half-typed number is never saved; key resets it after a save or rollback. */
const AdvancedInput = ({
  value,
  editable,
  placeholder,
  label,
  trackName,
  inputMode,
  onCommit,
}: {
  value: string;
  editable: boolean;
  placeholder: string;
  label: string;
  trackName: string;
  inputMode?: 'decimal' | 'numeric';
  onCommit: (next: string) => void;
}): ReactElement =>
  !editable ? (
    <DetailValue>{value || placeholder}</DetailValue>
  ) : (
    <input
      key={value}
      defaultValue={value}
      placeholder={placeholder}
      aria-label={label}
      inputMode={inputMode}
      onBlur={e => {
        const next = e.target.value.trim();
        if (next !== value) onCommit(next);
      }}
      onKeyDown={e => {
        if (e.key === 'Enter') e.currentTarget.blur();
      }}
      data-track-category='Claw Agents'
      data-track-name={trackName}
      className='h-9 w-44 rounded-[10px] border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-1 focus:ring-ring'
    />
  );

export function ModelCard({ agent, canEdit }: { agent: Agent; canEdit: boolean }): ReactElement {
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [orderOpen, setOrderOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const draft = readModelCardDraft(agent.config);

  const persist = async (next: ModelCardDraft, successMessage: string): Promise<void> => {
    if (saving) return;
    const invalid = validateModelProvider(next);
    if (invalid) {
      toast.error(invalid);
      return;
    }
    setSaving(true);
    const previous = agent;
    const config = applyModelCard(agent.config, next);
    queryClient.setQueryData(clawAgentDetailKey(agent.slug), { ...agent, config });
    try {
      const updated = await updateClawAgent(agent.slug, { config });
      queryClient.setQueryData(clawAgentDetailKey(agent.slug), updated);
      toast.success(successMessage);
    } catch (err) {
      queryClient.setQueryData(clawAgentDetailKey(agent.slug), previous);
      toast.error(clawErrorText(err, 'Could not update the model settings'));
    } finally {
      setSaving(false);
    }
  };

  const providerLabel =
    draft.providerOrder.length > 0
      ? draft.providerOrder.map(key => PROVIDER_DISPLAY[key] ?? key).join(', ')
      : 'Spaces platform model';

  return (
    <DetailSection
      label='Model'
      info='Which provider answers, and when'
      {...(canEdit ? {} : { trailing: <ReadOnlyBadge /> })}
    >
      <DetailCard>
        {!canEdit && (
          <DetailLockedNote>
            Only the owner, a contributor, or an admin can change the model settings.
          </DetailLockedNote>
        )}
        <DetailRow title='Providers' hint='Top to bottom order'>
          {saving && (
            <Loader2 className='size-3.5 animate-spin text-muted-foreground' aria-hidden />
          )}
          <DetailValue>{providerLabel}</DetailValue>
          {canEdit && (
            <button
              type='button'
              onClick={() => setOrderOpen(true)}
              aria-label='Edit provider order'
              data-track-category='Claw Agents'
              data-track-name='Agent detail v2: edit provider order'
              className='flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'
            >
              <PencilEditLine className='size-4' aria-hidden />
            </button>
          )}
        </DetailRow>

        <DetailRow title='Applies To' hint='When the provider order takes effect'>
          <RowSelect
            value={draft.alwaysOn ? 'always' : 'upgrade'}
            options={ALWAYS_ON_OPTIONS}
            editable={canEdit && !saving}
            label="When to use the agent's premium provider"
            trackName='Agent detail v2: set provider applies-to'
            onChange={next =>
              void persist({ ...draft, alwaysOn: next === 'always' }, 'Provider policy updated')
            }
          />
        </DetailRow>

        <DetailRow title='Subagents' hint='A per-subagent override always wins over this'>
          <RowSelect
            value={draft.subagentMode}
            options={SUBAGENT_OPTIONS}
            editable={canEdit && !saving}
            label='Which provider subagents run on'
            trackName='Agent detail v2: set subagent provider'
            onChange={next =>
              void persist(
                { ...draft, subagentMode: next === 'parent' ? 'parent' : 'spaces' },
                'Subagent routing updated',
              )
            }
          />
        </DetailRow>

        <DetailRow
          title='Automated runs'
          hint='Scheduled jobs, automations and error-pipeline runs'
        >
          <RowSelect
            value={draft.automationMode}
            options={AUTOMATION_OPTIONS}
            editable={canEdit && !saving}
            label='Which provider automation and scheduled runs use'
            trackName='Agent detail v2: set automation provider'
            onChange={next =>
              void persist(
                { ...draft, automationMode: next === 'platform' ? 'platform' : 'chat' },
                'Automated runs updated',
              )
            }
          />
        </DetailRow>

        <button
          type='button'
          onClick={() => setAdvancedOpen(open => !open)}
          aria-expanded={advancedOpen}
          data-track-category='Claw Agents'
          data-track-name='Agent detail v2: toggle model advanced'
          className='flex w-full items-center justify-between px-4 py-3 text-sm font-medium leading-5 text-foreground transition-colors hover:bg-muted/40'
        >
          Advanced
          <ChevronDown
            className={`size-4 text-muted-foreground transition-transform ${advancedOpen ? 'rotate-180' : ''}`}
            aria-hidden
          />
        </button>
        {advancedOpen && (
          <div className='border-t border-border'>
            <DetailRow title='Model' hint='Only for runs served by Spaces'>
              <AdvancedInput
                value={draft.model}
                editable={canEdit && !saving}
                placeholder='Platform default'
                label='Model id'
                trackName='Agent detail v2: set model id'
                onCommit={next => void persist({ ...draft, model: next }, 'Model updated')}
              />
            </DetailRow>
            <DetailRow title='Temperature' hint='0 to 1; needs thinking off'>
              <AdvancedInput
                value={draft.temperature}
                editable={canEdit && !saving}
                placeholder='Provider default'
                label='Temperature'
                inputMode='decimal'
                trackName='Agent detail v2: set temperature'
                onCommit={next =>
                  void persist({ ...draft, temperature: next }, 'Temperature updated')
                }
              />
            </DetailRow>
            <DetailRow title='Thinking' hint='Reasoning effort per step'>
              <RowSelect
                value={draft.thinkingLevel || DEFAULT_THINKING}
                options={THINKING_ROWS}
                editable={canEdit && !saving}
                label='Thinking level'
                trackName='Agent detail v2: set thinking level'
                onChange={next =>
                  void persist(
                    { ...draft, thinkingLevel: next === DEFAULT_THINKING ? '' : next },
                    'Thinking updated',
                  )
                }
              />
            </DetailRow>
            <DetailRow title='Max output tokens' hint='1024 to 64000' last>
              <AdvancedInput
                value={draft.maxTokens}
                editable={canEdit && !saving}
                placeholder='Platform default'
                label='Max output tokens'
                inputMode='numeric'
                trackName='Agent detail v2: set max tokens'
                onCommit={next => void persist({ ...draft, maxTokens: next }, 'Max tokens updated')}
              />
            </DetailRow>
          </div>
        )}
      </DetailCard>

      <ProviderOrderDialog
        open={orderOpen}
        onOpenChange={setOrderOpen}
        order={draft.providerOrder}
        localHarnessModels={draft.localHarnessModels}
        saving={saving}
        onSave={next => {
          void persist(
            {
              ...draft,
              providerOrder: next.providerOrder,
              localHarnessModels: next.localHarnessModels,
            },
            'Provider order updated',
          ).then(() => setOrderOpen(false));
        }}
      />
    </DetailSection>
  );
}
