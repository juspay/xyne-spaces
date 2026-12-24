import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from '@/utils/toast';
import { ChevronDown, Refresh } from '@xyne/icons';
import { Button } from '@/components/ui/Button/index';
import { MultiSelect } from '@/components/ui/MultiSelect';
import { Textarea } from '@/components/ui/Textarea';
import { clawAgentDetailKey } from '@/hooks/useClawAgentDetail';
import { useAllVisibleChannels } from '@/hooks/useChannels';
import { getClawAgentDetail } from '@/services/claw/clawAuthAgentsService';
import { clawApiRequest, clawErrorText } from '@/services/claw/clawRequest';
import type { Agent } from '@/services/claw/clawAuthAgentTypes';
import { cn } from '@/utils/classNames';
import {
  DetailCard,
  DetailLockedNote,
  DetailSection,
  DetailValue,
  ReadOnlyBadge,
} from '../../../shared/primitives/DetailPrimitives';
import { BehaviourRow, BehaviourSelect, BehaviourToggle } from './BehaviourRows';

type Persist = (config: Record<string, unknown>, message: string) => Promise<boolean>;

interface GroupProps {
  agent: Agent;
  editable: boolean;
  busy: boolean;
  persist: Persist;
}

const obj = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const num = (value: unknown, fallback: number): number =>
  typeof value === 'number' ? value : fallback;
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

const MIN = 60_000;
const duration = (ms: number): string => {
  if (ms === 0) return 'No minimum';
  if (ms < MIN) return `${Math.round(ms / 1000)} seconds`;
  const mins = Math.round(ms / MIN);
  return mins < 60 ? `${mins} min` : `${mins / 60} h`;
};
// The server clamps and rejects out-of-range values; these only shape what we offer.
const PERIODS = [5, 10, 15, 30, 60, 120, 240, 480, 1440].map(m => m * MIN);
const REFLEX_GAPS = [0, 1, 5, 10, 30, 60].map(m => m * MIN);
const RUNS_PER_HOUR = [1, 2, 4, 8, 15, 30, 60];
const HUMAN_EVENTS = [0, 1, 2, 5, 10, 25, 50];
const SKIPS = [0, 3, 5, 10, 25];
const MAX_EVENTS = [100, 500, 1500, 3000, 5000];
const INJECT_EVENTS = [1, 3, 5, 10, 25, 50];

const WRITE_POLICIES = [
  { value: 'observe', label: 'Observe only' },
  { value: 'reply', label: 'Reply in threads' },
  { value: 'act', label: 'Act (may start threads)' },
];
const TRIGGERS = [
  { value: 'heartbeat', label: 'Heartbeat only' },
  { value: 'reflex', label: 'Reflex only' },
  { value: 'both', label: 'Heartbeat + reflex' },
];

/** Offer the stored value even when it is not one of the presets. */
const withCurrent = (
  values: number[],
  current: number,
  label: (n: number) => string,
): Array<{ value: string; label: string }> =>
  [...new Set([...values, current])]
    .sort((a, b) => a - b)
    .map(n => ({ value: String(n), label: label(n) }));

function DisclosureButton({
  open,
  onClick,
  trackName,
  children,
}: {
  open: boolean;
  onClick: () => void;
  trackName: string;
  children: ReactNode;
}): ReactElement {
  return (
    <Button
      variant='ghost'
      size='inline'
      type='button'
      onClick={onClick}
      aria-expanded={open}
      data-track-category='Claw Agents'
      data-track-name={trackName}
      className='text-xs flex items-center gap-1'
    >
      {children}
      <ChevronDown
        className={cn('size-4 transition-transform', open && 'rotate-180')}
        aria-hidden
      />
    </Button>
  );
}

function SubHeading({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className='border-b border-border bg-muted px-4 py-1.5 text-xs font-medium text-muted-foreground'>
      {children}
    </div>
  );
}

