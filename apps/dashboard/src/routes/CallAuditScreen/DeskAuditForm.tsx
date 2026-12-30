import { useState, type ReactElement } from 'react';
import { useNavigate, useOutletContext } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CALL_AUDIT_RUN_LIMITS } from '@xyne/shared';
import { PlusDefault } from '@xyne/icons';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field/Field';
import { SegmentedToggle } from '@/components/ui/SegmentedToggle/SegmentedToggle';
import { useHasResourceAccess } from '@/hooks/usePermissions';
import {
  CALL_AUDIT_QUERY_KEYS,
  runDeskAudit,
  type AuditDesk,
} from '@/services/clients/callAuditApi';
import { getApiErrorMessage } from '@/utils/apiError';
import { cn } from '@/utils/classNames';
import { AgentPicker } from './AgentPicker';
import { auditResultPath } from './auditResults.utils';
import {
  CALL_AUDIT_TRACK,
  CALL_RANGES,
  failedWith,
  pluralize,
  ROOM_FOR_PHONE_NAV,
} from './callAudit.utils';
import { CallAuditHeader } from './CallAuditHeader';
import { DeskCalls } from './DeskCalls';
import { LoadError } from './LoadError';
import { RuleBookDialog } from './RuleBookDialog';
import { SelectField } from './SelectField';
import { UploadedRecordings } from './UploadedRecordings';
import { useDeskAudit, type AuditSource } from './useDeskAudit';
import { useRecordingUploads } from './useRecordingUploads';
import { useUploadedRecordings } from './useUploadedRecordings';

const FIELD_IDS = {
  desk: 'call-audit-desk',
  ruleBook: 'call-audit-rule-book',
  agents: 'call-audit-agents',
  calls: 'call-audit-calls',
  recordings: 'call-audit-choose-recordings',
} as const;

const SOURCES: { value: AuditSource; label: string }[] = [
  { value: 'calls', label: 'Desk calls' },
  { value: 'uploads', label: 'Uploaded recordings' },
];

