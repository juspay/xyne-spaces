import {
  useEffect,
  useLayoutEffect,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from 'react';
import { prefersReducedMotion } from '../../components/Streams/components/Streams/Streams.utils';
import { useScrollFade } from '../../hooks/useScrollFade';
import { DOCK_CARD_WIDTH_VAR } from './TicketDockWindow';
import type { DockReveal } from './useTicketDock';

/** Widest an open card gets. */
const CARD_MAX_WIDTH_PX = 640;
/** Three cards sit side by side when each can be at least this wide... */
const THREE_UP_MIN_WIDTH_PX = 500;
/** ...and otherwise two do, with a slice of the third showing, never narrower than this. */
const CARD_MIN_WIDTH_PX = 440;
/**
 * How much of a third card shows beside two whole ones. It is what says "more this
 * way", and it is wider than the edge fade so the fade lands on it, not on a card
 * that is fully in view.
 */
const CARD_PEEK_PX = 48;
/** `gap-2` between cards, and the row's `px-2` on the side away from the strip's `pr-6`. */
const CARD_GAP_PX = 8;
const ROW_PAD_PX = 8;
const STRIP_PAD_RIGHT_PX = 24;
/**
 * Streams' settled left fade. A card fades to whatever is behind the dock, and at
 * 16px that is the desk sidebar's or the list's own padding, never their text.
 */
const EDGE_FADE_PX = 16;

/** An element's width, kept current as it resizes. 0 while there is no element. */
const useElementWidth = (element: Element | null): number => {
  const [width, setWidth] = useState(0);
  // Layout effect, so the first paint already has the measured width.
  useLayoutEffect(() => {
    if (!element) {
      setWidth(0);
      return undefined;
    }
    const measure = (): void => setWidth(Math.round(element.getBoundingClientRect().width));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return (): void => observer.disconnect();
  }, [element]);
  return width;
};

/** How wide an open ticket card is in a strip this wide. */
const cardWidthFor = (stripWidth: number): number => {
  if (stripWidth === 0) {
    return CARD_MAX_WIDTH_PX;
  }
  const room = stripWidth - STRIP_PAD_RIGHT_PX - ROW_PAD_PX;
  const threeUp = Math.floor((room - CARD_GAP_PX * 2) / 3);
  if (threeUp >= THREE_UP_MIN_WIDTH_PX) {
    return Math.min(CARD_MAX_WIDTH_PX, threeUp);
  }
  const twoUp = Math.floor((room - CARD_GAP_PX * 2 - CARD_PEEK_PX) / 2);
  return Math.min(CARD_MAX_WIDTH_PX, Math.max(CARD_MIN_WIDTH_PX, twoUp));
};

/**
 * The strip along the bottom of the Desk page that holds the compose windows and
 * the ticket dock, across the page's whole width. Its own area does not take
 * clicks, so the page beneath stays usable wherever nothing is docked.
 *
 * It also sets how wide an open ticket card is: three side by side where they fit
 * at a readable width (a 1920px screen), otherwise two with a slice of the third
 * (a 14-inch laptop).
 */
export const DeskDockStrip = ({ children }: { children: ReactNode }): ReactElement => {
  const [strip, setStrip] = useState<HTMLDivElement | null>(null);
  const width = useElementWidth(strip);

  return (
    <div
      ref={setStrip}
      // `pt-6` leaves room above the windows for their shadows: the strip scrolls
      // sideways when compose windows outgrow it, and a scrolling box clips what
      // leaves it.
      className='absolute inset-x-0 bottom-0 z-50 flex flex-row-reverse items-end gap-3 overflow-x-auto pointer-events-none pr-6 pt-6'
      style={
        {
          scrollbarWidth: 'none',
          [DOCK_CARD_WIDTH_VAR]: `${cardWidthFor(width)}px`,
        } as CSSProperties
      }
    >
      {children}
    </div>
  );
};

/** Scrolls `row` sideways, if it has to, until `card` is clear of the row's edge fades. */
const scrollIntoRow = (row: HTMLElement, card: Element): void => {
  const rowBox = row.getBoundingClientRect();
  const cardBox = card.getBoundingClientRect();
  const inset = EDGE_FADE_PX + CARD_GAP_PX;
  const before = cardBox.left - (rowBox.left + inset);
  const past = cardBox.right - (rowBox.right - inset);
  const shift = before < 0 ? before : Math.max(past, 0);
  if (shift !== 0) {
    row.scrollBy({ left: shift, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }
};

interface TicketDockProps {
  /** The card to bring into view: one just opened, reopened from the list, or expanded. */
  reveal: DockReveal | null;
  children: ReactNode;
}

/**
 * The ticket dock: a row of ticket cards and nothing behind them. When the cards
 * outgrow the page, the row scrolls sideways and fades out at whichever edge has
 * more past it, the way the Streams screen does.
 */
export const TicketDock = ({ reveal, children }: TicketDockProps): ReactElement => {
  const fade = useScrollFade<HTMLDivElement>('x', EDGE_FADE_PX);
  const row = fade.node;

  useEffect(() => {
    const scroller = row.current;
    if (!scroller || !reveal) {
      return undefined;
    }
    // On the next frame, once the card that was just added has been laid out, so
    // measuring it does not force a layout in the middle of the commit.
    const frame = requestAnimationFrame(() => {
      const card = scroller.querySelector(`[data-dock-ticket="${CSS.escape(reveal.id)}"]`);
      if (card) {
        scrollIntoRow(scroller, card);
      }
    });
    return (): void => cancelAnimationFrame(frame);
  }, [reveal, row]);

  // The row has no scrollbar to drag, so a click into a card that is partly out of
  // view brings the rest of it in. Not from the header: its buttons close and
  // minimize, and expanding a minimized card brings it in on its own.
  useEffect(() => {
    const scroller = row.current;
    if (!scroller) {
      return undefined;
    }
    const onClick = (event: MouseEvent): void => {
      const target = event.target instanceof Element ? event.target : null;
      const card = target?.closest('[data-dock-ticket]');
      if (card && !target?.closest('[data-dock-card-header]')) {
        scrollIntoRow(scroller, card);
      }
    };
    scroller.addEventListener('click', onClick);
    return (): void => scroller.removeEventListener('click', onClick);
  }, [row]);

  return (
    <div
      ref={fade.ref}
      onScroll={fade.onScroll}
      style={fade.style}
      role='region'
      aria-label='Docked tickets'
      // Clicks pass through the row's own area above the cards to the page behind;
      // the cards, and the gap fill between them, take their own. A sideways swipe
      // or shift-scroll over a card still scrolls the row. `-mr-2` against `px-2`
      // leaves 8px clear at the row's left end, which `cardWidthFor` counts, and
      // none at its right.
      //
      // With no compose window to its right (`first:`, as the strip runs
      // right-to-left), the row reaches the page's edge, and its own padding keeps
      // the cards the strip's 24px in. A card cut off on the right then fades out
      // over the page's margin, where there is nothing to show through it. Ending
      // 16px short, as it did, faded the card over the list's last column, and
      // that column's text showed through.
      className='pointer-events-none -mr-2 flex min-w-0 items-end gap-2 overflow-x-auto overflow-y-hidden px-2 pt-4 no-scrollbar first:-mr-6 first:pr-6'
      data-testid='ticket-dock-row'
    >
      {children}
    </div>
  );
};
