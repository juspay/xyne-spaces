import { ReactElement, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { DeleteDustbin02, PencilEdit, ShieldCheck, SparkleAi01 } from '@xyne/icons';
import { Button } from '@/components/ui/Button';
import { Switch } from '@/components/ui/Switch';
import { Skeleton } from '@/components/ui/Skeleton';
import { Radio, RadioGroup } from '@/components/ui/RadioGroup';
import { cn } from '@/utils/classNames';
import { DetailCard } from '@/routes/AIScreen/library/shared/primitives/DetailPrimitives';
import { SettingCardHeader } from '../components/SettingCardHeader';
import { ConfirmDialog } from '@/components/ClawAgents/ConfirmDialog';
import { useDigitalTwinRange } from '@/components/ClawAgents/digitalTwin/useDigitalTwinRange';
import { DateRangeInputs } from '../components/DateRangeInputs';
import {
  useClawDigitalTwinStatus,
  useDeleteDigitalTwinMemories,
  useUpdateDigitalTwinSettings,
} from '@/hooks/useClawDigitalTwin';

const MAX_SUFFIX_LEN = 500;
const MIN_SCORE = 0.7;
const MAX_SCORE = 1;
const SCORE_STEP = 0.05;

const DigitalTwinSettingsTab = (): ReactElement => {
  const { data: status, isLoading } = useClawDigitalTwinStatus();
  const updateMutation = useUpdateDigitalTwinSettings();
  const deleteMutation = useDeleteDigitalTwinMemories();
  const delRange = useDigitalTwinRange('backfill', false);
  const [delScope, setDelScope] = useState<'all' | 'range'>('all');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const deleting = deleteMutation.isPending || !!status?.memoryDeleteInProgress;
  const rangeInvalid = delScope === 'range' && !delRange.range;

  const initialSuffix = status?.responseSuffix ?? '';
  const initialAuto = status?.memoryApprovalMode === 'auto';
  const initialScore = status?.memoryAutoApproveMinScore ?? 0.9;

  const [suffix, setSuffix] = useState(initialSuffix);
  const [auto, setAuto] = useState(initialAuto);
  const [score, setScore] = useState(initialScore);

  useEffect(() => {
    setSuffix(status?.responseSuffix ?? '');
    setAuto(status?.memoryApprovalMode === 'auto');
    setScore(status?.memoryAutoApproveMinScore ?? 0.9);
  }, [status?.responseSuffix, status?.memoryApprovalMode, status?.memoryAutoApproveMinScore]);

  const charCount = suffix.length;
  const dirty =
    suffix.trim() !== initialSuffix.trim() ||
    auto !== initialAuto ||
    (auto && score !== initialScore);

  const save = (): void => {
    updateMutation.mutate(
      {
        responseSuffix: suffix || null,
        memoryApprovalMode: auto ? 'auto' : 'manual',
        ...(auto ? { memoryAutoApproveMinScore: score } : {}),
      },
      { onSuccess: () => toast.success('Settings saved') },
    );
  };

  if (isLoading && !status) {
    return (
      <div className='flex w-full flex-col gap-3'>
        <Skeleton className='h-56 w-full rounded-2xl' />
        <Skeleton className='h-28 w-full rounded-2xl' />
      </div>
    );
  }

  const fillPct = ((score - MIN_SCORE) / (MAX_SCORE - MIN_SCORE)) * 100;

  return (
    <div className='flex w-full flex-col gap-3'>
      <DetailCard>
        <SettingCardHeader
          icon={PencilEdit}
          title='Response suffix'
          description='Appended to every reply your Twin sends on your behalf. Leave blank to post replies as-is.'
          trailing={
            <span
              className={cn(
                'shrink-0 text-xs tabular-nums',
                charCount >= MAX_SUFFIX_LEN ? 'text-status-pending' : 'text-muted-foreground',
              )}
            >
              {charCount} / {MAX_SUFFIX_LEN}
            </span>
          }
        />
        <div className='flex flex-col gap-4 p-4'>
          <textarea
            value={suffix}
            onChange={e => setSuffix(e.target.value.slice(0, MAX_SUFFIX_LEN))}
            placeholder='Sent by my Digital Twin · may contain mistakes'
            rows={3}
            maxLength={MAX_SUFFIX_LEN}
            data-track-category='Claw Agents'
            data-track-name='Digital Twin response suffix'
            className='w-full resize-none rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-hidden'
          />
          {suffix.trim().length > 0 && (
            <div className='rounded-lg border border-border bg-muted/40 p-3'>
              <p className='mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground'>
                Preview
              </p>
              <p className='whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground'>
                <span>[your Twin&apos;s reply]</span>
                {'\n\n'}
                <span className='text-primary'>{suffix.trim()}</span>
              </p>
            </div>
          )}
        </div>
      </DetailCard>

      <DetailCard>
        <SettingCardHeader
          icon={SparkleAi01}
          title='When to reply'
          description='Decides which mentions your Twin answers.'
        />
        <div className='p-4'>
          <RadioGroup
            value={status?.respondPolicy ?? 'always'}
            onChange={v => updateMutation.mutate({ respondPolicy: v as 'always' | 'learned' })}
            disabled={updateMutation.isPending}
          >
            <Radio
              value='always'
              subtext='Replies to every mention.'
              data-track-category='Claw Agents'
              data-track-name='Digital Twin reply policy: always'
            >
              Always
            </Radio>
            <Radio
              value='learned'
              subtext='Replies only where you usually would, learned from your own behaviour.'
              data-track-category='Claw Agents'
              data-track-name='Digital Twin reply policy: learned'
            >
              Learned from my behaviour
            </Radio>
          </RadioGroup>
        </div>
      </DetailCard>

      <DetailCard>
        <SettingCardHeader
          icon={ShieldCheck}
          title='Memory approval'
          description={
            auto
              ? 'High-confidence memories are saved automatically. Lower-confidence ones still wait for your review.'
              : 'Every memory waits in your review queue until you approve it.'
          }
          divided={auto}
          trailing={
            <span data-person-only className='contents'>
              <Switch
                checked={auto}
                onCheckedChange={setAuto}
                aria-label='Auto-approve high-confidence memories'
              />
            </span>
          }
        />
        <div className='flex flex-col gap-4 p-4 empty:hidden'>
          {auto && (
            <div data-person-only className='rounded-lg border border-border bg-muted/40 p-4'>
              <div className='mb-3 flex items-center justify-between gap-3 text-xs'>
                <span className='text-muted-foreground'>Auto-approve at or above</span>
                <span className='tabular-nums text-foreground'>{score.toFixed(2)}</span>
              </div>
              <input
                type='range'
                min={MIN_SCORE}
                max={MAX_SCORE}
                step={SCORE_STEP}
                value={score}
                onChange={e => setScore(Number(e.target.value))}
                data-track-category='Claw Agents'
                data-track-name='Digital Twin auto-approve threshold'
                style={{
                  background: `linear-gradient(to right, hsl(var(--primary)) ${fillPct}%, hsl(var(--border)) ${fillPct}%)`,
                }}
                className='h-1.5 w-full cursor-pointer appearance-none rounded-full [&::-moz-range-thumb]:size-3.5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-primary [&::-webkit-slider-thumb]:-mt-1 [&::-webkit-slider-thumb]:size-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary'
              />
              <div className='mt-3 flex items-center justify-between gap-3 text-xs text-muted-foreground'>
                <span>{MIN_SCORE.toFixed(2)} · more memories</span>
                <span>{MAX_SCORE.toFixed(2)} · only the surest</span>
              </div>
            </div>
          )}
        </div>
      </DetailCard>

      <DetailCard className='border-destructive/30'>
        <SettingCardHeader
          icon={DeleteDustbin02}
          title='Delete memories'
          description='Permanently removes what your Twin has learned about you. This cannot be undone.'
        />
        <div className='flex flex-col gap-4 p-4'>
          <RadioGroup
            value={delScope}
            onChange={v => setDelScope(v as 'all' | 'range')}
            disabled={deleting}
          >
            <Radio
              value='all'
              subtext='Every saved memory and pending suggestion.'
              data-track-category='Claw Agents'
              data-track-name='Digital Twin delete scope: all'
            >
              All memories
            </Radio>
            <Radio
              value='range'
              subtext='Only memories created between two dates.'
              data-track-category='Claw Agents'
              data-track-name='Digital Twin delete scope: range'
            >
              A date range
            </Radio>
          </RadioGroup>
          {delScope === 'range' && (
            <div className='flex flex-col gap-1.5'>
              <DateRangeInputs range={delRange} trackName='Digital Twin delete range' />
              {rangeInvalid && (
                <span className='text-xs text-destructive'>
                  Pick a start date that is on or before the end date.
                </span>
              )}
            </div>
          )}
          <div>
            <Button
              variant='destructive'
              onClick={() => setConfirmDelete(true)}
              disabled={deleting || rangeInvalid}
              loading={deleting}
              data-track-category='Claw Agents'
              data-track-name='Digital Twin delete memories'
            >
              {deleting ? 'Deleting…' : 'Delete memories'}
            </Button>
          </div>
        </div>
      </DetailCard>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        danger
        title='Delete memories?'
        description={
          delScope === 'range' && delRange.range
            ? `Memories created from ${delRange.range.from} to ${delRange.range.to} will be permanently deleted. This cannot be undone.`
            : 'All of your Twin’s memories will be permanently deleted. This cannot be undone.'
        }
        confirmLabel='Delete'
        loading={deleteMutation.isPending}
        onConfirm={() => {
          const range = delRange.range;
          deleteMutation.mutate(
            delScope === 'range' && range
              ? { mode: 'range', from: range.from, to: `${range.to}T23:59:59.999Z` }
              : { mode: 'all' },
            { onSettled: () => setConfirmDelete(false) },
          );
        }}
      />

      <div className='flex items-center justify-end gap-3 pt-1'>
        {!dirty && <span className='text-xs text-muted-foreground'>No unsaved changes</span>}
        <Button
          data-person-only
          onClick={save}
          loading={updateMutation.isPending}
          disabled={!dirty}
        >
          Save changes
        </Button>
      </div>
    </div>
  );
};

export default DigitalTwinSettingsTab;
