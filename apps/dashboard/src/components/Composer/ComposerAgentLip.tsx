import { useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import { Command } from 'cmdk';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Bot, ChevronDown, MultipleCrossCancelDefault, SearchDefault } from '@xyne/icons';
import { Popover } from '../ui/Popover';
import { DEFAULT_AGENT_SLUG } from '../../hooks/useSelectedAgent';
import { useUser } from '../../hooks/useUsers';
import { getAvatarColorHex } from '../ui/Avatar/Avatar';
import { cn } from '../../utils/classNames';
import { TextSwap } from '../UnifiedComposer/TextSwap';
import { useCarryOver } from '../UnifiedComposer/useCarryOver';
import type { ComposerAgentControl } from './Composer.types';
import {
  MENU_SURFACE,
  searchAgentOptions,
  useAgentOptions,
  type AgentOption,
} from './ComposerControls';

const HEX_COLOR = /^#[0-9a-f]{3,8}$/i;

const SIZE_EASE = [0.32, 0.72, 0, 1] as const;
const CHEVRON_WIDTH = 20;
const RESET_WIDTH = 24;

const TINT_TEXT =
  'text-[color-mix(in_oklab,var(--composer-tint,hsl(var(--foreground)))_55%,hsl(var(--foreground)))]';

function pickedAgent(
  agent: ComposerAgentControl | null | undefined,
): ComposerAgentControl['agents'][number] | null {
  if (!agent?.selectedSlug || agent.selectedSlug === DEFAULT_AGENT_SLUG) return null;
  return agent.agents.find(a => a.slug === agent.selectedSlug) ?? null;
}

export function agentTint(
  agent: ComposerAgentControl | null | undefined,
  botUserLoaded: boolean,
): string | null {
  const picked = pickedAgent(agent);
  if (!picked) return null;
  const avatarKey =
    botUserLoaded && picked.botUserId ? picked.botUserId : picked.name.trim() || '?';
  const avatarHex = getAvatarColorHex(avatarKey);
  if (avatarHex) return avatarHex;
  return HEX_COLOR.test(picked.color) ? picked.color : null;
}

export function useAgentTint(agent: ComposerAgentControl | null | undefined): string | null {
  const botUser = useUser(pickedAgent(agent)?.botUserId ?? '');
  return agentTint(agent, Boolean(botUser));
}

