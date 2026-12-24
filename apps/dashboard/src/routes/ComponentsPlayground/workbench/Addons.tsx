import { ReactElement, useMemo, useState } from 'react';
import { Button } from '@xyne/ui/components/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@xyne/ui/components/tabs';
import { ToggleGroup, ToggleGroupItem } from '@xyne/ui/components/toggle-group';
import {
  CheckIcon,
  CircleCheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import { cn } from '@/utils/classNames';
import { DecisionList } from '../playgrounds/shell';
import { TokensTable } from '../playgrounds/tokensTable';
import type { ChangeKind, ComponentStory, StoryGroup } from '../stories/types';
import { DecisionChip, Empty, Field, KIND_META, KindDot, KindTag, sitesPhrase } from './bits';
import {
  EMPTY_TRIAL,
  TRIAL_TOKENS,
  Trial,
  TrialToken,
  hexToHsl,
  isEmptyTrial,
  trialAsText,
  unknownClasses,
  useSavedTrials,
} from './trial';

/**
 * The addon panel: Change (what moved, why, which decision), Try (token, scale, class and prop
 * overrides on the now side), Decisions, Tokens and Sites. On a component's Overview it shows the
 * component's summary and counts instead of one group's change.
 */

interface AddonsProps {
  story: ComponentStory;
  componentName: string;
  group: StoryGroup | null;
  trial: Trial;
  onTrial: (t: Trial) => void;
  reviewed: boolean;
  onToggleReviewed: () => void;
}

export const Addons = ({
  story,
  componentName,
  group,
  trial,
  onTrial,
  reviewed,
  onToggleReviewed,
}: AddonsProps): ReactElement => {
  const [tab, setTab] = useState('change');
  const tabs = [
    { id: 'change', label: 'Change' },
    ...(group ? [{ id: 'try', label: isEmptyTrial(trial) ? 'Try' : 'Try •' }] : []),
    { id: 'decisions', label: 'Decisions' },
    { id: 'tokens', label: 'Tokens' },
    ...(group ? [{ id: 'sites', label: 'Sites' }] : []),
  ];
  const current = tabs.some(t => t.id === tab) ? tab : 'change';
  return (
    <Tabs
      value={current}
      onValueChange={v => setTab(String(v))}
      className='flex min-h-0 flex-1 flex-col gap-0'
    >
      <div className='border-b border-border px-3'>
        <TabsList variant='line' size='sm' className='gap-3'>
          {tabs.map(t => (
            <TabsTrigger key={t.id} value={t.id} className='flex-none px-0'>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      <div className='min-h-0 flex-1 overflow-y-auto'>
        <TabsContent value='change' className='p-4'>
          {group ? (
            <ChangeTab
              story={story}
              group={group}
              reviewed={reviewed}
              onToggleReviewed={onToggleReviewed}
            />
          ) : (
            <OverviewTab story={story} componentName={componentName} />
          )}
        </TabsContent>
        {group && (
          <TabsContent value='try' className='p-4'>
            <TryTab
              storyKey={`${story.id}/${group.id}`}
              label={`${componentName} · ${group.name}`}
              group={group}
              trial={trial}
              onTrial={onTrial}
            />
          </TabsContent>
        )}
        <TabsContent value='decisions' className='p-4'>
          {story.decisions?.length ? (
            <DecisionList items={story.decisions} />
          ) : (
            <Empty>No decisions recorded for {componentName}.</Empty>
          )}
        </TabsContent>
        <TabsContent value='tokens' className='p-4'>
          {story.tokens?.length ? (
            <TokensTable component={componentName} tokens={story.tokens} />
          ) : (
            <Empty>No token list for {componentName} yet.</Empty>
          )}
        </TabsContent>
        {group && (
          <TabsContent value='sites' className='p-4'>
            <SitesTab group={group} />
          </TabsContent>
        )}
      </div>
    </Tabs>
  );
};

// ---- Change -------------------------------------------------------------------------------------

const ChangeTab = ({
  story,
  group,
  reviewed,
  onToggleReviewed,
}: {
  story: ComponentStory;
  group: StoryGroup;
  reviewed: boolean;
  onToggleReviewed: () => void;
}): ReactElement => (
  <div className='flex flex-col gap-4'>
    <div className='flex flex-wrap items-center gap-2'>
      <KindTag kind={group.kind} />
      <span className='text-xs text-muted-foreground'>{sitesPhrase(group.sites)}</span>
      {group.decision && <DecisionChip decision={group.decision} />}
    </div>
    <Field label='What changed'>{group.what}</Field>
    <Field label='Why'>{group.why}</Field>
    {group.mapping && (
      <Field label='Mapping'>
        <code className='block rounded-md border border-border bg-muted/40 px-2 py-1.5 font-mono text-xs break-words select-text'>
          {group.mapping}
        </code>
      </Field>
    )}
    {group.decision && (
      <Field label='Decision'>
        <span className='text-muted-foreground'>
          <span className='font-mono text-foreground'>{group.decision.id}</span> ·{' '}
          {group.decision.note}
        </span>
      </Field>
    )}
    <Button
      variant={reviewed ? 'secondary' : 'outline'}
      onClick={onToggleReviewed}
      className='self-start'
      data-track-category='ComponentsPlayground'
      data-track-name='Toggle reviewed'
    >
      {reviewed ? (
        <CircleCheckIcon data-icon='inline-start' />
      ) : (
        <CheckIcon data-icon='inline-start' />
      )}
      {reviewed ? 'Reviewed' : 'Mark reviewed'}
      <kbd className='ml-1 rounded border border-border px-1 font-mono text-[10px] text-muted-foreground'>
        R
      </kbd>
    </Button>
    {story.artifact && <ArtifactLink href={story.artifact} />}
  </div>
);

const OverviewTab = ({
  story,
  componentName,
}: {
  story: ComponentStory;
  componentName: string;
}): ReactElement => {
  const counts = useMemo(() => {
    const c: Record<ChangeKind, number> = { look: 0, logic: 0, none: 0, undecided: 0 };
    for (const g of story.groups) c[g.kind] += 1;
    return c;
  }, [story.groups]);
  const open = (story.decisions ?? []).length;
  return (
    <div className='flex flex-col gap-4'>
      <Field label={componentName}>{story.summary || 'No summary yet.'}</Field>
      <div className='grid grid-cols-2 gap-2'>
        {(Object.keys(counts) as ChangeKind[]).map(k => (
          <div key={k} className='rounded-lg border border-border px-3 py-2'>
            <div className='flex items-center gap-1.5 text-[11px] text-muted-foreground'>
              <KindDot kind={k} />
              {KIND_META[k].label}
            </div>
            <div className='text-xl font-semibold text-foreground tabular-nums'>{counts[k]}</div>
          </div>
        ))}
      </div>
      <p className='text-xs text-muted-foreground'>
        {story.groups.length} groups · {story.behaviour?.length ?? 0} behaviour changes · {open}{' '}
        decisions. Pick a card, or press J and K, to step through the groups.
      </p>
      {story.artifact && <ArtifactLink href={story.artifact} />}
    </div>
  );
};

const ArtifactLink = ({ href }: { href: string }): ReactElement => (
  <a
    href={href}
    target='_blank'
    rel='noreferrer'
    className='inline-flex items-center gap-1.5 self-start text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline'
  >
    <ExternalLinkIcon className='size-3' aria-hidden />
    Review page, with screenshots
  </a>
);

const SitesTab = ({ group }: { group: StoryGroup }): ReactElement => (
  <div className='flex flex-col gap-3'>
    <Field label='Call sites'>{sitesPhrase(group.sites)}.</Field>
    {group.where?.length ? (
      <ul className='flex flex-col gap-1'>
        {group.where.map(w => (
          <li key={w}>
            <code className='font-mono text-xs break-all text-foreground select-text'>{w}</code>
          </li>
        ))}
      </ul>
    ) : (
      <Empty>No example locations recorded.</Empty>
    )}
  </div>
);

// ---- Try ----------------------------------------------------------------------------------------

const TryTab = ({
  storyKey,
  label,
  group,
  trial,
  onTrial,
}: {
  storyKey: string;
  label: string;
  group: StoryGroup;
  trial: Trial;
  onTrial: (t: Trial) => void;
}): ReactElement => {
  const [copied, setCopied] = useState(false);
  const [name, setName] = useState('');
  const { saved, save, remove } = useSavedTrials(storyKey);
  const unknown = useMemo(() => unknownClasses(trial.classes), [trial.classes]);
  const swapped = Object.keys(trial.tokens) as TrialToken[];
  const free = TRIAL_TOKENS.filter(t => !swapped.includes(t));

  const setToken = (token: TrialToken, value: string | null): void => {
    const tokens = { ...trial.tokens };
    if (value === null) delete tokens[token];
    else tokens[token] = value;
    onTrial({ ...trial, tokens });
  };

  const copy = (): void => {
    void navigator.clipboard.writeText(trialAsText(trial, label)).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className='flex flex-col gap-5'>
      <p className='text-xs leading-relaxed text-muted-foreground'>
        Changes here repaint the <span className='text-foreground'>Now</span> side only, live.
        Nothing is written to the package or the dashboard.
      </p>

      {group.knobs?.length ? (
        <TrySection title='Props'>
          {group.knobs.map(k => {
            const value = trial.knobs[k.id] ?? k.default;
            return (
              <div key={k.id} className='flex flex-col gap-1.5'>
                <span className='text-xs font-medium text-foreground'>{k.label}</span>
                <ToggleGroup
                  variant='outline'
                  size='sm'
                  spacing={0}
                  value={[value]}
                  onValueChange={v => {
                    const next = v[0];
                    if (typeof next === 'string')
                      onTrial({ ...trial, knobs: { ...trial.knobs, [k.id]: next } });
                  }}
                  className='flex-wrap'
                  aria-label={k.label}
                >
                  {k.options.map(o => (
                    <ToggleGroupItem key={o} value={o} className='px-2 text-xs'>
                      {o}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>
            );
          })}
        </TrySection>
      ) : null}

      <TrySection title='Colour tokens'>
        {swapped.map(token => (
          <TokenSwap
            key={token}
            token={token}
            value={trial.tokens[token] ?? ''}
            onChange={v => setToken(token, v)}
            onRemove={() => setToken(token, null)}
          />
        ))}
        {free.length > 0 && (
          <label className='flex items-center gap-2 text-xs text-muted-foreground'>
            <PlusIcon className='size-3.5' aria-hidden />
            <select
              data-track-category='ComponentsPlayground'
              data-track-name='Workbench try panel'
              value=''
              onChange={e => {
                const t = e.target.value as TrialToken;
                if (t) setToken(t, t === 'primary' ? 'accent' : 'primary');
              }}
              aria-label='Swap a colour token'
              className='h-7 flex-1 rounded-md border border-border bg-background px-1.5 text-xs text-foreground'
            >
              <option value=''>Swap a token…</option>
              {free.map(t => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>
        )}
      </TrySection>

      <TrySection title='Scales'>
        <Slider
          label='Radius'
          unit='rem'
          min={0}
          max={1.5}
          step={0.125}
          value={trial.radius}
          fallback={0.5}
          onChange={v => onTrial({ ...trial, radius: v })}
          hint='--radius: rounded-lg is it, md is 2px less, sm 4px less.'
        />
        <Slider
          label='Spacing'
          unit='rem'
          min={0.15}
          max={0.4}
          step={0.025}
          value={trial.spacing}
          fallback={0.25}
          onChange={v => onTrial({ ...trial, spacing: v })}
          hint='--spacing: every h-*, p-*, gap-* step scales with it.'
        />
      </TrySection>

      <TrySection title='Extra classes'>
        <input
          data-track-category='ComponentsPlayground'
          data-track-name='Workbench try panel'
          value={trial.classes}
          onChange={e => onTrial({ ...trial, classes: e.target.value })}
          placeholder='rounded-full h-7 px-4'
          aria-label='Extra classes'
          spellCheck={false}
          className='h-8 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground outline-hidden focus:border-ring'
        />
        <span className='text-[11px] text-muted-foreground'>
          Merged onto the component root with cn(), so they win over its own classes the way a call
          site&apos;s would.
        </span>
        {unknown.length > 0 && (
          <span className='text-[11px] text-status-pending'>
            Not built by Tailwind here, so no effect: {unknown.join(' ')}. Only classes the app
            already uses somewhere exist.
          </span>
        )}
      </TrySection>

      <div className='flex flex-wrap gap-2'>
        <Button variant='outline' size='sm' onClick={copy} disabled={isEmptyTrial(trial)}>
          {copied ? <CheckIcon data-icon='inline-start' /> : <CopyIcon data-icon='inline-start' />}
          {copied ? 'Copied' : 'Copy as change'}
        </Button>
        <Button
          variant='ghost'
          size='sm'
          onClick={() => onTrial(EMPTY_TRIAL)}
          disabled={isEmptyTrial(trial) && Object.keys(trial.knobs).length === 0}
        >
          Reset
        </Button>
      </div>

      <TrySection title='Saved options'>
        <form
          className='flex gap-2'
          onSubmit={e => {
            e.preventDefault();
            if (!name.trim()) return;
            save(name.trim(), trial);
            setName('');
          }}
        >
          <input
            data-track-category='ComponentsPlayground'
            data-track-name='Workbench try panel'
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder='Name this option'
            aria-label='Option name'
            className='h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-hidden focus:border-ring'
          />
          <Button
            type='submit'
            size='sm'
            variant='secondary'
            disabled={!name.trim() || isEmptyTrial(trial)}
          >
            Save
          </Button>
        </form>
        {saved.length === 0 ? (
          <span className='text-[11px] text-muted-foreground'>
            Save a few trials to flip between them. Kept in this browser only.
          </span>
        ) : (
          <div className='flex flex-wrap gap-1.5'>
            {saved.map(s => (
              <span
                key={s.name}
                className='inline-flex items-center rounded-md border border-border text-xs'
              >
                <button
                  data-track-category='ComponentsPlayground'
                  data-track-name='Workbench try panel'
                  type='button'
                  onClick={() => onTrial(s.trial)}
                  className='px-2 py-0.5 text-foreground hover:bg-muted'
                >
                  {s.name}
                </button>
                <button
                  data-track-category='ComponentsPlayground'
                  data-track-name='Workbench try panel'
                  type='button'
                  onClick={() => remove(s.name)}
                  aria-label={`Delete ${s.name}`}
                  className='border-l border-border px-1 py-0.5 text-muted-foreground hover:text-foreground'
                >
                  <Trash2Icon className='size-3' />
                </button>
              </span>
            ))}
          </div>
        )}
      </TrySection>
    </div>
  );
};

const TrySection = ({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}): ReactElement => (
  <section className='flex flex-col gap-2'>
    <h3 className='text-[11px] font-medium tracking-wide text-muted-foreground uppercase'>
      {title}
    </h3>
    {children}
  </section>
);

const TokenSwap = ({
  token,
  value,
  onChange,
  onRemove,
}: {
  token: TrialToken;
  value: string;
  onChange: (v: string) => void;
  onRemove: () => void;
}): ReactElement => {
  const isToken = (TRIAL_TOKENS as readonly string[]).includes(value);
  return (
    <div className='flex items-center gap-1.5'>
      <code className='w-28 shrink-0 truncate font-mono text-xs text-foreground'>{token}</code>
      <span className='text-xs text-muted-foreground'>→</span>
      <select
        data-track-category='ComponentsPlayground'
        data-track-name='Workbench try panel'
        value={isToken ? value : 'custom'}
        onChange={e => onChange(e.target.value === 'custom' ? '0 0% 50%' : e.target.value)}
        aria-label={`Replacement for ${token}`}
        className='h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-1.5 text-xs text-foreground'
      >
        {TRIAL_TOKENS.filter(t => t !== token).map(t => (
          <option key={t} value={t}>
            {t}
          </option>
        ))}
        <option value='custom'>custom colour</option>
      </select>
      {!isToken && (
        <input
          data-track-category='ComponentsPlayground'
          data-track-name='Workbench try panel'
          type='color'
          aria-label={`Custom colour for ${token}`}
          onChange={e => {
            const hsl = hexToHsl(e.target.value);
            if (hsl) onChange(hsl);
          }}
          className='h-7 w-8 shrink-0 cursor-pointer rounded border border-border bg-transparent p-0.5'
        />
      )}
      <button
        data-track-category='ComponentsPlayground'
        data-track-name='Workbench try panel'
        type='button'
        onClick={onRemove}
        aria-label={`Stop swapping ${token}`}
        className='rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground'
      >
        <XIcon className='size-3.5' />
      </button>
    </div>
  );
};

const Slider = ({
  label,
  unit,
  min,
  max,
  step,
  value,
  fallback,
  onChange,
  hint,
}: {
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  value: number | undefined;
  fallback: number;
  onChange: (v: number | undefined) => void;
  hint: string;
}): ReactElement => (
  <div className='flex flex-col gap-1'>
    <div className='flex items-center justify-between text-xs'>
      <span className='font-medium text-foreground'>{label}</span>
      <span className='flex items-center gap-2 text-muted-foreground tabular-nums'>
        {value === undefined ? 'theme' : `${value}${unit}`}
        {value !== undefined && (
          <button
            data-track-category='ComponentsPlayground'
            data-track-name='Workbench try panel'
            type='button'
            onClick={() => onChange(undefined)}
            className='hover:text-foreground'
          >
            reset
          </button>
        )}
      </span>
    </div>
    <input
      data-track-category='ComponentsPlayground'
      data-track-name='Workbench try panel'
      type='range'
      min={min}
      max={max}
      step={step}
      value={value ?? fallback}
      onChange={e => onChange(Number(e.target.value))}
      aria-label={label}
      className={cn('w-full accent-foreground', value === undefined && 'opacity-60')}
    />
    <span className='text-[11px] text-muted-foreground'>{hint}</span>
  </div>
);
