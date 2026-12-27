import { ReactElement, ReactNode } from 'react';
import { cn } from '@/utils/classNames';
import type {
  AgentMetrics,
  DrillKind,
  GlobalMetrics,
  MetricsSummary,
} from '@/services/claw/clawMetricsTypes';
import {
  formatMs,
  formatPct,
  formatSignedMs,
  formatSignedPct,
  type MetricDelta,
} from './formatters';
import { Button } from '@/components/ui/Button';

const toneClass = (tone: MetricDelta['tone']): string => {
  if (tone === 'good') return 'text-emerald-600 dark:text-emerald-400';
  if (tone === 'bad') return 'text-destructive';
  return 'text-muted-foreground';
};

export const Hero = ({
  label,
  value,
  help,
  delta,
  action,
}: {
  label: string;
  value: string;
  help: string;
  delta?: MetricDelta | null | undefined;
  action?: ReactNode;
}): ReactElement => (
  <div className='rounded-xl border border-border bg-card px-5 py-4 shadow-xs'>
    <div className='flex min-h-5 items-center justify-between gap-2'>
      <p className='text-xs font-medium uppercase tracking-wide text-muted-foreground'>{label}</p>
      {action}
    </div>
    <div className='mt-1 flex items-baseline gap-3'>
      <span className='text-3xl font-semibold tabular-nums text-foreground'>{value}</span>
      {delta && (
        <span className={cn('text-xs font-medium', toneClass(delta.tone))}>{delta.label}</span>
      )}
    </div>
    <p className='mt-1 text-xs text-muted-foreground'>{help}</p>
  </div>
);

export const Tile = ({
  label,
  value,
  detail,
  tone = 'flat',
}: {
  label: string;
  value: ReactNode;
  detail: string;
  tone?: MetricDelta['tone'];
}): ReactElement => (
  <div className='rounded-xl border border-border bg-card px-4 py-3 shadow-xs'>
    <p className='text-[11px] font-medium uppercase tracking-wide text-muted-foreground'>{label}</p>
    <p className='mt-1 text-xl font-semibold tabular-nums text-foreground'>{value}</p>
    <p className={cn('mt-0.5 text-[11px]', toneClass(tone))}>{detail}</p>
  </div>
);

const MIN_COMPARE = 30;
const THIN: MetricDelta = { label: 'too few runs to compare', tone: 'flat' };

const rateDelta = (
  cur: number | null,
  prev: number | null | undefined,
  n: number,
  prevN: number | undefined,
  higherIsBetter: boolean,
): MetricDelta | null => {
  if (cur === null || prev === null || prev === undefined) return null;
  if (n < MIN_COMPARE || (prevN ?? 0) < MIN_COMPARE) return THIN;
  const diff = cur - prev;
  if (Math.abs(diff) < 0.001) return { label: '≈0 vs previous', tone: 'flat' };
  return {
    label: `${diff > 0 ? '+' : ''}${(diff * 100).toFixed(1)}pp vs previous`,
    tone: diff > 0 === higherIsBetter ? 'good' : 'bad',
  };
};

const formatTokens = (n: number | null): string => {
  if (n === null) return '—';
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n));
};

