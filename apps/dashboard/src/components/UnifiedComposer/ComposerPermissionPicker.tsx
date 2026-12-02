import { useEffect, useRef, useState, type ReactElement } from 'react';
import {
  CheckTickSingle,
  ClipboardText,
  LockClose,
  PencilEditLine,
  ShieldCheck,
  ShieldOff,
} from '@xyne/icons';
import { Popover } from '@/components/ui/Popover/Popover';
import { cn } from '@/utils/classNames';

// Permission modes, as T3 Code has them (packages/contracts/src/providerPolicy.ts and
// apps/web/src/components/chat/runtimeModeConfig.ts): four modes ranked by how much the
// agent may do without asking, one shared set for every provider.

export type RuntimeMode = 'approval-required' | 'auto-accept-edits' | 'auto' | 'full-access';

export const DEFAULT_RUNTIME_MODE: RuntimeMode = 'auto-accept-edits';

export const RUNTIME_MODES: readonly RuntimeMode[] = [
  'approval-required',
  'auto-accept-edits',
  'auto',
  'full-access',
];

/* eslint-disable @typescript-eslint/naming-convention -- mode ids are T3 Code's RuntimeMode values */
const RUNTIME_MODE_RANK: Record<RuntimeMode, number> = {
  'approval-required': 0,
  'auto-accept-edits': 1,
  auto: 2,
  'full-access': 3,
};

export const RUNTIME_MODE_LABELS: Record<RuntimeMode, { label: string; description: string }> = {
  'approval-required': {
    label: 'Supervised',
    description: 'Ask before commands and file changes.',
  },
  'auto-accept-edits': {
    label: 'Auto-accept edits',
    description: 'Auto-approve edits, ask before other actions.',
  },
  auto: {
    label: 'Auto',
    description: 'Supported providers approve routine actions; others still ask.',
  },
  'full-access': { label: 'Full access', description: 'Allow commands and edits without prompts.' },
};
/* eslint-enable @typescript-eslint/naming-convention */

function ModeIcon({ mode, className }: { mode: RuntimeMode; className: string }): ReactElement {
  switch (mode) {
    case 'approval-required':
      return <LockClose className={className} aria-hidden />;
    case 'auto-accept-edits':
      return <PencilEditLine className={className} aria-hidden />;
    case 'auto':
      return <ShieldCheck className={className} aria-hidden />;
    default:
      return <ShieldOff className={className} aria-hidden />;
  }
}

/** Whether `mode` grants the agent more than `ceiling`; no ceiling allows every mode. */
export function isRuntimeModeAbove(mode: RuntimeMode, ceiling: RuntimeMode | undefined): boolean {
  return ceiling !== undefined && RUNTIME_MODE_RANK[mode] > RUNTIME_MODE_RANK[ceiling];
}

/** The modes a provider supports (all when it reports none) and the mode it really runs in. */
export function resolveCompatibleRuntimeMode(
  mode: RuntimeMode,
  supported: readonly RuntimeMode[] | undefined,
): { modes: RuntimeMode[]; mode: RuntimeMode } {
  const modes =
    supported && supported.length > 0
      ? RUNTIME_MODES.filter(m => supported.includes(m))
      : [...RUNTIME_MODES];
  return { modes, mode: modes.includes(mode) ? mode : (modes[0] ?? mode) };
}

export interface RuntimeModeOption {
  mode: RuntimeMode;
  /** Set when the mode can't be picked (an admin ceiling); shown instead of the description. */
  disabledReason?: string;
}

const MODE_ROW = cn(
  'flex w-full items-start gap-3 rounded-xl px-2.5 py-2 text-left outline-hidden',
  'transition-[background-color] duration-150 ease-out [@media(hover:hover)]:hover:bg-secondary focus-visible:bg-secondary',
  'disabled:cursor-not-allowed disabled:opacity-40',
);

const PLAN_LABEL = {
  label: 'Plan',
  description: 'Plans first and changes nothing; builds after you approve.',
};

/**
 * Full access is the one mode that lifts every guard, so it reads as a warning: one orange
 * hue, re-picked per surface. Midnight sets data-theme, not the `.dark` class Tailwind's
 * `dark:` keys on, so it needs its own selector.
 */
const WARNING = 'text-[oklch(0.54_0.142_50)] [[data-theme=midnight]_&]:text-[oklch(0.72_0.16_50)]';

/**
 * The permission control: a pill in the footer naming the mode, opening a list of the
 * modes — icon, name, what it allows — with the current one ticked. A pick closes it.
 */
