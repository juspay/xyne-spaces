import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import type { Editor } from '@tiptap/react';
import type { CommandDef } from '@xyne/shared/commands';
import { Command } from 'cmdk';
import type { ActiveTrigger } from '../Composer/Composer.types';
import { ATOM_PLACEHOLDER } from '../Composer/Composer.utils';
import { CommandIcon } from './CommandIcon';

/** Commands matching the typed query; a name that starts with it ranks first. */
function rankCommands(commands: readonly CommandDef[], query: string): CommandDef[] {
  const q = query.toLowerCase();
  const filtered = commands.filter(
    c =>
      !q ||
      c.name.includes(q) ||
      (c.aliases ?? []).some(a => a.includes(q)) ||
      c.label.toLowerCase().includes(q),
  );
  return [...filtered].sort(
    (a, b) => Number(!a.name.startsWith(q)) - Number(!b.name.startsWith(q)),
  );
}

const ROW =
  'flex h-9 cursor-pointer items-center gap-2.5 rounded-xl px-2.5 text-sm text-foreground transition-[background-color] duration-150 ease-out aria-selected:!bg-secondary';

/** One row per command: icon, its name, what it does. */
function CommandRows({
  commands,
  query,
  onSelect,
}: {
  commands: readonly CommandDef[];
  query: string;
  onSelect: (command: CommandDef) => void;
}): ReactElement {
  const ranked = rankCommands(commands, query);
  const listRef = useRef<HTMLDivElement>(null);
  const [value, setValue] = useState('');
  // The best match is highlighted as the results change, so Enter takes it.
  useEffect(() => {
    setValue(ranked[0] ? `command-${ranked[0].name}` : '');
    listRef.current?.scrollTo({ top: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset on new results only
  }, [query, ranked.length]);

  return (
    <Command shouldFilter={false} loop value={value} onValueChange={setValue}>
      <Command.List ref={listRef} className='max-h-[min(360px,50vh)] overflow-y-auto'>
        {ranked.length === 0 && (
          <div className='px-2.5 py-2 text-sm text-muted-foreground'>
            No commands match “/{query}”
          </div>
        )}
        {ranked.map(command => (
          <Command.Item
            key={command.name}
            value={`command-${command.name}`}
            onSelect={() => onSelect(command)}
            className={ROW}
            data-track-category='Composer'
            data-track-name='slash-command-pick'
            data-track-metadata={JSON.stringify({ command: command.name })}
          >
            <span className='text-muted-foreground'>
              <CommandIcon name={command.name} />
            </span>
            <span className='shrink-0'>{command.label}</span>
            {command.argsHint && (
              <span className='shrink-0 font-mono text-xs text-muted-foreground/70'>
                {command.argsHint}
              </span>
            )}
            <span className='min-w-0 truncate text-muted-foreground'>{command.help}</span>
          </Command.Item>
        ))}
      </Command.List>
    </Command>
  );
}

/**
 * The "/" command menu: a flat list of the shared commands with icons. The host puts
 * `menu` wherever it should appear (our composer: inside the lip) and wires the
 * editor props. The list never takes focus — the caret stays in the text — so
 * arrows, Enter and Tab are handed to it, like in the AI composer.
 */
export function useSlashCommands(commands: readonly CommandDef[]): {
  menu: ReactElement | null;
  editorProps: {
    triggers: readonly ['/'];
    onReady: (editor: Editor) => void;
    onTriggerChange: (trigger: ActiveTrigger | null) => void;
    onKeyDown: (event: KeyboardEvent) => boolean;
  };
} {
  const editorRef = useRef<Editor | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [trigger, setTrigger] = useState<ActiveTrigger | null>(null);
  // Escape closes the menu for this "/" only; typing a new one opens it again.
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);

  const active =
    trigger && trigger.char === '/' && trigger.from !== dismissedAt && commands.length > 0
      ? trigger
      : null;
  const activeRef = useRef(active);
  activeRef.current = active;

  const run = useCallback((command: CommandDef): void => {
    const editor = editorRef.current;
    const current = activeRef.current;
    if (!editor || !current) return;
    // A chip, not text, so the picked command reads differently from what's typed.
    const chip = [
      { type: 'slashCommand', attrs: { name: command.name, label: command.label } },
      { type: 'text', text: ' ' },
    ];
    const { doc } = editor.state;
    const first = doc.firstChild;
    const typedBefore = doc.textBetween(0, current.from, '\n', ATOM_PLACEHOLDER).trim() !== '';
    if (!typedBefore || !first?.isTextblock) {
      const $to = doc.resolve(current.to);
      const spaced =
        $to.parent.textBetween(
          $to.parentOffset,
          Math.min($to.parentOffset + 1, $to.parent.content.size),
          undefined,
          ATOM_PLACEHOLDER,
        ) === ' ';
      editor
        .chain()
        .focus()
        .insertContentAt({ from: current.from, to: current.to }, spaced ? chip.slice(0, 1) : chip)
        .setTextSelection(current.from + 2)
        .run();
      return;
    }
    // Typed mid-message: the agent reads a command at the start, so the pick goes there
    // (replacing one already there) and the caret stays where the writing was.
    const lead = first.firstChild;
    let leading = 0;
    if (lead?.type.name === 'slashCommand') {
      const after = first.textBetween(
        lead.nodeSize,
        Math.min(lead.nodeSize + 1, first.content.size),
      );
      leading = lead.nodeSize + (after === ' ' ? 1 : 0);
    } else {
      const text = first.textBetween(0, first.content.size, undefined, ATOM_PLACEHOLDER);
      leading = /^\s*\/[^\s@#/]*\s?/.exec(text)?.[0].length ?? 0;
    }
    editor
      .chain()
      .focus()
      .deleteRange({ from: current.from, to: current.to })
      .insertContentAt({ from: 1, to: 1 + leading }, chip)
      // The chip is one position and its space another.
      .setTextSelection(current.from - leading + 2)
      .run();
  }, []);

  const onTriggerChange = useCallback((next: ActiveTrigger | null): void => {
    setTrigger(next);
    if (!next) setDismissedAt(null);
  }, []);

  const onKeyDown = useCallback((event: KeyboardEvent): boolean => {
    const current = activeRef.current;
    if (!current) return false;
    if (event.key === 'Escape') {
      event.preventDefault();
      setDismissedAt(current.from);
      return true;
    }
    const navigates =
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'Tab' ||
      (event.key === 'Enter' && !event.shiftKey && !event.isComposing);
    const root = menuRef.current?.querySelector<HTMLElement>('[cmdk-root]');
    if (navigates && root?.querySelector('[cmdk-item]')) {
      event.preventDefault();
      root.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: event.key === 'Tab' ? 'Enter' : event.key,
          bubbles: true,
          cancelable: true,
        }),
      );
      return true;
    }
    return false;
  }, []);

  const onReady = useCallback((editor: Editor): void => {
    editorRef.current = editor;
  }, []);

  const menu = active ? (
    <div
      ref={menuRef}
      // Clicks in the list must not blur the text; the caret stays put.
      role='presentation'
      onMouseDown={e => e.preventDefault()}
      className='text-foreground'
    >
      <CommandRows query={active.query} commands={commands} onSelect={run} />
    </div>
  ) : null;

  return { menu, editorProps: { triggers: ['/'] as const, onReady, onTriggerChange, onKeyDown } };
}