const SummaryTiles = ({
  summary,
  onDrill,
}: {
  summary: MetricsSummary;
  onDrill: (kind: DrillKind) => void;
}): ReactElement => {
  const { current: cur, previous: prev } = summary;
  const success = rateDelta(cur.successRate, prev?.successRate, cur.runs, prev?.runs, true);
  const toolErr = rateDelta(
    cur.tools.errorRate,
    prev?.tools.errorRate,
    cur.tools.calls,
    prev?.tools.calls,
    false,
  );
  const tokens = cur.tokens;
  return (
    <div className='grid grid-cols-2 gap-3 lg:grid-cols-3'>
      <Tile
        label='Success rate'
        value={formatPct(cur.successRate)}
        detail={success?.label ?? `${cur.completed} of ${cur.runs} completed`}
        tone={success?.tone ?? 'flat'}
      />
      <Tile
        label='Tokens per run'
        value={`${formatTokens(tokens.promptPerRun)} in · ${formatTokens(tokens.outputPerRun)} out`}
        detail={tokens.n > 0 ? `over ${tokens.n} runs` : 'No tokens recorded'}
      />
      <Tile
        label='Tool errors'
        value={cur.tools.calls > 0 ? formatPct(cur.tools.errorRate) : '—'}
        detail={
          toolErr?.label ??
          (cur.tools.calls > 0
            ? `${cur.tools.errors} of ${cur.tools.calls} calls`
            : 'No tool calls recorded')
        }
        tone={toolErr?.tone ?? 'flat'}
      />
      {(cur.failed > 0 || cur.cancelled > 0) && (
        <Button
          variant='outline'
          size='default'
          type='button'
          onClick={() => onDrill('failed')}
          data-track-category='Claw Agents'
          data-track-name='Open failed runs drill'
          className='justify-start text-xs text-left lg:col-span-3'
        >
          View {cur.failed} failed · {cur.cancelled} cancelled runs
        </Button>
      )}
    </div>
  );
};

export const MetricsOverview = ({
  data,
  summary,
  onDrill,
}: {
  data: GlobalMetrics | AgentMetrics;
  summary?: MetricsSummary | undefined;
  onDrill: (kind: DrillKind) => void;
}): ReactElement => {
  const p50Delta = formatSignedMs(data.delta.p50TotalMs);
  const p95Delta = formatSignedMs(data.delta.p95TotalMs);
  const errorDelta = formatSignedPct(data.delta.errorRate);
  const concerns: string[] = [];
  if (data.totals.errorRate > 0.1)
    concerns.push(`error rate is ${formatPct(data.totals.errorRate)}`);
  if ((data.totals.p95TotalMs ?? 0) > 5 * 60_000) {
    concerns.push(`p95 is ${formatMs(data.totals.p95TotalMs)}`);
  }
  if ((data.delta.errorRate ?? 0) > 0.02) concerns.push('errors are trending upward');
  if ((data.delta.p95TotalMs ?? 0) > 30_000) concerns.push('tail latency is trending upward');
  const severe = data.totals.errorRate > 0.1 || concerns.length >= 3;

  return (
    <div className='flex flex-col gap-3'>
      <div
        className={cn(
          'rounded-xl border px-4 py-3 text-sm',
          concerns.length === 0 &&
            'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
          concerns.length > 0 &&
            !severe &&
            'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
          severe && 'border-destructive/30 bg-destructive/10 text-destructive',
        )}
      >
        {concerns.length === 0
          ? `Metrics look healthy across ${data.totals.runs} run${data.totals.runs === 1 ? '' : 's'}.`
          : `${concerns.length} concern${concerns.length === 1 ? '' : 's'}: ${concerns.join(' · ')}`}
      </div>

      <div className='grid gap-3 md:grid-cols-2'>
        <Hero
          label='Typical run time'
          value={formatMs(data.totals.p50TotalMs)}
          delta={p50Delta}
          help='Half of runs completed faster than this.'
        />
        <Hero
          label='Slow-tail run time'
          value={formatMs(data.totals.p95TotalMs)}
          delta={p95Delta}
          help='The slowest 5% completed at or above this time.'
        />
      </div>

      <div className='grid grid-cols-2 gap-3 lg:grid-cols-4'>
        <Tile
          label='Total runs'
          value={String(data.totals.runs)}
          detail={`${data.delta.runs >= 0 ? '+' : ''}${data.delta.runs} vs previous`}
        />
        <Tile
          label='Where time goes'
          value={`${formatMs(data.totals.avgLlmMs)} LLM`}
          detail={`${formatMs(data.totals.avgToolMs)} in tools`}
        />
        <Tile
          label='Error rate'
          value={formatPct(data.totals.errorRate)}
          detail={errorDelta.label}
          tone={errorDelta.tone}
        />
        <Tile
          label='Outcomes'
          value={`${data.totals.completed} complete`}
          detail={`${data.totals.failed} failed · ${data.totals.cancelled} cancelled`}
        />
      </div>
      {summary && <SummaryTiles summary={summary} onDrill={onDrill} />}
    </div>
  );
};
