import { useEffect, useMemo, useRef, useState, type ComponentType, type ReactElement } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  BrandClaude,
  BrandDeepseek,
  BrandGemini,
  BrandGrok,
  BrandKimi,
  BrandMeta,
  BrandMinimax,
  BrandMistral,
  BrandOpenai,
  BrandQwen,
  BrandXyne,
  BrandZai,
  CheckTickSingle,
  CloudDefault,
  Laptop,
  LightningThunderElectricOn,
  SearchDefault,
  type BrandIconProps,
} from '@xyne/icons';
import { Popover } from '@/components/ui/Popover/Popover';
import { Tooltip } from '@/components/ui/Tooltip';
import { cn } from '@/utils/classNames';
import {
  fetchClawAgentModels,
  type ClawAgentModel,
  type ClawAgentModelsResult,
} from '@/services/clawAgentModelsService';
import type { ComposerProviderControl, ThinkingLevel } from '../Composer/Composer.types';
import { ComposerProviderRow } from './ComposerProviderRow';
import { ACCENT_FILL, EffortSlider, THINKING_LEVELS } from './ComposerEffortPicker';

export { THINKING_LEVELS };

export interface ModelChoice {
  /** null = Auto: the agent's configured model. */
  model: string | null;
  thinkingLevel: ThinkingLevel | null;
  fast: boolean;
}

/** The models an agent can run, from claw-auth — the same query the AI composer makes. */
export function useComposerModels(agentSlug: string): {
  data: ClawAgentModelsResult | undefined;
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
} {
  const query = useQuery({
    queryKey: ['claw-agent-models', agentSlug],
    queryFn: () => fetchClawAgentModels(agentSlug),
    staleTime: 60_000,
  });
  return {
    data: query.data,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: () => void query.refetch(),
  };
}

/** The name a pick reads as: a device model's own name, a CLI's default as the CLI's name, Auto as the agent default. */
export function composerModelName(
  data: ClawAgentModelsResult | undefined,
  model: string | null,
): string {
  if (model === null) return data?.defaultModelName ?? 'Auto';
  const m = data?.models.find(x => x.id === model);
  if (!m) return model;
  if (m.provider === 'local-harness' && !m.harnessModel && m.harness)
    return harnessLabel(m.harness);
  return m.name;
}

/** What the AI composer sends as modelProvider for a pick (see AIComposer.buildContext). */
export function modelProviderFor(
  model: string | null,
  pinProvider: 'litellm' | 'spaces',
): 'litellm' | 'spaces' | 'local-harness' | null {
  if (!model) return null;
  return model.startsWith('local-harness:') ? 'local-harness' : pinProvider;
}

const ROW =
  'flex h-9 w-full items-center gap-2.5 rounded-xl px-2.5 text-left outline-hidden transition-[background-color] duration-150 ease-out [@media(hover:hover)]:hover:bg-secondary focus-visible:bg-secondary';
/** Space, not a line, separates sections after Auto; their rows sit slightly in from the heading. */
const SECTION = 'mt-4 first:mt-0 [&_[role=option]]:ps-4';
/** Heading icon sits in the logo column and its text in the name column, so both scan down. */
const GROUP = 'flex h-8 items-center gap-2.5 px-2.5 text-[13px] font-medium text-muted-foreground';

/* eslint-disable @typescript-eslint/naming-convention -- keys are claw-auth harness ids */
const HARNESS_LABELS: Record<string, string> = {
  'claude-code': 'Claude Code',
  'codex-cli': 'Codex',
};
/* eslint-enable @typescript-eslint/naming-convention */

export function harnessLabel(harness: string): string {
  return HARNESS_LABELS[harness] ?? harness;
}

