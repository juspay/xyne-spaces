import { useState, type ReactElement, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CALL_AUDIT_RUN_LIMITS } from '@xyne/shared';
import { PlusDefault } from '@xyne/icons';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field/Field';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/Select';
import { useHasResourceAccess, usePermissions } from '@/hooks/usePermissions';
import { runDeskAudit, type AuditDesk } from '@/services/clients/callAuditApi';
import { getApiErrorMessage } from '@/utils/apiError';
import { cn } from '@/utils/classNames';
import { AgentPicker } from './AgentPicker';
import { CALL_AUDIT_TRACK, CALL_RANGES, failedWith, pluralize } from './callAudit.utils';
import { DeskCalls } from './DeskCalls';
import { LoadError } from './LoadError';
import { RuleBookDialog } from './RuleBookDialog';
import { useDeskAudit } from './useDeskAudit';

const FIELD_IDS = {
  desk: 'call-audit-desk',
  ruleBook: 'call-audit-rule-book',
  agents: 'call-audit-agents',
  calls: 'call-audit-calls',
} as const;

interface SelectFieldProps {
  id: string;
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  placeholder?: string;
  error?: string | undefined;
  trackName: string;
  /** Shown beside the select. */
  action?: ReactNode;
  /** Shown under the select. */
  children?: ReactNode;
}