function AwakeningRows({ agent, editable, busy, persist }: GroupProps): ReactElement {
  const [advanced, setAdvanced] = useState(false);
  const channels = useAllVisibleChannels();

  const stored = obj(agent.config['awakening']);
  const gate = obj(stored['gate']);
  const limits = obj(stored['limits']);
  const reflex = obj(stored['reflex']);
  const watched = strings(obj(stored['channels'])['include']);

  const enabled = stored['enabled'] === true;
  const shadow = stored['shadow'] !== false;
  const kind = typeof stored['kind'] === 'string' ? stored['kind'] : 'heartbeat';
  const hasReflex = kind !== 'heartbeat';
  const injectEnabled = reflex['injectEnabled'] !== false;

  // Merge over the stored block: the form models a subset of it and the server replaces config wholesale.
  const save = (
    section: 'gate' | 'limits' | 'reflex' | 'channels' | null,
    key: string,
    value: unknown,
    message = 'Awakening updated',
  ): void => {
    const awakening = section
      ? { ...stored, [section]: { ...obj(stored[section]), [key]: value } }
      : { ...stored, [key]: value };
    void persist({ ...agent.config, awakening }, message);
  };
  const saveNum =
    (section: 'gate' | 'limits' | 'reflex' | null, key: string) =>
    (next: string): void =>
      save(section, key, Number(next));

  const channelOptions = useMemo(() => {
    const known = new Set(channels.map(c => c.id));
    return [
      ...channels.map(c => ({ value: c.id, label: c.name || c.id })),
      ...watched.filter(id => !known.has(id)).map(id => ({ value: id, label: id })),
    ];
  }, [channels, watched]);

  const period = num(stored['periodMs'], 30 * MIN);
  const row = (
    title: string,
    hint: string,
    value: number,
    values: number[],
    section: 'gate' | 'limits' | 'reflex' | null,
    key: string,
    label: (n: number) => string = String,
  ): ReactElement => (
    <BehaviourRow title={title} hint={hint}>
      <BehaviourSelect
        value={String(value)}
        options={withCurrent(values, value, label)}
        editable={editable}
        disabled={busy}
        label={title}
        trackName={`Agent detail v2: set awakening ${key}`}
        onChange={saveNum(section, key)}
      />
    </BehaviourRow>
  );

  return (
    <>
      <BehaviourRow
        title='Awakening'
        hint='Let the agent wake on its own, on a timer or when channels get busy, instead of waiting to be asked.'
        last={!enabled}
      >
        <BehaviourToggle
          checked={enabled}
          editable={editable}
          disabled={busy}
          label='Awakening'
          trackName='Agent detail v2: toggle awakening'
          onChange={next => save(null, 'enabled', next, next ? 'Awakening on' : 'Awakening off')}
        />
      </BehaviourRow>

      {enabled && (
        <>
          <BehaviourRow
            title='Shadow mode'
            hint='The agent works out what it would post but gets no write tools. Read a few runs before turning this off.'
          >
            <BehaviourToggle
              checked={shadow}
              editable={editable}
              disabled={busy}
              label='Shadow mode'
              trackName='Agent detail v2: toggle awakening shadow'
              onChange={next => save(null, 'shadow', next)}
            />
          </BehaviourRow>

          <BehaviourRow
            title='Write policy'
            hint={
              shadow
                ? 'Shadow mode overrides this: nothing is posted.'
                : 'What it may post once out of shadow mode.'
            }
          >
            <BehaviourSelect
              value={typeof stored['writePolicy'] === 'string' ? stored['writePolicy'] : 'reply'}
              options={WRITE_POLICIES}
              editable={editable}
              disabled={busy || shadow}
              label='Write policy'
              trackName='Agent detail v2: set awakening write policy'
              onChange={next => save(null, 'writePolicy', next)}
            />
          </BehaviourRow>

          {kind !== 'reflex' &&
            row(
              'Heartbeat period',
              'How often it wakes and reviews everything since the last wake.',
              period,
              PERIODS,
              null,
              'periodMs',
              duration,
            )}

          <BehaviourRow
            title='Channels'
            hint='Channels it watches. Leave empty to watch every channel its bot is in.'
          >
            {editable ? (
              <MultiSelect
                options={channelOptions}
                selectedValues={watched}
                onChange={ids => save('channels', 'include', ids, 'Awakening channels updated')}
                placeholder='All its channels'
                disabled={busy}
                className='w-64'
              />
            ) : (
              <DetailValue>
                {watched.length
                  ? watched
                      .map(id => channelOptions.find(o => o.value === id)?.label ?? id)
                      .join(', ')
                  : 'All its channels'}
              </DetailValue>
            )}
          </BehaviourRow>

          <div className='flex items-center justify-between px-4 py-3'>
            <DisclosureButton
              open={advanced}
              onClick={() => setAdvanced(v => !v)}
              trackName='Agent detail v2: toggle awakening advanced'
            >
              Advanced
            </DisclosureButton>
          </div>

          {advanced && (
            <div className='border-t border-border'>
              <SubHeading>Trigger</SubHeading>
              <BehaviourRow
                title='Wake on'
                hint='Heartbeat reviews the whole period on a timer. Reflex reacts when enough activity piles up.'
              >
                <BehaviourSelect
                  value={kind}
                  options={TRIGGERS}
                  editable={editable}
                  disabled={busy}
                  label='Wake on'
                  trackName='Agent detail v2: set awakening trigger'
                  onChange={next => save(null, 'kind', next)}
                />
              </BehaviourRow>
              {hasReflex &&
                row(
                  'Reflex threshold',
                  'Wake once this many new events pile up in the watched channels.',
                  num(reflex['threshold'], 25),
                  [5, 10, 25, 50, 100],
                  'reflex',
                  'threshold',
                )}

              <SubHeading>Rate limits</SubHeading>
              {row(
                'Max runs per hour',
                'A hard ceiling on real runs, whatever the triggers ask for.',
                num(limits['maxRunsPerHour'], 4),
                RUNS_PER_HOUR,
                'limits',
                'maxRunsPerHour',
              )}
              {row(
                'Max events per window',
                'A busier window is truncated before the agent sees it.',
                num(limits['maxEvents'], 1500),
                MAX_EVENTS,
                'limits',
                'maxEvents',
              )}
              {hasReflex &&
                row(
                  'Gap between reflex runs',
                  'However busy things get, two reflex runs stay this far apart.',
                  num(reflex['minIntervalMs'], 5 * MIN),
                  REFLEX_GAPS,
                  'reflex',
                  'minIntervalMs',
                  duration,
                )}

              <SubHeading>Quiet window</SubHeading>
              {row(
                'Minimum human messages',
                'Below this many messages from people, the window is skipped without calling the model.',
                num(gate['minHumanEvents'], 1),
                HUMAN_EVENTS,
                'gate',
                'minHumanEvents',
              )}
              {row(
                'Force a run after N skips',
                'Check in anyway after this many quiet windows. 0 lets quiet stay quiet.',
                num(gate['forceRunEveryNSkips'], 0),
                SKIPS,
                'gate',
                'forceRunEveryNSkips',
              )}

              {hasReflex && (
                <>
                  <SubHeading>Live updates</SubHeading>
                  <BehaviourRow
                    title='Send live updates to a running reflex'
                    hint='Hand new events to a run already in progress instead of making them wait for the next wake.'
                    last={!injectEnabled}
                  >
                    <BehaviourToggle
                      checked={injectEnabled}
                      editable={editable}
                      disabled={busy}
                      label='Send live updates'
                      trackName='Agent detail v2: toggle awakening live updates'
                      onChange={next => save('reflex', 'injectEnabled', next)}
                    />
                  </BehaviourRow>
                  {injectEnabled &&
                    row(
                      'Events per update',
                      'How many new events must arrive before a running agent is interrupted with them.',
                      num(reflex['injectThreshold'], 10),
                      INJECT_EVENTS,
                      'reflex',
                      'injectThreshold',
                    )}
                </>
              )}
            </div>
          )}
        </>
      )}
    </>
  );
}