/** Who makes a model, read from its id or name; first match wins. */
const MODEL_LOGOS: Array<[RegExp, ComponentType<BrandIconProps>]> = [
  [/claude|anthropic|opus|sonnet|haiku|fable/, BrandClaude],
  [/gpt|openai|codex|chatgpt|(^|[/:_-])o\d/, BrandOpenai],
  [/gemini|gemma/, BrandGemini],
  [/deepseek/, BrandDeepseek],
  [/grok|(^|[^a-z])xai/, BrandGrok],
  [/kimi|moonshot/, BrandKimi],
  [/llama|meta/, BrandMeta],
  [/mistral|mixtral|codestral|magistral|devstral/, BrandMistral],
  [/qwen|qwq/, BrandQwen],
  [/minimax/, BrandMinimax],
  [/glm|zhipu|z-ai|zai\//, BrandZai],
];

/** The maker's logo for a model; Xyne's mark for Auto (null) and for models of no maker we know. */
function ModelLogo({
  model,
  className,
}: {
  model: { id: string; name: string } | null;
  className: string;
}): ReactElement {
  const key = model ? `${model.id} ${model.name}`.toLowerCase() : '';
  const Logo = (key && MODEL_LOGOS.find(([pattern]) => pattern.test(key))?.[1]) || BrandXyne;
  return <Logo className={className} />;
}

interface HarnessGroup {
  key: string;
  title: string;
  current: ClawAgentModel[];
}

/**
 * Device models under one heading per CLI ("Claude Code · Local"): the CLI's own
 * default first, as "Default", then its current models. Older models are left out.
 */
function groupByHarness(models: ClawAgentModel[]): HarnessGroup[] {
  const groups = new Map<string, HarnessGroup>();
  for (const m of models) {
    const harness = m.harness ?? m.id;
    let group = groups.get(harness);
    if (!group) {
      const label = harnessLabel(harness);
      group = {
        key: harness,
        title: `${label} · Local`,
        current: [],
      };
      groups.set(harness, group);
    }
    if (!m.harnessModel) {
      group.current.unshift({
        ...m,
        name: 'Default',
        description: `Whatever ${harnessLabel(harness)} is set to`,
      });
    } else if (!m.legacy) group.current.push(m);
  }
  return [...groups.values()];
}

/** What a row hides: the model's own words and id, in a card beside the list. */
function ModelDetails({
  model,
  auto,
}: {
  model: Pick<ClawAgentModel, 'id' | 'name' | 'description'>;
  auto: boolean;
}): ReactElement {
  return (
    <div className='flex flex-col gap-1'>
      <span className='flex items-center gap-2 text-sm text-foreground'>
        <ModelLogo model={auto ? null : model} className='size-4 shrink-0' />
        {model.name}
      </span>
      {model.description && (
        <span className='text-[13px] leading-snug text-muted-foreground'>{model.description}</span>
      )}
      <span className='break-all font-mono text-[11px] text-muted-foreground/80'>{model.id}</span>
    </div>
  );
}

function ModelRow({
  model,
  auto = false,
  hint,
  selected,
  onPick,
  disabledReason,
}: {
  model: Pick<ClawAgentModel, 'id' | 'name' | 'description' | 'provider'> & {
    recommended?: boolean;
  };
  /** The Auto row: Xyne picks the model, so it carries Xyne's mark. */
  auto?: boolean;
  /** Muted words after the name ("Recommended", Auto's model). */
  hint?: string | undefined;
  selected: boolean;
  onPick: () => void;
  disabledReason?: string | null | undefined;
}): ReactElement {
  const after = hint ?? (model.recommended ? 'Recommended' : undefined);
  return (
    <Tooltip
      content={<ModelDetails model={model} auto={auto} />}
      side='left'
      align='start'
      sideOffset={16}
      delayDuration={300}
      showArrow={false}
      collisionPadding={8}
      className='w-64 rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-lg'
    >
      <button
        type='button'
        role='option'
        data-theme-tokens=''
        aria-selected={selected}
        aria-disabled={Boolean(disabledReason)}
        disabled={Boolean(disabledReason)}
        title={disabledReason ?? undefined}
        onClick={onPick}
        className={cn(
          ROW,
          selected && 'bg-secondary',
          'disabled:opacity-50 disabled:hover:bg-transparent',
        )}
        data-track-category='Composer'
        data-track-name='pick-model'
      >
        <ModelLogo model={auto ? null : model} className='size-4 shrink-0 text-foreground' />
        <span className='flex min-w-0 flex-1 items-baseline gap-1.5'>
          <span className='truncate text-sm text-foreground'>{model.name}</span>
          {after && (
            <span className='shrink-0 truncate text-xs text-muted-foreground'>{after}</span>
          )}
        </span>
        <CheckTickSingle
          className={cn('size-4 shrink-0 text-foreground', !selected && 'invisible')}
        />
      </button>
    </Tooltip>
  );
}

/**
 * The model control: a footer pill (logo · model · effort) opening one card — a searchable
 * model list, the effort slider and the Fast switch. Every change applies in place and the
 * card stays open, so model, effort and speed can be set together.
 */
export function ComposerModelPicker({
  agentSlug,
  value,
  onChange,
  disabled = false,
  showFast = true,
  provider = null,
  localOnlyReason = null,
}: {
  agentSlug: string;
  value: ModelChoice;
  onChange: (next: ModelChoice) => void;
  /** While a reply is streaming: the pill can't be opened. */
  disabled?: boolean;
  /** False where speed isn't a choice (an instant agent always runs instant). */
  showFast?: boolean;
  provider?: ComposerProviderControl | null;
  localOnlyReason?: string | null;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const { data, isLoading, isError, refetch } = useComposerModels(agentSlug);
  const models = useMemo(() => data?.models ?? [], [data]);
  const selected = models.find(m => m.id === value.model) ?? null;
  const modelLabel =
    selected?.provider === 'local-harness' && !selected.harnessModel && selected.harness
      ? harnessLabel(selected.harness)
      : (selected?.name ?? 'Auto');
  const effortLabel =
    THINKING_LEVELS.find(l => l.value === value.thinkingLevel && l.value !== null)?.label ?? null;

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  // The search takes focus on open, so typing filters straight away.
  useEffect(() => {
    if (!open) return undefined;
    const id = window.requestAnimationFrame(() => searchRef.current?.focus());
    return (): void => window.cancelAnimationFrame(id);
  }, [open]);

  const q = query.trim().toLowerCase();
  const { device, cloud } = useMemo(() => {
    const matches = models.filter(
      m =>
        !q ||
        m.name.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        (m.harness !== undefined && harnessLabel(m.harness).toLowerCase().includes(q)),
    );
    return {
      device: groupByHarness(matches.filter(m => m.provider === 'local-harness')),
      cloud: matches.filter(m => m.provider !== 'local-harness'),
    };
  }, [models, q]);
  const showAuto = !q || 'auto'.includes(q);

  const pick = (model: string | null): void => onChange({ ...value, model });

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side='top'
      align='end'
      sideOffset={8}
      className='w-[22rem] max-w-[calc(100vw-2rem)] overflow-hidden rounded-[22px] p-0'
      onOpenAutoFocus={e => e.preventDefault()}
      trigger={
        <button
          type='button'
          aria-label={`Model: ${modelLabel}, effort ${effortLabel ?? 'Auto'}`}
          title={selected?.id ?? 'Agent default'}
          disabled={disabled}
          className={cn(
            'inline-flex h-8 max-w-[18rem] shrink-0 items-center gap-1.5 rounded-full px-3 text-sm',
            'transition-[color,background-color,scale] duration-150 ease-out active:scale-[0.97]',
            'text-foreground [@media(hover:hover)]:hover:bg-secondary data-[state=open]:bg-secondary disabled:pointer-events-none disabled:opacity-60',
            'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-foreground/30',
          )}
          data-track-category='Composer'
          data-track-name='open-model-picker'
        >
          <ModelLogo model={selected} className='size-4 shrink-0 text-foreground' />
          <span className='truncate'>{modelLabel}</span>
          {effortLabel && <span className='shrink-0 text-muted-foreground'>{effortLabel}</span>}
          {showFast && value.fast && (
            <LightningThunderElectricOn
              className='size-3.5 shrink-0 text-muted-foreground'
              aria-label='Fast'
            />
          )}
        </button>
      }
    >
      <>
        <div className='flex h-[19rem] min-h-0'>
          {/* Models */}
          <div className='flex min-w-0 flex-1 flex-col'>
            <div className='flex h-11 shrink-0 items-center gap-2.5 px-4'>
              <SearchDefault className='size-4 shrink-0 text-muted-foreground' />
              <input
                ref={searchRef}
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder='Search models'
                aria-label='Search models'
                className='min-w-0 flex-1 bg-transparent text-base text-foreground outline-hidden placeholder:text-muted-foreground sm:text-sm'
                data-track-category='Composer'
                data-track-name='search-models'
              />
            </div>
            <div className='mx-2 h-px bg-border' />
            <div
              role='listbox'
              data-theme-tokens=''
              aria-label='Models'
              className='min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5 [scrollbar-color:hsl(var(--foreground)/0.2)_transparent] [scrollbar-width:thin]'
            >
              {isLoading &&
                [70, 55, 62, 48].map(w => (
                  <div
                    key={w}
                    className='flex h-11 items-center gap-2.5 px-2.5'
                    role='status'
                    aria-label='Loading models'
                  >
                    <span className='size-4 shrink-0 animate-pulse rounded bg-secondary' />
                    <span
                      className='h-3 animate-pulse rounded bg-secondary'
                      style={{ width: `${w}%` }}
                    />
                  </div>
                ))}
              {isError && (
                <div className='flex items-center justify-between gap-2 px-2.5 py-2 text-sm text-muted-foreground'>
                  <span>Couldn’t load models.</span>
                  <button
                    type='button'
                    onClick={refetch}
                    className='rounded-lg px-2 py-1 text-xs text-foreground [@media(hover:hover)]:hover:bg-secondary'
                    data-track-category='Composer'
                    data-track-name='retry-models'
                  >
                    Try again
                  </button>
                </div>
              )}
              {!isLoading && !isError && (
                <>
                  {showAuto && (
                    <ModelRow
                      model={{
                        id: data?.defaultModel ?? 'auto',
                        name: 'Auto',
                        description: data?.defaultModelName
                          ? `The agent’s default · ${data.defaultModelName}`
                          : 'The agent’s default',
                      }}
                      auto
                      hint={data?.defaultModelName ?? undefined}
                      selected={value.model === null}
                      onPick={() => pick(null)}
                      disabledReason={localOnlyReason}
                    />
                  )}
                  {device.map(group => (
                    <div key={group.key} role='group' aria-label={group.title} className={SECTION}>
                      <div className={GROUP}>
                        <Laptop className='size-4 shrink-0' aria-hidden />
                        <span className='truncate'>{group.title}</span>
                      </div>
                      {group.current.map(m => (
                        <ModelRow
                          key={m.id}
                          model={m}
                          selected={value.model === m.id}
                          onPick={() => pick(m.id)}
                        />
                      ))}
                    </div>
                  ))}
                  {cloud.length > 0 && (
                    <div role='group' aria-label='Cloud' className={SECTION}>
                      <div className={GROUP}>
                        <CloudDefault className='size-4 shrink-0' aria-hidden />
                        Cloud
                      </div>
                      {localOnlyReason && (
                        <div className='px-2.5 pb-1 text-xs leading-snug text-muted-foreground'>
                          {localOnlyReason}
                        </div>
                      )}
                      {cloud.map(m => (
                        <ModelRow
                          key={m.id}
                          model={m}
                          selected={value.model === m.id}
                          onPick={() => pick(m.id)}
                          disabledReason={localOnlyReason}
                        />
                      ))}
                    </div>
                  )}
                  {device.length === 0 && cloud.length === 0 && q && (
                    <div className='px-2.5 py-2 text-sm text-muted-foreground'>
                      No models match “{query.trim()}”
                    </div>
                  )}
                  {models.length === 0 && !q && (
                    <div className='px-2.5 py-2 text-sm text-muted-foreground'>
                      This agent has no models to pick from; it runs on its default.
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        <div className='border-t border-border'>
          {provider && <ComposerProviderRow provider={provider} />}
          <EffortSlider
            value={value.thinkingLevel}
            onChange={thinkingLevel => onChange({ ...value, thinkingLevel })}
            trailing={
              showFast && (
                <button
                  type='button'
                  role='switch'
                  aria-checked={value.fast}
                  onClick={() => onChange({ ...value, fast: !value.fast })}
                  className='flex h-8 items-center gap-1.5 rounded-full ps-2 text-sm text-muted-foreground outline-hidden transition-[color] duration-150 ease-out [@media(hover:hover)]:hover:text-foreground focus-visible:ring-2 focus-visible:ring-foreground/30 aria-checked:text-foreground'
                  data-track-category='Composer'
                  data-track-name='speed-fast'
                >
                  <LightningThunderElectricOn className='size-3.5 shrink-0' aria-hidden />
                  Fast
                  <span
                    aria-hidden
                    className={cn(
                      'relative ms-1 h-5 w-9 shrink-0 rounded-full transition-[background-color] duration-150 ease-out',
                      value.fast ? ACCENT_FILL : 'bg-foreground/15',
                    )}
                  >
                    <span
                      className={cn(
                        'absolute left-0.5 top-0.5 size-4 rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.2)] transition-transform duration-150 ease-out',
                        value.fast && 'translate-x-4',
                      )}
                    />
                  </span>
                </button>
              )
            }
          />
        </div>
      </>
    </Popover>
  );
}
