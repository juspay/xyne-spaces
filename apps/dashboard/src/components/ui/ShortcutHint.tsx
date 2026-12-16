import type { ReactElement } from 'react';
import { Kbd } from '@xyne/ui/components/kbd';
import { usePlatform } from '../../hooks/usePlatform';
import { formatShortcut, getShortcut } from '../../shortcuts';
import type { ShortcutId } from '../../shortcuts';
import { isElectronApp } from '../../utils/electronApp';

interface ShortcutHintProps {
  /** Literal combo, e.g. 'mod+o'. Takes precedence over `shortcut`. */
  keys?: string;
  /** Catalog id to read the combo from, so a rebind updates every trigger. */
  shortcut?: ShortcutId;
  className?: string;
  /**
   * `ghost` (the default) is dim text for annotations in tooltips, menu rows and
   * buttons; `default` is a bordered chip, for a hint that is part of a sentence.
   */
  variant?: 'ghost' | 'default';
}

/**
 * Resolve the combo to advertise for a catalog entry, or undefined when the
 * binding cannot fire here — Electron-only shortcuts are dead in the browser
 * and must not be promised.
 */
export const resolveShortcutKeys = (shortcut: ShortcutId): string | undefined => {
  const definition = getShortcut(shortcut);
  if (!definition || (definition.electronOnly === true && !isElectronApp())) return undefined;

  const bound = definition.displayKeys ?? definition.keys;
  return Array.isArray(bound) ? bound[0] : bound;
};

const ARIA_KEYS: Record<string, string> = {
  esc: 'Escape',
  escape: 'Escape',
  enter: 'Enter',
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
  comma: ',',
  space: 'Space',
  delete: 'Delete',
  backspace: 'Backspace',
};

/**
 * The `aria-keyshortcuts` value for a catalog entry, e.g. 'mod+shift+h' becomes
 * 'Meta+Shift+H Control+Shift+H'. Put it on the control the shortcut triggers, since
 * the visible hint is aria-hidden. Undefined when the binding cannot fire here.
 */
export const ariaKeyShortcuts = (shortcut: ShortcutId): string | undefined => {
  const combo = resolveShortcutKeys(shortcut);
  if (combo === undefined) return undefined;
  const parts = combo.split('+');
  const base = parts.pop() ?? '';
  const key = ARIA_KEYS[base.toLowerCase()] ?? (base.length === 1 ? base.toUpperCase() : base);
  const mods = parts.map(part => part.toLowerCase());
  const spell = (meta: string): string =>
    [
      ...mods.map(m =>
        m === 'mod'
          ? meta
          : m === 'ctrl'
            ? 'Control'
            : m === 'alt'
              ? 'Alt'
              : m === 'shift'
                ? 'Shift'
                : m,
      ),
      key,
    ].join('+');
  return mods.includes('mod') ? `${spell('Meta')} ${spell('Control')}` : spell('Meta');
};

export const ShortcutHint = ({
  keys,
  shortcut,
  className,
  variant = 'ghost',
}: ShortcutHintProps): ReactElement | null => {
  const { isMobile, isMac } = usePlatform();
  const combo = keys ?? (shortcut !== undefined ? resolveShortcutKeys(shortcut) : undefined);

  if (isMobile || combo === undefined) return null;

  return (
    <Kbd variant={variant} aria-hidden='true' className={className}>
      {formatShortcut(combo, isMac)}
    </Kbd>
  );
};

export default ShortcutHint;