export function ComposerAgentLip({
  agent,
  returnFocus,
}: {
  agent: ComposerAgentControl;
  returnFocus: () => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState('');
  const [cardTop, setCardTop] = useState<number | null>(null);
  const reduceMotion = useReducedMotion();
  const surfaceRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const { options, current, fallback } = useAgentOptions(agent);
  const shownValue = useCarryOver('agent-lip-value', current.value);
  const shown =
    shownValue === current.value
      ? current
      : (options.find(option => option.value === shownValue) ?? current);
  const picked = shown.value !== fallback.value;
  const results = searchAgentOptions(options, agent.agents, query);
  const description = results.find(option => option.value === active)?.description ?? null;

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!open || !description || !list) {
      setCardTop(null);
      return undefined;
    }
    const place = (): void => {
      const surface = surfaceRef.current;
      const row = list.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]');
      if (!surface || !row) {
        setCardTop(null);
        return;
      }
      setCardTop(row.getBoundingClientRect().top - surface.getBoundingClientRect().top);
    };
    place();
    list.addEventListener('scroll', place);
    return (): void => list.removeEventListener('scroll', place);
  }, [open, active, description, query]);

  const choose = (option: AgentOption): void => {
    option.run();
    setOpen(false);
    setQuery('');
  };

  const sizeOut = reduceMotion ? { duration: 0 } : { duration: 0.28, ease: SIZE_EASE };
  const sizeIn = reduceMotion ? { duration: 0 } : { duration: 0.32, ease: SIZE_EASE, delay: 0.05 };
  const fade = reduceMotion ? { duration: 0 } : { duration: 0.2, ease: 'easeOut' as const };

  const trigger = (
    <button
      type='button'
      disabled={agent.disabled}
      aria-label={picked ? `Agent: ${shown.label}. Choose another agent` : 'Choose an agent'}
      className={cn(
        'flex h-7 min-w-0 items-center rounded-full ps-2 pe-2.5 text-sm transition-[color,background-color] duration-[620ms,120ms] ease-in-out disabled:pointer-events-none disabled:opacity-60 [@media(hover:hover)]:hover:bg-background/75',
        picked ? TINT_TEXT : 'text-muted-foreground',
        open && 'bg-background/75',
      )}
      data-testid='composer-agent'
      data-track-category='XyneAI'
      data-track-name='OPEN_AGENT_SELECTOR'
    >
      <span className='relative grid size-[18px] shrink-0 place-items-center'>
        <AnimatePresence initial={false}>
          <motion.span
            key={picked ? shown.value : 'idle'}
            className='absolute inset-0 grid place-items-center'
            initial={{ opacity: 0, scale: 0.8, filter: 'blur(2px)' }}
            animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
            exit={{ opacity: 0, scale: 0.8, filter: 'blur(2px)' }}
            transition={fade}
          >
            {picked ? shown.icon(18) : <Bot className='size-4' aria-hidden />}
          </motion.span>
        </AnimatePresence>
      </span>
      <TextSwap className='ms-2' text={picked ? shown.label : 'Agent'} />
      <AnimatePresence initial={false}>
        {!picked && (
          <motion.span
            key='chevron'
            className='flex shrink-0 overflow-hidden'
            initial={{ opacity: 0, width: 0 }}
            animate={{ opacity: 1, width: CHEVRON_WIDTH, transition: sizeIn }}
            exit={{ opacity: 0, width: 0, transition: sizeOut }}
          >
            <span className='flex shrink-0 items-center ps-1.5'>
              <ChevronDown className='size-3.5 shrink-0 opacity-70' aria-hidden />
            </span>
          </motion.span>
        )}
      </AnimatePresence>
    </button>
  );

  return (
    <div className='flex min-w-0 items-center' data-agent-lip={picked ? 'picked' : 'idle'}>
      <Popover
        open={open}
        onOpenChange={next => {
          if (!next) setQuery('');
          setOpen(next);
        }}
        side='top'
        align='start'
        sideOffset={14}
        collisionPadding={12}
        className={cn(MENU_SURFACE, 'relative w-[300px] overflow-visible p-0')}
        onCloseAutoFocus={event => {
          event.preventDefault();
          returnFocus();
        }}
        trigger={trigger}
      >
        <div ref={surfaceRef} className='relative'>
          <Command
            loop
            shouldFilter={false}
            value={active}
            onValueChange={setActive}
            className='flex max-h-[min(420px,60vh)] flex-col'
          >
            <div className='flex items-center gap-2.5 border-b border-border/70 px-4'>
              <SearchDefault className='size-[18px] shrink-0 text-muted-foreground' aria-hidden />
              <Command.Input
                autoFocus
                value={query}
                onValueChange={setQuery}
                placeholder='Search'
                className='h-12 flex-1 bg-transparent text-[15px] outline-hidden placeholder:text-muted-foreground'
                data-track-category='XyneAI'
                data-track-name='SearchAgentSelector'
              />
            </div>
            <Command.List ref={listRef} className='overflow-y-auto p-1.5'>
              <Command.Empty className='px-3 py-4 text-center text-sm text-muted-foreground'>
                No agents match
              </Command.Empty>
              {results.map(option => (
                <Command.Item
                  key={option.value}
                  value={option.value}
                  keywords={[option.label]}
                  onSelect={() => choose(option)}
                  className='flex h-11 w-full cursor-pointer items-center gap-3 rounded-xl px-2.5 text-[15px] text-foreground aria-selected:bg-accent'
                  data-track-category='XyneAI'
                  data-track-name='SELECT_AGENT'
                  data-track-metadata={JSON.stringify({ agentSlug: option.value })}
                >
                  {option.icon(26)}
                  <span className='min-w-0 flex-1 truncate'>{option.label}</span>
                </Command.Item>
              ))}
            </Command.List>
          </Command>
          {description && cardTop !== null && (
            <div
              role='tooltip'
              className='pointer-events-none absolute left-[calc(100%+10px)] hidden w-[260px] rounded-2xl border border-border/70 bg-popover px-4 py-3 text-sm leading-5 text-muted-foreground shadow-[0_12px_36px_-12px_rgba(0,0,0,0.22)] sm:block'
              style={{ top: cardTop }}
            >
              <p className='line-clamp-6 whitespace-pre-line'>{description}</p>
            </div>
          )}
        </div>
      </Popover>
      <AnimatePresence initial={false}>
        {picked && (
          <motion.span
            key='reset'
            className='flex shrink-0 overflow-hidden'
            initial={{ opacity: 0, width: 0, scale: 0.8 }}
            animate={{ opacity: 1, width: RESET_WIDTH, scale: 1, transition: sizeIn }}
            exit={{ opacity: 0, width: 0, scale: 0.8, transition: sizeOut }}
          >
            <button
              type='button'
              disabled={agent.disabled}
              onClick={() => {
                fallback.run();
                returnFocus();
              }}
              aria-label={`Back to ${fallback.label}`}
              title={`Back to ${fallback.label}`}
              className={cn(
                'grid size-6 shrink-0 place-items-center rounded-full transition-[color,background-color] duration-[620ms,120ms] ease-in-out [@media(hover:hover)]:hover:bg-background/75 disabled:pointer-events-none disabled:opacity-60',
                TINT_TEXT,
              )}
              data-track-category='XyneAI'
              data-track-name='RESET_AGENT'
              data-track-metadata={JSON.stringify({ from: current.value, to: fallback.value })}
            >
              <MultipleCrossCancelDefault className='size-4' aria-hidden />
            </button>
          </motion.span>
        )}
      </AnimatePresence>
    </div>
  );
}