const CARD_WAIT_MS = 270_000;
const CARD_POLL_MS = 5_000;
const SCOPE_MAX = 500;

function UnpromptedRows({ agent, editable, busy, persist }: GroupProps): ReactElement {
  const queryClient = useQueryClient();
  const proactivity = obj(agent.config['proactivity']);
  const generated = obj(proactivity['generated']);
  const own = typeof proactivity['description'] === 'string' ? proactivity['description'] : '';
  const card = typeof generated['text'] === 'string' ? generated['text'] : '';
  const cardAt = typeof generated['generatedAt'] === 'string' ? generated['generatedAt'] : '';

  const enabled = proactivity['enabled'] !== false;

  const [writing, setWriting] = useState(false);
  const [draft, setDraft] = useState(own);
  const [regenerating, setRegenerating] = useState(false);
  const custom = writing || own !== '';

  // The server only starts the rewrite, so poll the agent until a newer card lands.
  const regenerate = async (): Promise<void> => {
    setRegenerating(true);
    try {
      await clawApiRequest<unknown>(`/agents/${encodeURIComponent(agent.slug)}/proactivity/card`, {
        method: 'POST',
      });
      const deadline = Date.now() + CARD_WAIT_MS;
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, CARD_POLL_MS));
        const latest = await getClawAgentDetail(agent.slug).catch(() => null);
        const nextAt = latest
          ? obj(obj(latest.config['proactivity'])['generated'])['generatedAt']
          : '';
        if (latest && nextAt !== cardAt) {
          queryClient.setQueryData(clawAgentDetailKey(agent.slug), latest);
          return;
        }
      }
      toast.error('Writing the scope took too long. Try again later.');
    } catch (err) {
      toast.error(clawErrorText(err, 'Could not write the scope'));
    } finally {
      setRegenerating(false);
    }
  };

  const saveOwn = (text: string): void => {
    const trimmed = text.trim();
    const { description: _drop, ...rest } = proactivity;
    const next = trimmed ? { ...rest, description: trimmed } : rest;
    void persist(
      { ...agent.config, proactivity: next },
      trimmed ? 'Scope updated' : 'Using the written scope',
    ).then(ok => {
      if (ok && !trimmed) setWriting(false);
    });
  };

  // On is the default, so switching on drops the key instead of storing true.
  const setEnabled = (next: boolean): void => {
    const { enabled: _drop, ...rest } = proactivity;
    const block = next ? rest : { ...rest, enabled: false };
    const { proactivity: _old, ...config } = agent.config;
    void persist(
      Object.keys(block).length ? { ...config, proactivity: block } : config,
      next ? 'Answering unprompted on' : 'Answering unprompted off',
    );
  };

  return (
    <div className='border-t border-border'>
      <BehaviourRow
        title='Answer unprompted'
        hint='Lets this agent reply in channels that turned on unprompted answers'
        last={enabled}
      >
        <BehaviourToggle
          checked={enabled}
          editable={editable}
          disabled={busy}
          label='Answer unprompted'
          trackName='Agent detail v2: toggle answer unprompted'
          onChange={setEnabled}
        />
      </BehaviourRow>
      {!enabled && (
        <p className='px-4 pb-3 text-xs text-muted-foreground'>
          Off — this agent won&apos;t answer unprompted, even in channels that allow it.
        </p>
      )}
      {enabled && (
        <div className='flex w-full flex-col gap-3 px-4 py-3'>
          <div className='flex flex-col gap-0.5'>
            <span className='text-sm font-medium leading-5 text-foreground'>
              Answer unprompted in channels
            </span>
            <span className='text-xs font-normal leading-4 tracking-[-0.24px] text-muted-foreground'>
              When someone asks a question in a channel this agent is in and nobody answers, Spaces
              can ask it for a read-only reply. Channel admins choose which channels allow this; the
              scope below is how Spaces decides which questions are this agent&apos;s.
            </span>
          </div>

          {custom ? (
            <div className='flex flex-col gap-2'>
              <Textarea
                value={draft}
                readOnly={!editable}
                maxLength={SCOPE_MAX}
                onChange={e => setDraft(e.target.value)}
                placeholder='eg. Incidents, deploys and alerts for Spaces. Not for: app bugs or code changes.'
                aria-label='Your own scope'
                data-track-category='Claw Agents'
                data-track-name='Agent detail v2: edit own scope'
                className='min-h-[80px] rounded-2xl border-border bg-card p-3 text-sm'
              />
              {editable && (
                <div className='flex items-center justify-end gap-3'>
                  <Button
                    size='lg'
                    variant='ghost'
                    onClick={() => {
                      setDraft('');
                      if (own) saveOwn('');
                      else setWriting(false);
                    }}
                    disabled={busy}
                    className='h-auto rounded-xl px-3 py-2 text-sm'
                    data-track-category='Claw Agents'
                    data-track-name='Agent detail v2: use written scope'
                  >
                    Use the written scope
                  </Button>
                  <Button
                    size='lg'
                    variant='secondary'
                    onClick={() => saveOwn(draft)}
                    disabled={busy || draft.trim() === own}
                    loading={busy}
                    className='h-auto rounded-xl bg-foreground px-3 py-2 text-sm text-background hover:bg-foreground/90'
                    data-track-category='Claw Agents'
                    data-track-name='Agent detail v2: save own scope'
                  >
                    Save
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <div className='flex flex-col gap-2'>
              <pre className='whitespace-pre-wrap rounded-2xl border border-border bg-muted p-3 font-sans text-xs leading-5 text-muted-foreground'>
                {card ||
                  'Not written yet. Regenerate to write it from the agent’s prompt and tools.'}
              </pre>
              {editable && (
                <div className='flex items-center justify-end gap-3'>
                  <Button
                    size='lg'
                    variant='ghost'
                    onClick={() => {
                      setDraft(card);
                      setWriting(true);
                    }}
                    disabled={busy || regenerating}
                    className='h-auto rounded-xl px-3 py-2 text-sm'
                    data-track-category='Claw Agents'
                    data-track-name='Agent detail v2: write own scope'
                  >
                    Write my own
                  </Button>
                  <Button
                    size='lg'
                    variant='ghost'
                    onClick={() => void regenerate()}
                    disabled={busy || regenerating}
                    loading={regenerating}
                    className='h-auto gap-1.5 rounded-xl px-3 py-2 text-sm'
                    data-track-category='Claw Agents'
                    data-track-name='Agent detail v2: regenerate scope'
                  >
                    <Refresh className='size-4' aria-hidden />
                    {regenerating ? 'Writing…' : 'Regenerate'}
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ActingOnItsOwnSection({
  lockNote,
  readOnly,
  ...props
}: GroupProps & { lockNote: ReactNode; readOnly: boolean }): ReactElement {
  return (
    <DetailSection
      label='Acting on its own'
      info='When the agent speaks without being asked'
      {...(readOnly ? { trailing: <ReadOnlyBadge /> } : {})}
    >
      <DetailCard>
        {lockNote}
        <AwakeningRows {...props} />
        <UnpromptedRows {...props} />
      </DetailCard>
    </DetailSection>
  );
}

interface OptimizationOption {
  key: string;
  label: string;
  summary: string;
  group: string;
  defaultOn: boolean;
  scope: 'agent' | 'fleet';
  requires?: string;
}
interface OptimizationCatalog {
  optimizations: OptimizationOption[];
  tierDefaults: Record<string, Record<string, boolean>>;
}

export function OptimizationsSection({
  agent,
  editable,
  busy,
  persist,
}: GroupProps): ReactElement | null {
  const [open, setOpen] = useState(false);
  const catalog = useQuery({
    queryKey: ['claw-optimization-catalog'],
    queryFn: () => clawApiRequest<OptimizationCatalog>('/agents/optimizations'),
    staleTime: 5 * 60 * 1000,
  });

  // Hidden for viewers who cannot edit: the switches only matter to whoever tunes the agent.
  if (!editable) return null;

  const stored = Object.fromEntries(
    Object.entries(obj(agent.config['optimizations'])).filter(
      (e): e is [string, boolean] => typeof e[1] === 'boolean',
    ),
  );
  const options = (catalog.data?.optimizations ?? []).filter(o => o.scope === 'agent');
  const tierDefaults = catalog.data?.tierDefaults[agent.delegationTier ?? 'standard'] ?? {};
  const defaultOf = (o: OptimizationOption): boolean => tierDefaults[o.key] ?? o.defaultOn;
  const isOn = (o: OptimizationOption): boolean => stored[o.key] ?? defaultOf(o);
  const changed = options.filter(
    o => stored[o.key] !== undefined && stored[o.key] !== defaultOf(o),
  );

  // Only departures from the default are stored, so an untouched switch follows the platform default.
  const write = (next: Record<string, boolean>, message: string): void => {
    const { optimizations: _drop, ...rest } = agent.config;
    void persist(Object.keys(next).length ? { ...rest, optimizations: next } : rest, message);
  };
  const set = (o: OptimizationOption, value: boolean): void => {
    const next = { ...stored };
    if (value === defaultOf(o)) delete next[o.key];
    else next[o.key] = value;
    write(next, 'Optimization updated');
  };
  const resetAll = (): void => {
    const next = { ...stored };
    for (const o of options) delete next[o.key];
    write(next, 'Optimizations reset to defaults');
  };

  return (
    <DetailSection
      label={changed.length ? `Optimizations (${changed.length} changed)` : 'Optimizations'}
      info='Speed and cost switches. Each starts at the platform default.'
      trailing={
        <DisclosureButton
          open={open}
          onClick={() => setOpen(v => !v)}
          trackName='Agent detail v2: toggle optimizations'
        >
          {open ? 'Hide' : 'Show'}
        </DisclosureButton>
      }
    >
      {open && (
        <DetailCard>
          {catalog.isLoading && (
            <p className='px-4 py-3 text-xs text-muted-foreground'>Loading optimizations…</p>
          )}
          {catalog.isError && (
            <DetailLockedNote>
              Could not load the optimization list. This agent&apos;s saved choices are unchanged.
            </DetailLockedNote>
          )}
          {catalog.data && options.length === 0 && (
            <p className='px-4 py-3 text-xs text-muted-foreground'>No optimizations available.</p>
          )}
          {options.map((o, i) => {
            const parent = options.find(p => p.key === o.requires);
            const blocked = parent !== undefined && !isOn(parent);
            return (
              <BehaviourRow
                key={o.key}
                title={o.label}
                hint={`${o.summary} Default: ${defaultOf(o) ? 'on' : 'off'}.${blocked && parent ? ` Has no effect while “${parent.label}” is off.` : ''}`}
                last={i === options.length - 1 && changed.length === 0}
              >
                <BehaviourToggle
                  checked={isOn(o)}
                  editable={editable}
                  disabled={busy || blocked}
                  label={o.label}
                  trackName={`Agent detail v2: toggle optimization ${o.key}`}
                  onChange={next => set(o, next)}
                />
              </BehaviourRow>
            );
          })}
          {changed.length > 0 && (
            <div className='flex justify-end px-4 py-3'>
              <Button
                size='lg'
                variant='ghost'
                onClick={resetAll}
                disabled={busy}
                className='h-auto rounded-xl px-3 py-2 text-sm'
                data-track-category='Claw Agents'
                data-track-name='Agent detail v2: reset optimizations'
              >
                Reset to defaults
              </Button>
            </div>
          )}
        </DetailCard>
      )}
    </DetailSection>
  );
}