/** Picks what an audit takes, the desk's calls or recordings uploaded for it, and the rule book. Then runs it. */
export default function DeskAuditForm(): ReactElement {
  const desks = useOutletContext<AuditDesk[]>();
  const audit = useDeskAudit(desks);
  const [uncheckedIds, setUncheckedIds] = useState<ReadonlySet<string>>(new Set());
  const [showMissing, setShowMissing] = useState(false);
  const canEditRuleBooks = useHasResourceAccess('SUPPORT');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  /** The rule book being written; `id` is null for a new one, and stays while the dialog closes. */
  const [editor, setEditor] = useState<{ open: boolean; id: string | null }>({
    open: false,
    id: null,
  });
  const { deskId, ruleBookId, agentIds, source, setPicks, ruleBooks, agents, calls } = audit;
  const fromUploads = source === 'uploads';
  const recordings = useUploadedRecordings(fromUploads ? deskId : '');
  const uploads = useRecordingUploads(deskId, recordings.limits, recordings.addUploaded);

  const listedCalls = calls.data?.calls ?? [];
  const pickedIds = fromUploads
    ? recordings.pickedIds
    : listedCalls.map(call => call.id).filter(id => !uncheckedIds.has(id));
  const noun = fromUploads ? 'recording' : 'call';
  const hasNoRecordings = recordings.recordings?.length === 0 && !uploads.isUploading;

  const missing = {
    desk: deskId ? undefined : 'Pick a desk',
    ruleBook: ruleBookId ? undefined : 'Pick a rule book',
    agents: fromUploads || agentIds.length > 0 ? undefined : 'Pick at least one agent',
  };
  /** What keeps the picked ones from being audited. Where nothing is listed at all, the list itself says why. */
  const pickProblem = (): string | null => {
    if (fromUploads && uploads.isUploading) return 'Wait for the uploads to finish';
    if (fromUploads && hasNoRecordings) return 'Upload a recording first';
    if (fromUploads ? !recordings.recordings : listedCalls.length === 0) return null;
    if (pickedIds.length === 0) return `Select at least one ${noun}`;
    const { calls: most } = CALL_AUDIT_RUN_LIMITS;
    return pickedIds.length > most ? `One audit takes up to ${most} ${noun}s` : null;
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
    mutationFn: (picked: { ids: string[]; areUploads: boolean }) =>
      runDeskAudit(deskId, {
        ruleBookId,
        ...(picked.areUploads ? { recordingIds: picked.ids } : { callIds: picked.ids }),
      }),
    onSuccess: ({ started, runId }, { ids, areUploads }) => {
      const left = ids.length - started;
      if (left > 0) {
        toast.warning(`${pluralize(left, areUploads ? 'recording' : 'call')} could not be audited`);
      }
      void queryClient.invalidateQueries({ queryKey: CALL_AUDIT_QUERY_KEYS.deskAudits(deskId) });
      void navigate(auditResultPath(runId));
    },
    onError: (error, { areUploads }) => {
      toast.error(getApiErrorMessage(error, 'Could not start the audit'));
      // The rule book was deleted meanwhile: take it off the list.
      if (failedWith(error, 404)) void ruleBooks.refetch();
      // So were the recordings, by another manager.
      if (failedWith(error, 409) && areUploads) recordings.refetch();
    },
  });

  const handleRun = (): void => {
    const firstMissing = (['desk', 'ruleBook', 'agents'] as const).find(field => missing[field]);
    if (firstMissing || pickedIds.length === 0 || pickProblem()) {
      setShowMissing(true);
      const toFocus = firstMissing ?? (fromUploads && hasNoRecordings ? 'recordings' : null);
      if (toFocus) document.getElementById(FIELD_IDS[toFocus])?.focus();
      return;
    }
    run.mutate({ ids: pickedIds, areUploads: fromUploads });
  };
  const problem = showMissing ? pickProblem() : null;

  return (
    <>
      <div className='min-h-0 flex-1 overflow-y-auto'>
        <div className='mx-auto flex w-full max-w-[800px] flex-col gap-5 px-4 pb-6 pt-5 md:px-6'>
          <CallAuditHeader active='new' />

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
          </div>

          <Field label='Audit' className='gap-1.5'>
            <SegmentedToggle
              options={SOURCES}
              value={source}
              onChange={value => setPicks({ source: value === 'uploads' ? value : '' })}
              // Taller than it is by itself: each option is then 24 pixels to press, and more.
              className='h-8 self-start'
              tone='primary'
              trackCategory={CALL_AUDIT_TRACK}
              trackPrefix='Audit_Source'
            />
          </Field>

          {fromUploads ? (
            <UploadedRecordings
              deskName={desks.find(desk => desk.id === deskId)?.name}
              chooseButtonId={FIELD_IDS.recordings}
              recordings={recordings}
              uploads={uploads}
            />
          ) : (
            <>
              <div className='grid grid-cols-1 gap-4 md:grid-cols-2'>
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
            </>
          )}
        </div>
      </div>

      <RuleBookDialog
        open={editor.open}
        ruleBookId={editor.id}
        onClose={closeEditor}
        onDone={handleRuleBookDone}
      />

      <div className='border-t border-border'>
        <div
          className={cn(
            'mx-auto flex w-full max-w-[800px] items-center justify-end gap-3 px-4 py-3 md:px-6',
            ROOM_FOR_PHONE_NAV,
          )}
        >
          {problem && (
            <p role='alert' className='text-sm text-destructive'>
              {problem}
            </p>
          )}
          <Button
            type='button'
            onClick={handleRun}
            // Until what can be picked is here, the count is not right.
            disabled={
              fromUploads
                ? !!deskId && !recordings.recordings && !recordings.isLoadingError
                : calls.isLoading || calls.isPlaceholderData
            }
            loading={run.isPending}
            data-track-category={CALL_AUDIT_TRACK}
            data-track-name='Run_Audit'
          >
            {pickedIds.length > 0
              ? `Run audit on ${pluralize(pickedIds.length, noun)}`
              : 'Run audit'}
          </Button>
        </div>
      </div>
    </>
  );
}