export function ComposerPermissionPicker({
  value,
  options,
  onChange,
  isDefault,
  plan = null,
}: {
  value: RuntimeMode;
  options: readonly RuntimeModeOption[];
  onChange: (mode: RuntimeMode) => void;
  /** The pill is muted while the mode is the user's default, and stands out otherwise. */
  isDefault: boolean;
  plan?: { on: boolean; onChange: (on: boolean) => void } | null;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const planOn = plan?.on ?? false;
  const current = planOn ? PLAN_LABEL : RUNTIME_MODE_LABELS[value];
  const warnTrigger = !planOn && value === 'full-access';

  // ⌘⇧A opens the permissions, as in T3 Code.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setOpen(o => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return (): void => window.removeEventListener('keydown', onKey);
  }, []);

  // The current mode takes focus when the list opens, so arrows work straight away.
  useEffect(() => {
    if (!open) return undefined;
    const id = window.requestAnimationFrame(() =>
      listRef.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus(),
    );
    return (): void => window.cancelAnimationFrame(id);
  }, [open]);

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side='top'
      align='start'
      sideOffset={8}
      className='w-[30rem] max-w-[calc(100vw-2rem)] rounded-2xl p-1.5'
      trigger={
        <button
          type='button'
          aria-label={`Permissions: ${current.label}`}
          title={`${current.label}: ${current.description} (⌘⇧A${plan ? ', ⇧Tab toggles Plan' : ''})`}
          className={cn(
            'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full pe-3 ps-2.5 text-sm',
            'transition-[color,background-color,scale] duration-150 ease-out active:scale-[0.97]',
            '[@media(hover:hover)]:hover:bg-secondary data-[state=open]:bg-secondary',
            !warnTrigger &&
              '[@media(hover:hover)]:hover:text-foreground data-[state=open]:text-foreground',
            'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-foreground/30',
            warnTrigger
              ? WARNING
              : isDefault && !planOn
                ? 'text-muted-foreground'
                : 'text-foreground',
          )}
          data-track-category='Composer'
          data-track-name='open-permissions'
        >
          {planOn ? (
            <ClipboardText className='size-4 shrink-0' aria-hidden />
          ) : (
            <ModeIcon mode={value} className='size-4 shrink-0' />
          )}
          {current.label}
        </button>
      }
    >
      <div className='flex items-baseline justify-between gap-3 px-2.5 pb-1 pt-1.5'>
        <p className='text-sm text-muted-foreground'>
          {plan ? 'How should Xyne work?' : 'How should Xyne actions be approved?'}
        </p>
      </div>
      <div
        ref={listRef}
        role='radiogroup'
        aria-label='Permissions'
        tabIndex={-1}
        className='grid gap-0.5'
        onKeyDown={e => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          const items = Array.from(
            e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)'),
          );
          const index = items.findIndex(item => item === document.activeElement);
          const next = items[index + (e.key === 'ArrowDown' ? 1 : -1)];
          if (index < 0 || !next) return;
          e.preventDefault();
          next.focus();
        }}
      >
        {plan && (
          <button
            type='button'
            role='radio'
            aria-checked={planOn}
            tabIndex={planOn ? 0 : -1}
            onClick={() => {
              if (!planOn) plan.onChange(true);
              setOpen(false);
            }}
            className={MODE_ROW}
            data-track-category='Composer'
            data-track-name='permission-plan'
          >
            <ClipboardText
              className='mt-0.5 size-[18px] shrink-0 text-muted-foreground'
              aria-hidden
            />
            <span className='flex min-w-0 flex-1 flex-col'>
              <span className='text-sm text-foreground'>{PLAN_LABEL.label}</span>
              <span className='text-[13px] leading-snug text-muted-foreground'>
                {PLAN_LABEL.description}
              </span>
            </span>
            <CheckTickSingle
              className={cn('mt-2.5 size-4 shrink-0 text-foreground', !planOn && 'invisible')}
              aria-hidden
            />
          </button>
        )}
        {options.map(option => {
          const checked = !planOn && option.mode === value;
          const { label, description } = RUNTIME_MODE_LABELS[option.mode];
          const warn = option.mode === 'full-access';
          return (
            <button
              key={option.mode}
              type='button'
              role='radio'
              aria-checked={checked}
              tabIndex={checked ? 0 : -1}
              disabled={option.disabledReason !== undefined}
              onClick={() => {
                if (planOn) plan?.onChange(false);
                if (option.mode !== value) onChange(option.mode);
                setOpen(false);
              }}
              className={MODE_ROW}
              data-track-category='Composer'
              data-track-name={`permission-${option.mode}`}
            >
              <ModeIcon
                mode={option.mode}
                className={cn(
                  'mt-0.5 size-[18px] shrink-0',
                  warn ? WARNING : 'text-muted-foreground',
                )}
              />
              <span className='flex min-w-0 flex-1 flex-col'>
                <span className={cn('text-sm', warn ? WARNING : 'text-foreground')}>{label}</span>
                <span
                  className={cn(
                    'text-[13px] leading-snug',
                    warn ? WARNING : 'text-muted-foreground',
                  )}
                >
                  {option.disabledReason ?? description}
                </span>
              </span>
              <CheckTickSingle
                className={cn('mt-2.5 size-4 shrink-0 text-foreground', !checked && 'invisible')}
                aria-hidden
              />
            </button>
          );
        })}
      </div>
    </Popover>
  );
}
