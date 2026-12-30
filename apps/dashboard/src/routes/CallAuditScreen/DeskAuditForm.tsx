import { useState, type ReactElement } from 'react';
import { useNavigate, useOutletContext } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CALL_AUDIT_RUN_LIMITS } from '@xyne/shared';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field/Field';
import {
  CALL_AUDIT_QUERY_KEYS,
  runDeskAudit,
  runRecordingsAudit,
  type AuditDesk,
} from '@/services/clients/callAuditApi';
import { getApiErrorMessage } from '@/utils/apiError';
import { cn } from '@/utils/classNames';
import { AgentPicker } from './AgentPicker';
import { auditResultPath } from './auditResults.utils';
import { AuditSourcePicker } from './AuditSourcePicker';
import { CALL_AUDIT_TRACK, failedWith, pluralize, ROOM_FOR_PHONE_NAV } from './callAudit.utils';
import { CallAuditHeader } from './CallAuditHeader';
import { CallsPicker } from './CallsPicker';
import { DeskCalls } from './DeskCalls';
import { LoadError } from './LoadError';
import { RuleBookDialog } from './RuleBookDialog';
import { RuleBookField } from './RuleBookField';
import { SelectField } from './SelectField';
import { UploadedRecordings } from './UploadedRecordings';
import { useDeskAudit } from './useDeskAudit';
import { useRecordingUploads } from './useRecordingUploads';
import { useUploadedRecordings } from './useUploadedRecordings';

const FIELD_IDS = {
  desk: 'call-audit-desk',
  agents: 'call-audit-agents',
  recordings: 'call-audit-choose-recordings',
  ruleBook: 'call-audit-rule-book',
} as const;

/** Picks what an audit takes, a desk's calls or the user's own recordings, and the rule book. Then runs it. */
export default function DeskAuditForm(): ReactElement {
  const desks = useOutletContext<AuditDesk[]>();
  const audit = useDeskAudit(desks);
  const [uncheckedIds, setUncheckedIds] = useState<ReadonlySet<string>>(new Set());
  const [showMissing, setShowMissing] = useState(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  /** The rule book being written; `id` is null for a new one, and stays while the dialog closes. */
  const [editor, setEditor] = useState<{ open: boolean; id: string | null }>({
    open: false,
    id: null,
  });
  const { deskId, ruleBookId, agentIds, source, callsBy, setPicks, ruleBooks, agents, calls } =
    audit;
  const fromUploads = source === 'uploads';
  const recordings = useUploadedRecordings({ enabled: fromUploads });
  const uploads = useRecordingUploads(recordings.limits, recordings.addUploaded);

  const listedCalls = calls.data?.calls ?? [];
  const pickedIds = fromUploads
    ? recordings.pickedIds
    : listedCalls.map(call => call.id).filter(id => !uncheckedIds.has(id));
  const noun = fromUploads ? 'recording' : 'call';
  const hasNoRecordings =
    fromUploads && recordings.recordings?.length === 0 && !uploads.isUploading;

  const missing = {
    desk: fromUploads || deskId ? undefined : 'Pick a desk',
    agents: fromUploads || agentIds.length > 0 ? undefined : 'Pick at least one agent',
    recordings: hasNoRecordings ? 'Upload a recording first' : undefined,
    ruleBook: ruleBookId ? undefined : 'Pick a rule book',
  };
  /** What keeps the picked ones from being audited. Where nothing is listed at all, the list itself says why. */
  const pickProblem = (): string | null => {
    if (fromUploads && uploads.isUploading) return 'Wait for the uploads to finish';
    if (missing.recordings) return missing.recordings;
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
    mutationFn: ({ ids, areUploads }: { ids: string[]; areUploads: boolean }) =>
      areUploads
        ? runRecordingsAudit({ ruleBookId, recordingIds: ids })
        : runDeskAudit(deskId, { ruleBookId, callIds: ids }),
    onSuccess: ({ started, runId }, { ids, areUploads }) => {
      const left = ids.length - started;
      if (left > 0) {
        toast.warning(`${pluralize(left, areUploads ? 'recording' : 'call')} could not be audited`);
      }
      void queryClient.invalidateQueries({
        queryKey: CALL_AUDIT_QUERY_KEYS.audits(areUploads ? null : deskId),
      });
      void navigate(auditResultPath(runId));
    },
    onError: (error, { areUploads }) => {
      toast.error(getApiErrorMessage(error, 'Could not start the audit'));
      // The rule book was deleted meanwhile: take it off the list.
      if (failedWith(error, 404)) void ruleBooks.refetch();
      // So were the recordings, in another tab.
      if (failedWith(error, 409) && areUploads) recordings.refetch();
    },
  });

  const handleRun = (): void => {
    const firstMissing = (['desk', 'agents', 'recordings', 'ruleBook'] as const).find(
      field => missing[field],
    );
    if (firstMissing || pickedIds.length === 0 || pickProblem()) {
      setShowMissing(true);
      if (firstMissing) document.getElementById(FIELD_IDS[firstMissing])?.focus();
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

          <AuditSourcePicker
            value={source}
            onChange={picked => setPicks({ source: picked === 'uploads' ? picked : '' })}
          />

          {fromUploads ? (
            <UploadedRecordings
              chooseButtonId={FIELD_IDS.recordings}
              recordings={recordings}
              uploads={uploads}
            />
          ) : (
            <div className='flex flex-col gap-4'>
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
              </div>

              <CallsPicker
                callsBy={callsBy}
                callsPerAgent={audit.callsPerAgent}
                dates={audit.dates}
                setPicks={setPicks}
              />

              <DeskCalls
                calls={calls}
                hasDesk={!!deskId}
                hasAgents={agentIds.length > 0}
                byDate={callsBy === 'date'}
                agentName={audit.agentName}
                uncheckedIds={uncheckedIds}
                onUncheckedIdsChange={setUncheckedIds}
              />
            </div>
          )}
        </div>
      </div>

      <RuleBookDialog
        open={editor.open}
        ruleBookId={editor.id}
        fallbackFocusId={FIELD_IDS.ruleBook}
        onClose={closeEditor}
        onDone={handleRuleBookDone}
      />

      <div className='border-t border-border'>
        <div
          className={cn(
            'mx-auto flex w-full max-w-[800px] flex-wrap items-center gap-3 px-4 py-3 md:flex-nowrap md:px-6',
            ROOM_FOR_PHONE_NAV,
          )}
        >
          <RuleBookField
            id={FIELD_IDS.ruleBook}
            ruleBooks={ruleBooks}
            value={ruleBookId}
            onChange={id => setPicks({ ruleBook: id })}
            onWrite={id => setEditor({ open: true, id })}
            error={shownError('ruleBook')}
          />
          <p role='alert' className='min-w-0 flex-1 text-right text-xs text-destructive'>
            {problem}
          </p>
          <Button
            type='button'
            className='shrink-0'
            onClick={handleRun}
            // Until what can be picked is here, the count is not right.
            disabled={
              fromUploads
                ? !recordings.recordings && !recordings.isLoadingError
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
