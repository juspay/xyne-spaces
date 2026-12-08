import {
  HOLD_BLOCK_GAP,
  HOLD_EDGE_INSET,
  HOLD_MAX_CARD_SHARE,
  HOLD_MENU_PADDING,
  HOLD_MENU_ROW_HEIGHT,
  HOLD_MIN_MENU_ROWS,
  HOLD_RAIL_HEIGHT,
} from '../constants/reactions';
import type { WindowRect } from './window-rect';

/** The slice of the classic `MessageAction` the menu orders and relabels. */
export type HoldMenuActionInput = {
  id: string;
  label: string;
  visible: boolean;
  variant?: 'default' | 'destructive' | undefined;
};

/**
 * The menu's order (Figma "Hold a message"): the Figma rows as drawn, with
 * the rows Figma does not show slotted beside their nearest kin. Anything
 * else follows in the classic order; destructive rows always come last.
 */
const MENU_ORDER: readonly string[] = [
  'reply-in-thread',
  'send-to-channel',
  'copy-message',
  'copy-link',
  'forward-message',
  'copy-image',
  'pin',
  'bookmark',
  'remind-me',
  'mark-as-unread',
  'edit-in-chat',
  'start-call',
  'ask-ai',
];

/**
 * Figma wording where the design names an action, sentence case throughout.
 * Toggles word themselves by the label the classic hook produced.
 */
const FIGMA_LABELS = new Map<string, string | ((classicLabel: string) => string)>([
  ['reply-in-thread', 'Reply in thread'],
  ['send-to-channel', 'Send to channel'],
  ['copy-message', 'Copy message'],
  ['copy-link', 'Copy link'],
  ['forward-message', 'Forward message'],
  ['copy-image', 'Copy image'],
  [
    'pin',
    (classic: string): string => (classic.startsWith('Unpin') ? 'Unpin message' : 'Pin message'),
  ],
  [
    'bookmark',
    (classic: string): string =>
      classic.startsWith('Remove') ? 'Remove bookmark' : 'Add bookmark',
  ],
  ['remind-me', 'Remind me'],
  ['mark-as-unread', 'Mark as unread'],
  ['edit-in-chat', 'Edit message'],
  ['start-call', 'Start call'],
  ['ask-ai', 'Ask Xyne about this'],
  ['delete', 'Delete message'],
]);

/** "Retry Send" -> "Retry send"; all-caps words such as "AI" stay as they are. */
function sentenceCase(label: string): string {
  return label
    .split(' ')
    .map((word, index) =>
      index === 0 || word.length < 2 || word === word.toUpperCase() ? word : word.toLowerCase(),
    )
    .join(' ');
}

/**
 * What the menu confirms after a copy row, which otherwise only buzzes. Only
 * synchronous copies: copying an image is async and can fail, so its row
 * keeps the classic success buzz and failure alert.
 */
const COPIED_NOTICES = new Map<string, string>([
  ['copy-message', 'Copied'],
  ['copy-link', 'Link copied'],
]);

export function holdMenuCopiedNotice(id: string): string | null {
  return COPIED_NOTICES.get(id) ?? null;
}

/** A row the redesign answers with its own tray, in place of the classic sheet it would open. */
export type HoldMenuTray = 'remind' | 'forward';

const TRAYS = new Map<string, HoldMenuTray>([
  ['remind-me', 'remind'],
  ['forward-message', 'forward'],
]);

export function holdMenuTray(id: string): HoldMenuTray | null {
  return TRAYS.get(id) ?? null;
}

export function holdMenuLabel(id: string, classicLabel: string): string {
  const mapped = FIGMA_LABELS.get(id);
  if (mapped === undefined) return sentenceCase(classicLabel);
  return typeof mapped === 'function' ? mapped(classicLabel) : mapped;
}

/**
 * The classic actions in the order the hold menu shows them: the known rows
 * in MENU_ORDER, the rest in the classic order, destructive rows last. Hidden
 * actions are dropped. Pure; never invents or removes a visible action.
 */
export function orderHoldMenuActions<T extends HoldMenuActionInput>(
  actions: readonly T[],
): (T & { menuLabel: string })[] {
  const visible = actions.filter(action => action.visible);
  const menuIndex = (action: T): number => MENU_ORDER.indexOf(action.id);
  const rank = (action: T): number => {
    if (action.variant === 'destructive') return 2;
    return menuIndex(action) >= 0 ? 0 : 1;
  };

  return visible
    .map((action, index) => ({ action, index }))
    .sort((a, b) => {
      const byRank = rank(a.action) - rank(b.action);
      if (byRank !== 0) return byRank;
      if (rank(a.action) === 0) return menuIndex(a.action) - menuIndex(b.action);
      return a.index - b.index;
    })
    .map(({ action }) => ({ ...action, menuLabel: holdMenuLabel(action.id, action.label) }));
}

type HoldLayoutInput = {
  windowHeight: number;
  insetTop: number;
  insetBottom: number;
  /** Where the held row sits, relative to the overlay; null when it could not be measured. */
  rect: Pick<WindowRect, 'y' | 'height'> | null;
  showRail: boolean;
  menuRowCount: number;
};

type HoldLayout = {
  /** Top of the rail (unused when the rail is hidden). */
  railTop: number;
  /** Top of the lifted message; equals the middle of the stack when there is no message. */
  cardTop: number;
  cardHeight: number;
  /** cardTop minus where the row really is, so the card can glide into place. */
  cardShift: number;
  menuTop: number;
  menuHeight: number;
  /** The menu's natural height exceeded the space and it scrolls. */
  menuScrolls: boolean;
};

export const holdMenuNaturalHeight = (rows: number): number =>
  rows * HOLD_MENU_ROW_HEIGHT + HOLD_MENU_PADDING * 2;

/**
 * Stacks rail, message and menu, then slides the stack so all of it stays
 * inside the safe area: a row near the bottom pushes the stack up, one near
 * the top pushes it down. A tall message is clipped to a share of the screen
 * and a long menu scrolls inside its card.
 */
export function computeHoldLayout(input: HoldLayoutInput): HoldLayout {
  const { windowHeight, insetTop, insetBottom, rect, showRail, menuRowCount } = input;
  const minTop = insetTop + HOLD_EDGE_INSET;
  const maxBottom = windowHeight - insetBottom - HOLD_EDGE_INSET;
  const free = Math.max(0, maxBottom - minTop);

  const railBlock = showRail ? HOLD_RAIL_HEIGHT + HOLD_BLOCK_GAP : 0;
  const cardHeight = rect ? Math.min(rect.height, free * HOLD_MAX_CARD_SHARE) : 0;
  const cardBlock = cardHeight > 0 ? cardHeight + HOLD_BLOCK_GAP : 0;

  const natural = holdMenuNaturalHeight(menuRowCount);
  const minMenu = holdMenuNaturalHeight(Math.min(menuRowCount, HOLD_MIN_MENU_ROWS));
  const roomForMenu = Math.max(minMenu, free - railBlock - cardBlock);
  const menuHeight = Math.min(natural, roomForMenu);

  const stackHeight = railBlock + cardBlock + menuHeight;
  const desiredTop = rect ? rect.y - railBlock : minTop + (free - stackHeight) / 2;
  const stackTop = Math.max(minTop, Math.min(desiredTop, maxBottom - stackHeight));

  const cardTop = stackTop + railBlock;
  return {
    railTop: stackTop,
    cardTop,
    cardHeight,
    cardShift: rect ? cardTop - rect.y : 0,
    menuTop: cardTop + cardBlock,
    menuHeight,
    menuScrolls: menuHeight < natural,
  };
}