const SelectField = ({
  id,
  label,
  value,
  options,
  onChange,
  placeholder,
  error,
  trackName,
  action,
  children,
}: SelectFieldProps): ReactElement => (
  <Field label={label} htmlFor={id} error={error} className='gap-1.5'>
    <div className='flex gap-2'>
      <Select value={value} onValueChange={onChange} disabled={options.length === 0}>
        <SelectTrigger
          id={id}
          className='w-full min-w-0 [&>span]:truncate'
          aria-invalid={!!error || undefined}
          data-track-category={CALL_AUDIT_TRACK}
          data-track-name={trackName}
        >
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map(option => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {action}
    </div>
    {children}
  </Field>
);

/** Picks the calls and the rule book of an audit run. */
export const DeskAuditForm = ({ desks }: { desks: AuditDesk[] }): ReactElement => {
  const audit = useDeskAudit(desks);
  const [uncheckedIds, setUncheckedIds] = useState<ReadonlySet<string>>(new Set());
  const [showMissing, setShowMissing] = useState(false);
  const canEditRuleBooks = useHasResourceAccess('SUPPORT');
  const canSeeWorkflows = usePermissions().some(({ resourceName }) => resourceName === 'WORKFLOWS');
  const navigate = useNavigate();
  const { workspaceId } = useParams();
  /** The rule book being written; `id` is null for a new one, and stays while the dialog closes. */
  const [editor, setEditor] = useState<{ open: boolean; id: string | null }>({
    open: false,
    id: null,
  });
  const { deskId, ruleBookId, agentIds, setPicks, ruleBooks, agents, calls } = audit;

  const listedCalls = calls.data?.calls ?? [];
  const selectedIds = listedCalls.map(call => call.id).filter(id => !uncheckedIds.has(id));
  const selectedCount = selectedIds.length;

  const missing = {
    desk: deskId ? undefined : 'Pick a desk',
    ruleBook: ruleBookId ? undefined : 'Pick a rule book',
    agents: agentIds.length > 0 ? undefined : 'Pick at least one agent',
  };
  const shownError = (field: keyof typeof missing): string | undefined =>
    showMissing ? missing[field] : undefined;

  const agentsPlaceholder = (): string => {
    if (!deskId) return 'Pick a desk first';
    if (agents.isPending) return 'Loading agents...';
    return agents.data?.length === 0 ? 'No agents' : 'Pick agents';
  };

  const closeEditor = (): void => setEditor(current => ({ ...current, open: false }));
  const handleRuleBookDone = async (savedId: string | null): Promise<void> => {
    // The picker can only show a book that is in its list.
    await ruleBooks.refetch();
    setPicks({ ruleBook: savedId ?? '' });
    closeEditor();
  };

  const run = useMutation({
    mutationFn: (callIds: string[]) => runDeskAudit(deskId, { ruleBookId, callIds }),
    onSuccess: ({ started, runId }, callIds) => {
      const left = callIds.length - started;
      toast.success(`Audit started on ${pluralize(started, 'call')}`, {
        ...(left > 0 && { description: `${pluralize(left, 'call')} could not be audited` }),
        ...(canSeeWorkflows && {
          action: {
            label: 'View run',
            onClick: (): void => void navigate(`/${workspaceId}/workflows/runs/${runId}`),
          },
        }),
      });
    },
    onError: error => {
      toast.error(getApiErrorMessage(error, 'Could not start the audit'));
      // The rule book was deleted meanwhile: take it off the list.
      if (failedWith(error, 404)) void ruleBooks.refetch();
    },
  });

  const handleRun = (): void => {
    const firstMissing = (['desk', 'ruleBook', 'agents'] as const).find(field => missing[field]);
    if (firstMissing || selectedCount === 0) {
      setShowMissing(true);
      if (firstMissing) document.getElementById(FIELD_IDS[firstMissing])?.focus();
      return;
    }
    run.mutate(selectedIds);
  };

  return (
    <>
      <div className='min-h-0 flex-1 overflow-y-auto'>
        <div className='mx-auto flex w-full max-w-[800px] flex-col gap-5 px-4 pb-6 pt-5 md:px-6'>
          <div className='flex flex-col gap-1'>
            <h1 className='text-2xl font-semibold leading-tight tracking-tight text-foreground'>
              Call Audit
            </h1>
            <p className='text-sm text-muted-foreground'>
              Pick recorded calls from a desk and the rule book to check them against
            </p>
          </div>

          <div className='grid grid-cols-1 gap-4 md:grid-cols-2'>
            <SelectField
              id={FIELD_IDS.desk}
              label='Desk'
              value={deskId}
              options={desks.map(desk => ({ value: desk.id, label: desk.name }))}
              onChange={id => setPicks({ desk: id, agents: '' })}
              placeholder='Pick a desk'
              error={shownError('desk')}
              trackName='Open_Desks'
            />

            <SelectField
              id={FIELD_IDS.ruleBook}
              label='Rule book'
              value={ruleBookId}
              options={(ruleBooks.data ?? []).map(book => ({
                value: book.id,
                label: `${book.name} (${pluralize(book.ruleCount, 'rule')})`,
              }))}
              onChange={id => setPicks({ ruleBook: id })}
              placeholder={ruleBooks.isPending ? 'Loading rule books...' : 'Pick a rule book'}
              error={ruleBooks.data?.length ? shownError('ruleBook') : undefined}
              trackName='Open_Rule_Books'
              action={
                canEditRuleBooks && (
                  <>
                    {ruleBookId && (
                      <Button
                        type='button'
                        variant='outline'
                        aria-label='Edit rule book'
                        onClick={() => setEditor({ open: true, id: ruleBookId })}
                        data-track-category={CALL_AUDIT_TRACK}
                        data-track-name='Edit_Rule_Book'
                      >
                        Edit
                      </Button>
                    )}
                    <Button
                      type='button'
                      variant='outline'
                      aria-label='New rule book'
                      onClick={() => setEditor({ open: true, id: null })}
                      data-track-category={CALL_AUDIT_TRACK}
                      data-track-name='New_Rule_Book'
                    >
                      <PlusDefault aria-hidden />
                      New
                    </Button>
                  </>
                )
              }
            >
              {ruleBooks.isLoadingError && (
                <LoadError what='rule books' onRetry={() => void ruleBooks.refetch()} />
              )}
              {ruleBooks.data?.length === 0 && (
                <p
                  className={cn(
                    'text-xs',
                    showMissing ? 'text-destructive' : 'text-muted-foreground',
                  )}
                >
                  No rule books yet.{' '}
                  {canEditRuleBooks
                    ? 'Add one with the rules to check calls against.'
                    : 'A Support admin has to add one first.'}
                </p>
              )}
            </SelectField>

            <Field
              label='Agents'
              htmlFor={FIELD_IDS.agents}
              error={agents.data?.length ? shownError('agents') : undefined}
              className='gap-1.5'
            >
              <AgentPicker
                id={FIELD_IDS.agents}
                agents={agents.data ?? []}
                selectedIds={agentIds}
                onChange={ids => setPicks({ agents: ids.join(',') })}
                placeholder={agentsPlaceholder()}
                invalid={!!shownError('agents')}
              />
              {agents.isLoadingError && (
                <LoadError what='agents' onRetry={() => void agents.refetch()} />
              )}
              {agents.data?.length === 0 && (
                <p className='text-xs text-muted-foreground'>
                  Nobody took a call on this desk in the last {CALL_AUDIT_RUN_LIMITS.days} days.
                </p>
              )}
            </Field>

            <SelectField
              id={FIELD_IDS.calls}
              label='Calls'
              value={audit.callRangeKey}
              options={CALL_RANGES.map(range => ({ value: range.key, label: range.label }))}
              onChange={key => setPicks({ calls: key })}
              trackName='Open_Call_Ranges'
            />
          </div>

          <DeskCalls
            calls={calls}
            hasAgents={agentIds.length > 0}
            agentName={audit.agentName}
            uncheckedIds={uncheckedIds}
            onUncheckedIdsChange={setUncheckedIds}
          />
        </div>
      </div>

      <RuleBookDialog
        open={editor.open}
        ruleBookId={editor.id}
        onClose={closeEditor}
        onDone={handleRuleBookDone}
      />

      <div className='border-t border-border'>
        <div className='mx-auto flex w-full max-w-[800px] items-center justify-end gap-3 px-4 py-3 md:px-6'>
          {showMissing && listedCalls.length > 0 && selectedCount === 0 && (
            <p role='alert' className='text-sm text-destructive'>
              Select at least one call
            </p>
          )}
          <Button
            type='button'
            onClick={handleRun}
            // Until the picked calls are here, the count is not theirs.
            disabled={calls.isLoading || calls.isPlaceholderData}
            loading={run.isPending}
            data-track-category={CALL_AUDIT_TRACK}
            data-track-name='Run_Audit'
          >
            {selectedCount > 0 ? `Run audit on ${pluralize(selectedCount, 'call')}` : 'Run audit'}
          </Button>
        </div>
      </div>
    </>
  );
};
