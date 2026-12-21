// Cmd+K <-> /search-results: the grow morph, the collapse stand-in, and the Back hold.
import { NavigationType } from 'react-router-dom';
import { searchMetricsService } from '../../../services/searchMetricsService';
import { announceFullPageOpened, PAGE_COVERING_EVENT } from '../../../hooks/usePageCoverage';
import { OVERLAY_STATE_KEY } from '../../../hooks/useHistoryBackedOverlay';
import {
  DEFAULT_SEARCH_FILTERS,
  type SearchResultsFilters,
} from '../../../hooks/useSearchResultsScreen';
import {
  filtersFromChips,
  writeFiltersToParams,
  type ResultsMention,
} from '../../../search/filterRegistry';
import { TAB_TO_DOC_TYPE, type TabType } from './ChannelCommandMenu.types';
import {
  loadCmdkPolicy,
  onBannerShown,
  onCollapseToModal,
  onExpandToFull,
  onResultOpened,
  onSessionEnd,
  saveCmdkPolicy,
  type CmdkOpenOrigin,
  type CmdkPolicyOptions,
  type CmdkReturnQuery,
  type CmdkSize,
} from '../../../search/cmdkPolicy';
import type {
  SearchFullPageOpenEvent,
  SearchFullPageSnackbarEvent,
  SearchReturnBannerEvent,
} from '../../../types/searchEvents';

// ─── Motion ─────────────────────────────────────────────────────────────────

const EXPAND_MS = 240;
const COLLAPSE_MS = 180;
// The card a Cmd+K that opens full page grows, with no palette to open out of.
const CARD_GROW_MS = 380;
const MORPH_EASE = 'cubic-bezier(.16,1,.3,1)';
const CONTENT_FADE_MS = 160;
// The palette's md:rounded-2xl.
const MODAL_RADIUS = '16px';
// The palette's shadow (its class in ChannelCommandMenu), for the cards that stand in for it.
const MODAL_SHADOW =
  '0px 7px 15px 0px #0000000D, 0px 28px 28px 0px #00000017, 0px 62px 37px 0px #0000000D, 0px 111px 44px 0px #00000003';

/** Results-page param carrying the result that was highlighted when the palette expanded. */
export const SELECTED_RESULT_PARAM = 'sel';

/** Whether `pathname` is full-page search (the results page). */
export const isFullPageSearchPath = (pathname: string): boolean =>
  pathname.endsWith('/search-results');

/** Marks the element full page fills — the `<main>` the workspace routes render into. */
export const FULL_PAGE_TARGET_ATTR = 'data-cmdk-full-page';

/** Inside the full-page target: the page full page opened over, kept mounted and hidden. */
export const KEPT_PAGE_ATTR = 'data-cmdk-kept-page';

/** On the page under full page: its path, for a collapse to tell whether it lands there. */
export const KEPT_PATH_ATTR = 'data-cmdk-kept-path';

/**
 * On the page under full page once it is drawn again: lifts the render-skipping full page puts on
 * it while it opens (global.css).
 */
export const KEPT_DRAWN_ATTR = 'data-cmdk-drawn';

/**
 * On the full-page target while the palette waits for the results page to be ready behind it: keeps
 * that page unseen (global.css).
 */
const OPENING_ATTR = 'data-cmdk-opening';

/** Inside the full-page target: the results page itself. */
export const RESULTS_PAGE_ATTR = 'data-cmdk-results-page';

/** The results page's query box. */
export const FULL_PAGE_QUERY_INPUT_ID = 'search-query-input';

/**
 * Navigation state of a results page opened on what was typed as Cmd+K grew into it: the user is
 * still typing, so its first search waits out the typing like any other.
 */
export const TYPED_QUERY_STATE_KEY = 'cmdkTypedQuery';

/**
 * A dialog is open over the page — not one the page itself renders in place (a Desk compose
 * window), which stays mounted under full page, inert, and must not hold up full page's keys or
 * focus.
 */
export function isDialogOpenOverPage(): boolean {
  return Array.from(document.querySelectorAll('[role="dialog"]')).some(
    dialog => !dialog.closest(`[${KEPT_PAGE_ATTR}]`),
  );
}

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

/** Where full page sits on screen: the route area, or the whole viewport when it can't be found. */
export function fullPageBox(): Box {
  const target = Array.from(document.querySelectorAll<HTMLElement>(`[${FULL_PAGE_TARGET_ATTR}]`))
    .map(el => el.getBoundingClientRect())
    .find(rect => rect.width > 0 && rect.height > 0);
  if (target) {
    return { top: target.top, left: target.left, width: target.width, height: target.height };
  }
  return { top: 0, left: 0, width: window.innerWidth, height: window.innerHeight };
}

export const prefersReducedMotion = (): boolean =>
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Explicit geometry for one end of a growing card or a shrinking palette. `translate: none`
// (Tailwind v4 centres with it, not with `transform`) and `max-width: none` lift the palette's
// centring and max-w cap for the length of the animation.
const frame = (box: Box, borderRadius: string, boxShadow: string): Keyframe => ({
  top: `${box.top}px`,
  left: `${box.left}px`,
  width: `${box.width}px`,
  height: `${box.height}px`,
  borderRadius,
  boxShadow,
  translate: 'none',
  maxWidth: 'none',
});

// A flag code can wait on: `wait` resolves once it is open, or after `timeoutMs` at the latest so
// nothing waits on it for ever (`onTimeout` runs then).
function createLatch(initiallyOpen: boolean): {
  close: () => void;
  open: () => void;
  wait: (timeoutMs: number, onTimeout?: () => void) => Promise<void>;
} {
  let isOpen = initiallyOpen;
  let waiters: Array<() => void> = [];
  return {
    close: (): void => {
      isOpen = false;
    },
    open: (): void => {
      isOpen = true;
      waiters.splice(0).forEach(resolve => resolve());
    },
    wait: (timeoutMs, onTimeout): Promise<void> => {
      if (isOpen) return Promise.resolve();
      return new Promise(resolve => {
        const done = (): void => {
          clearTimeout(timer);
          waiters = waiters.filter(waiter => waiter !== done);
          resolve();
        };
        const timer = setTimeout(() => {
          onTimeout?.();
          done();
        }, timeoutMs);
        waiters.push(done);
      });
    },
  };
}

/**
 * Expand, first half: the palette stays as it is while the route goes to full page unseen behind
 * it, over the page it was opened on, which stays drawn. `openFullPage` is the second half.
 */
export function holdForFullPage(el: HTMLElement): void {
  window.dispatchEvent(new Event(PAGE_COVERING_EVENT));
  if (prefersReducedMotion()) return;
  openingFullPage = true;
  const { top, left, width, height } = el.getBoundingClientRect();
  lastModalBox = { top, left, width, height };
  const target = fullPageTarget();
  target?.setAttribute(OPENING_ATTR, '');
  pageUnderFullPage(target)?.setAttribute(KEPT_DRAWN_ATTR, '');
}

/**
 * Expand, second half, once the results page is ready: it takes the palette's place in one frame, at
 * the palette's size, and grows to full page from there. The two are never on screen together —
 * their rows sit in different places, so any overlap reads as doubled text.
 */
export function openFullPage(el: HTMLElement): Promise<void> {
  const target = fullPageTarget();
  const layer = fullPageLayer();
  // No longer held: the palette closed while it waited, and the page is already on screen.
  if (!target?.hasAttribute(OPENING_ATTR) || !layer) return Promise.resolve();
  target.removeAttribute(OPENING_ATTR);
  const card = surfaceCard(fullPageBox(), modalBox());
  target.append(card);
  growLayer(layer, fullPageBox(), modalBox());
  el.style.opacity = '0';
  // A cancelled animation (the palette closed mid-way) still hands off.
  return Promise.allSettled(morphAnimations.map(animation => animation.finished)).then(() => {
    card.remove();
    showLayer();
  });
}

// The results page in outline — its header, the filter row, a column of result rows, all plain
// blocks, with no stand-in search box — for a Cmd+K that opens full page with no palette to grow,
// drawn outside React so it is up even while the page itself is still rendering. Only opacity
// animates (on the compositor), so it keeps moving through that work too.
function resultsSkeleton(): HTMLElement {
  const block = (style: Partial<CSSStyleDeclaration>): HTMLElement => {
    const div = document.createElement('div');
    Object.assign(div.style, { background: 'hsl(var(--muted))', borderRadius: '6px' }, style);
    return div;
  };
  const row = (...children: HTMLElement[]): HTMLElement => {
    const div = document.createElement('div');
    Object.assign(div.style, { display: 'flex', alignItems: 'center', gap: '12px' });
    div.append(...children);
    return div;
  };

  const root = document.createElement('div');
  root.setAttribute('aria-hidden', 'true');
  Object.assign(root.style, {
    position: 'absolute',
    inset: '0',
    padding: '20px 24px',
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
    overflow: 'hidden',
    pointerEvents: 'none',
    opacity: '0',
  });

  root.append(
    row(
      block({ width: '20px', height: '20px' }),
      block({ width: '20px', height: '20px' }),
      block({ flex: '1', height: '46px', borderRadius: '10px' }),
    ),
    row(
      ...[86, 72, 60, 48, 48, 44, 74].map(width => block({ width: `${width}px`, height: '28px' })),
    ),
  );

  const list = document.createElement('div');
  Object.assign(list.style, { display: 'flex', flexDirection: 'column', gap: '10px' });
  list.append(block({ width: '90px', height: '12px', marginTop: '4px' }));
  for (let i = 0; i < 9; i++) {
    const card = document.createElement('div');
    Object.assign(card.style, {
      display: 'flex',
      gap: '12px',
      padding: '14px 16px',
      border: '1px solid hsl(var(--border))',
      borderRadius: '12px',
    });
    const lines = document.createElement('div');
    Object.assign(lines.style, { flex: '1', display: 'flex', flexDirection: 'column', gap: '8px' });
    lines.append(
      block({ width: `${120 + ((i * 37) % 80)}px`, height: '12px' }),
      block({ width: `${55 + ((i * 23) % 35)}%`, height: '12px' }),
    );
    card.append(
      block({ width: '32px', height: '32px', borderRadius: '8px', flexShrink: '0' }),
      lines,
    );
    list.append(card);
  }
  root.append(list);

  root.animate([{ opacity: 0 }, { opacity: 1 }], {
    duration: CONTENT_FADE_MS,
    delay: CARD_GROW_MS - CONTENT_FADE_MS,
    easing: 'ease',
    fill: 'forwards',
  });
  // Finite, so it ends on its own once the palette has closed: it covers the longest hand-off (the
  // route and the page's search, each given up on after 3s).
  list.animate([{ opacity: 1 }, { opacity: 0.55 }, { opacity: 1 }], {
    duration: 1400,
    delay: CARD_GROW_MS,
    iterations: 5,
    easing: 'ease-in-out',
  });
  return root;
}

// ─── Resuming a search ─────────────────────────────────────────────────────

// Set when Cmd+K reopens on the search the user just left (the quick return), read once by the
// palette as it starts the session: it keeps the cached response and searches without the typing
// debounce, so the results it had are back at once rather than re-fetched behind an empty list.
let resumingSearch = false;

export function resumeSearchOnOpen(): void {
  resumingSearch = true;
}

export function takeResumingSearch(): boolean {
  const resuming = resumingSearch;
  resumingSearch = false;
  return resuming;
}

// ─── Results page readiness ────────────────────────────────────────────────

// The results page renders a placeholder list before its search for the URL query settles; the
// grown palette waits for that search so it lifts onto the real results, not the placeholder.
const fullPageReady = createLatch(false);

/** An expand is about to hand off: readiness now refers to the page it is navigating to. */
export function expectFullPageReady(): void {
  fullPageReady.close();
}

/** The results page's search for its URL query has settled. */
export function markFullPageReady(): void {
  scheduleDrawPageUnderFullPage();
  fullPageReady.open();
}

/** Resolves once the results page is ready, or after `timeoutMs` so the palette never hangs. */
export function whenFullPageReady(timeoutMs: number): Promise<void> {
  // Handed off without the page's word that it is ready: the page underneath still has to be drawn
  // for a collapse.
  return fullPageReady.wait(timeoutMs, scheduleDrawPageUnderFullPage);
}

/**
 * Lift the grown card off the results page once the route has rendered underneath it, so the
 * page it grew from never shows through between the two.
 */
export function fadeOutFullPage(el: HTMLElement): Promise<void> {
  if (prefersReducedMotion()) return Promise.resolve();
  return el
    .animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: CONTENT_FADE_MS,
      easing: 'ease',
      fill: 'forwards',
    })
    .finished.then(
      () => undefined,
      () => undefined,
    );
}

// How long a grown card waits for the results page's search before lifting anyway.
const GROWN_CARD_READY_TIMEOUT_MS = 3000;
// The card growing into full page for a Cmd+K that opens there, until it lifts.
let growingCard: HTMLElement | null = null;

/** A Cmd+K is already growing into full page. */
export const isGrowingToFullPage = (): boolean => growingCard !== null;

/**
 * Cmd+K with full page as the default: grows into it as the palette does when it expands — a
 * palette-sized card from where the palette opens out to full page, the results page's outline
 * coming in — then runs `navigate` under it, with what was typed while it grew, and lifts once the
 * page's search has settled.
 */
export function growCardToFullPage(navigate: (typed: string) => void): void {
  if (growingCard) return;
  window.dispatchEvent(new Event(PAGE_COVERING_EVENT));
  // Focus leaves the page being covered (often its composer), so full page's search box takes it.
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  const typing = holdTypingForFullPage();
  if (prefersReducedMotion()) {
    navigate(typing.take());
    announceFullPageOpened();
    return;
  }
  const from = modalBox();
  const card = document.createElement('div');
  Object.assign(card.style, {
    position: 'fixed',
    top: `${from.top}px`,
    left: `${from.left}px`,
    width: `${from.width}px`,
    height: `${from.height}px`,
    overflow: 'hidden',
    background: 'hsl(var(--card))',
    border: '1px solid hsl(var(--border))',
    borderRadius: MODAL_RADIUS,
    boxShadow: MODAL_SHADOW,
    // Where the palette sits; over the page until the results page is under it.
    zIndex: '9999',
  });
  card.append(resultsSkeleton());
  document.body.append(card);
  growingCard = card;
  card.animate([{ opacity: 0 }, { opacity: 1 }], { duration: CONTENT_FADE_MS, easing: 'ease' });
  const lift = (): void => {
    if (growingCard !== card) return;
    growingCard = null;
    void fadeOutFullPage(card).then(() => {
      card.remove();
      announceFullPageOpened();
    });
  };
  void card
    .animate([frame(from, MODAL_RADIUS, MODAL_SHADOW), frame(fullPageBox(), '0px', 'none')], {
      duration: CARD_GROW_MS,
      easing: MORPH_EASE,
      fill: 'forwards',
    })
    .finished.then(
      () => undefined,
      () => undefined,
    )
    .then(() => {
      expectFullPageReady();
      navigate(typing.take());
      void whenFullPageReady(GROWN_CARD_READY_TIMEOUT_MS).then(() => requestAnimationFrame(lift));
    });
}

// How long after the route change typing is held for a query box that never takes focus.
const HOLD_TYPING_AFTER_ROUTE_MS = 2000;

/**
 * Typing after a Cmd+K that opens full page is meant for its query box, not whatever had focus
 * underneath (usually a composer), so it is held until that box has focus. `take` hands over what
 * was typed so far, for the query full page opens on; the rest goes into the box once it has focus.
 * Focus landing anywhere else stops the hold: keys go where they normally would. So does the box
 * not having focus HOLD_TYPING_AFTER_ROUTE_MS after the route change — what was held then goes
 * into the box, focused, if it is there (a slow hand-off), and is dropped only with no box at all.
 */
function holdTypingForFullPage(): { take: () => string } {
  let typed = '';
  // Backspaces past what was typed since the last take: they erase from the box.
  let erased = 0;
  let taken = false;
  let written = false;
  let giveUp = 0;
  const hold = (event: KeyboardEvent): void => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
    if (event.key.length === 1) typed += event.key;
    else if (event.key !== 'Backspace') return;
    else if (typed) typed = typed.slice(0, -1);
    else if (taken) erased += 1;
    event.preventDefault();
    event.stopPropagation();
  };
  const release = (): void => {
    window.removeEventListener('keydown', hold, true);
    document.removeEventListener('focusin', onFocus, true);
    clearTimeout(giveUp);
  };
  // Once: the box taking focus and the give-up can both reach here (focus landing late, past the
  // give-up, in a long render), and what was held goes in only once.
  const writeInto = (box: HTMLInputElement): void => {
    release();
    if (written) return;
    written = true;
    if (!typed && !erased) return;
    const next = box.value.slice(0, Math.max(0, box.value.length - erased)) + typed;
    // Through the native setter and an input event, so the page's own change handling runs.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(box, next);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.setSelectionRange(next.length, next.length);
  };
  const onFocus = (event: FocusEvent): void => {
    const box = event.target;
    if (!(box instanceof HTMLInputElement) || box.id !== FULL_PAGE_QUERY_INPUT_ID) {
      release();
      return;
    }
    document.removeEventListener('focusin', onFocus, true);
    // The box takes focus as the page mounts, before the page has synced its search to the URL
    // query: written once that render is over, so the search follows the box. Keys stay held until
    // then, so they land in order.
    setTimeout(() => writeInto(box));
  };
  const giveUpHold = (): void => {
    const box = document.getElementById(FULL_PAGE_QUERY_INPUT_ID);
    if (!(box instanceof HTMLInputElement)) {
      release();
      return;
    }
    writeInto(box);
    const active = document.activeElement;
    if (!active || active === document.body) box.focus({ preventScroll: true });
  };
  window.addEventListener('keydown', hold, true);
  document.addEventListener('focusin', onFocus, true);
  return {
    // Trailing spaces stay held for the box: the query full page opens on is trimmed.
    take: (): string => {
      const text = typed.trimEnd();
      typed = typed.slice(text.length);
      taken = true;
      giveUp = window.setTimeout(giveUpHold, HOLD_TYPING_AFTER_ROUTE_MS);
      return text;
    },
  };
}

// ─── Hand-off from full page back to the palette ────────────────────────────

/**
 * Fired by the results page's collapse button with the page's current search. The app-level
 * palette listens, reopens seeded with that search, and shrinks from full page.
 */
export const COLLAPSE_TO_CMDK_EVENT = 'xyne:collapse-to-cmdk';

/**
 * A collapse has begun, in the frame full page's layer comes off the page underneath. Its detail is
 * the collapse's origin (`FullPageOrigin | null`, null where it stays on full page): the page it
 * lands on is on screen from here.
 */
export const COLLAPSE_STARTED_EVENT = 'xyne:collapse-started';

/** The palette closed mid-collapse while still on full page: full page is back over the page. */
export const COLLAPSE_ABANDONED_EVENT = 'xyne:collapse-abandoned';

/** Dispatched on window as the palette closes, however it closed. */
export const CMDK_CLOSED_EVENT = 'xyne:cmdk-closed';

/** Where the palette expanded from: its URL and its place in the history stack. */
export interface FullPageOrigin {
  href: string;
  /** React Router's `history.state.idx` of that entry, so collapsing can step back to it. */
  historyIndex: number | null;
}

export interface CollapseToCmdkDetail {
  /** The results page's `location.search`, i.e. the search as it stands, not as it launched. */
  search: string;
  /** How the session of the full page collapsing started: a Cmd+F one reopens as one. */
  openedFrom: CmdkOpenOrigin;
  /** Where to put the user back before the palette shrinks, or null to stay on the results page. */
  origin: FullPageOrigin | null;
  /**
   * How to get there, when it is not a plain navigation: a Back from the results page has already
   * moved the URL, and only needs its held popstate let through.
   */
  returnVia?: (() => void) | undefined;
}

// A collapse the palette's next open owes. Module state, not React state: it only has to cross one
// hand-off.
let pendingCollapse = false;

// Resolves once the collapsing palette has landed — the moment the collapse lets the page it returns
// to render underneath.
let collapseSettled: Promise<void> | null = null;
let settleCollapse: (() => void) | null = null;
function owedSettle(): void {
  collapseSettled = new Promise(resolve => {
    settleCollapse = resolve;
  });
}
// Two frames later, so the palette's last frame is painted before the page underneath renders.
function settleCollapseSoon(): void {
  const settle = settleCollapse;
  settleCollapse = null;
  if (settle) requestAnimationFrame(() => requestAnimationFrame(() => settle()));
}

/** Resolves when the collapse in progress has settled, or after `timeoutMs` at the latest. */
export function whenCollapseSettled(timeoutMs: number): Promise<void> {
  const settled = collapseSettled;
  if (!settled) return Promise.resolve();
  return Promise.race([settled, new Promise<void>(resolve => setTimeout(resolve, timeoutMs))]).then(
    () => {
      if (collapseSettled === settled) collapseSettled = null;
    },
  );
}

// ─── Collapse stand-in ──────────────────────────────────────────────────────
// The mirror of the expand: full page stays as it is while the palette gets ready over it unseen,
// then the palette takes its place in one frame, at full-page size, and shrinks to where it sits.
// With no page kept under full page, a cover goes behind the two.

interface CollapseStandIn {
  origin: FullPageOrigin | null;
  cover: HTMLElement | null;
  timer: ReturnType<typeof setTimeout>;
}
let standIn: CollapseStandIn | null = null;

// Never leave a stand-in up longer than this, whatever happens to the palette.
const STAND_IN_MAX_MS = 6000;

// Where the modal palette sits: measured as it expands, or worked out
// from its classes — centred, md:max-w-3xl wide, md:h-[549px] tall, md:top-[14vh].
let lastModalBox: Box | null = null;
function modalBox(): Box {
  if (lastModalBox) return lastModalBox;
  const width = Math.min(768, window.innerWidth);
  return {
    top: window.innerHeight * 0.14,
    left: (window.innerWidth - width) / 2,
    width,
    height: Math.min(549, window.innerHeight),
  };
}

// The color the route area paints, for the cover: the first opaque background from the full-page
// target up.
function pageBackground(target: Element | null): string {
  for (let el = target; el; el = el.parentElement) {
    const color = getComputedStyle(el).backgroundColor;
    if (color && color !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(color)) return color;
  }
  return 'hsl(var(--background))';
}

// The page under full page, when there is a page to show.
function pageUnderFullPage(target: Element | undefined): HTMLElement | null {
  const kept = target?.querySelector<HTMLElement>(`:scope > [${KEPT_PAGE_ATTR}]`);
  if (!kept || kept.childElementCount === 0) return null;
  return kept;
}

// The page under full page skips rendering while full page opens, which keeps the expand light.
// Once full page has settled it is drawn again, under the layer, so a collapse only has to lift
// the layer off it — in the very frame it starts. Drawn after the expand's hand-off (full
// page opens over 240ms once it is ready), and as the pointer reaches the collapse button, so even a
// collapse right after landing finds it drawn.
const DRAW_UNDER_DELAY_MS = 400;

// The full-page target on screen (the route area full page fills).
const fullPageTarget = (): Element | undefined =>
  Array.from(document.querySelectorAll(`[${FULL_PAGE_TARGET_ATTR}]`)).find(
    el => el.getBoundingClientRect().width > 0,
  );

/** Draw the page under full page now, for a collapse. */
export function drawPageUnderFullPage(): void {
  if (!isFullPageSearchPath(window.location.pathname)) return;
  pageUnderFullPage(fullPageTarget())?.setAttribute(KEPT_DRAWN_ATTR, '');
}

function scheduleDrawPageUnderFullPage(): void {
  setTimeout(() => {
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(drawPageUnderFullPage, { timeout: 1000 });
    } else {
      drawPageUnderFullPage();
    }
  }, DRAW_UNDER_DELAY_MS);
}

const fullPageLayer = (): HTMLElement | null =>
  fullPageTarget()?.querySelector<HTMLElement>(`:scope > [${RESULTS_PAGE_ATTR}]`) ?? null;

// The results page's move, held at its last frame until what comes next has taken over.
const morphAnimations: Animation[] = [];

function endMorph(): void {
  morphAnimations.splice(0).forEach(animation => animation.cancel());
}

// Steps for the content's counter-scale: enough that it strays from the layer's by under a pixel.
const COUNTER_SCALE_STEPS = 40;

const OPEN_TIMING: KeyframeAnimationOptions = {
  duration: EXPAND_MS,
  easing: MORPH_EASE,
  fill: 'forwards',
};

/**
 * Grow the results page from the palette's box to full page. The layer scales and its content scales
 * back by as much, so the box opens over text that keeps its size. Transforms only, so it runs on
 * the compositor while React renders; the corners follow on the main thread.
 */
function growLayer(layer: HTMLElement, full: Box, modal: Box): void {
  endMorph();
  const scaleX = modal.width / full.width;
  const scaleY = modal.height / full.height;
  layer.style.pointerEvents = 'none';
  layer.style.transformOrigin = '0 0';
  morphAnimations.push(
    layer.animate(
      [
        {
          transform: `translate(${modal.left - full.left}px, ${modal.top - full.top}px) scale(${scaleX}, ${scaleY})`,
        },
        { transform: 'translate(0px, 0px) scale(1, 1)' },
      ],
      OPEN_TIMING,
    ),
    layer.animate(
      [
        { borderRadius: `calc(${MODAL_RADIUS} / ${scaleX}) / calc(${MODAL_RADIUS} / ${scaleY})` },
        { borderRadius: layer.style.borderRadius || '0px' },
      ],
      OPEN_TIMING,
    ),
  );
  const content = layer.firstElementChild;
  if (!(content instanceof HTMLElement)) return;
  content.style.transformOrigin = '0 0';
  morphAnimations.push(
    content.animate(
      Array.from({ length: COUNTER_SCALE_STEPS + 1 }, (_, step) => {
        const progress = step / COUNTER_SCALE_STEPS;
        return {
          transform: `scale(${1 / (scaleX + (1 - scaleX) * progress)}, ${1 / (scaleY + (1 - scaleY) * progress)})`,
        };
      }),
      OPEN_TIMING,
    ),
  );
}

const placeUnderLayer = (el: HTMLElement, box: Box): void => {
  Object.assign(el.style, {
    position: 'fixed',
    top: `${box.top}px`,
    left: `${box.left}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
    // Over the page underneath, under full page's layer (z-40).
    zIndex: '39',
    pointerEvents: 'none',
  });
};

// The palette's surface and shadow, growing under the results page as it grows.
function surfaceCard(full: Box, modal: Box): HTMLElement {
  const card = document.createElement('div');
  placeUnderLayer(card, modal);
  Object.assign(card.style, {
    background: 'hsl(var(--card))',
    border: '1px solid hsl(var(--border))',
    transformOrigin: '0 0',
  });
  // Transform-only so it runs on the compositor; corners and shadow follow on the main thread.
  card.animate(
    [
      { transform: 'translate(0px, 0px) scale(1, 1)' },
      {
        transform: `translate(${full.left - modal.left}px, ${full.top - modal.top}px) scale(${
          full.width / modal.width
        }, ${full.height / modal.height})`,
      },
    ],
    OPEN_TIMING,
  );
  card.animate(
    [
      { borderRadius: MODAL_RADIUS, boxShadow: MODAL_SHADOW },
      { borderRadius: '0px', boxShadow: 'none' },
    ],
    OPEN_TIMING,
  );
  return card;
}

// Opacity, not display, so nothing re-lays out — and not visibility, which rows that set their
// own `visibility: visible` would show through.
function hideLayer(): void {
  const layer = fullPageLayer();
  if (layer) layer.style.opacity = '0';
  endMorph();
}

function showLayer(): void {
  endMorph();
  const layer = fullPageLayer();
  layer?.style.removeProperty('opacity');
  layer?.style.removeProperty('pointer-events');
}

function removeStandIn(): void {
  if (!standIn) return;
  clearTimeout(standIn.timer);
  standIn.cover?.remove();
  // The route change takes the layer away for good; a stand-in given up on before it puts it back.
  showLayer();
  standIn = null;
}

// A stand-in still up long past any collapse: gone, and with the route still on full page, full
// page is back over the page — covered again, as when a collapse is abandoned. A Back held for it
// has moved only the URL: it steps forward again, so the URL is full page's, as the screen is.
function standInTimedOut(): void {
  const onFullPage = heldBack || isFullPageSearchPath(window.location.pathname);
  if (heldBack) {
    heldBack = false;
    window.history.forward();
  }
  removeStandIn();
  if (onFullPage) window.dispatchEvent(new Event(COLLAPSE_ABANDONED_EVENT));
}

/**
 * Whether a collapse to `origin` lands on the page kept under full page (`kept`, its wrapper). Not
 * always: a result opened from full page becomes that page, and a Back from it and then from full
 * page goes on to the palette's entry, where it expanded from.
 */
export function collapseLandsOnKeptPage(
  kept: Element | null | undefined,
  origin: FullPageOrigin | null,
): boolean {
  const keptPath = kept?.getAttribute(KEPT_PATH_ATTR);
  if (!origin || !keptPath) return false;
  return new URL(origin.href, window.location.origin).pathname === keptPath;
}

const collapseStarted = (origin: FullPageOrigin | null): void => {
  window.dispatchEvent(
    new CustomEvent<FullPageOrigin | null>(COLLAPSE_STARTED_EVENT, { detail: origin }),
  );
};

/** Get what the palette will shrink over ready behind full page, which stays as it is for now. */
function startCollapseStandIn(origin: FullPageOrigin | null): void {
  removeStandIn();
  if (prefersReducedMotion()) {
    collapseStarted(origin);
    return;
  }
  const target = fullPageTarget();
  // The palette shrinks straight over the page the collapse returns to; another page stays hidden
  // under a cover, as with no page kept.
  const kept = pageUnderFullPage(target);
  const under = kept && collapseLandsOnKeptPage(kept, origin) ? kept : null;
  under?.setAttribute(KEPT_DRAWN_ATTR, '');
  let cover: HTMLElement | null = null;
  if (!under) {
    cover = document.createElement('div');
    placeUnderLayer(cover, fullPageBox());
    cover.style.background = pageBackground(target ?? null);
    cover.style.borderRadius = target ? getComputedStyle(target).borderRadius : '0px';
    (target ?? document.body).append(cover);
  }
  standIn = { origin, cover, timer: setTimeout(standInTimedOut, STAND_IN_MAX_MS) };
}

/**
 * The page the palette collapsed back to is on screen: lift the cover off it. Not while the
 * palette has yet to mount and take the stand-in's place — it lifts the cover itself then.
 */
export function revealCollapseOrigin(): void {
  if (pendingCollapse) return;
  liftStandIn();
}

/** The palette closed before a collapse finished: drop whatever of it is left. */
export function abandonCollapse(): void {
  fullPageTarget()?.removeAttribute(OPENING_ATTR);
  openingFullPage = false;
  // Still on full page as the router sees it: a Back held for the collapse has moved only the URL.
  const onFullPage = heldBack || isFullPageSearchPath(window.location.pathname);
  if (heldBack) {
    // The URL is on the palette's entry, which the router never saw: step forward again, so the URL
    // is full page's, as the screen is.
    heldBack = false;
    window.history.forward();
  }
  if (onFullPage) window.dispatchEvent(new Event(COLLAPSE_ABANDONED_EVENT));
  pendingCollapse = false;
  landing = null;
  holdingPalette = false;
  settleCollapseSoon();
  liftStandIn();
  // Full page comes back over the page: whatever is left of the stand-in, and also when there is
  // none left — a return still on its way when the palette took over lifted it and left the layer
  // off for the route change that never came.
  if (onFullPage) showLayer();
  else endMorph();
}

// The layer stays off for the route change to take away; abandonCollapse puts it back.
function liftStandIn(): void {
  const current = standIn;
  if (!current) return;
  standIn = null;
  clearTimeout(current.timer);
  const { cover } = current;
  if (!cover) return;
  void cover
    .animate([{ opacity: 1 }, { opacity: 0 }], { duration: CONTENT_FADE_MS, easing: 'ease' })
    .finished.then(
      () => cover.remove(),
      () => cover.remove(),
    );
}

export function collapseToCmdk(
  search: string,
  origin: FullPageOrigin | null,
  returnVia?: () => void,
): void {
  pendingCollapse = true;
  collapseContentReady.close();
  owedSettle();
  // The session of the full page the router last rendered: a Back has already moved the URL on,
  // but not the router.
  const openedFrom = fullPageEntrySession;
  startCollapseStandIn(origin);
  window.dispatchEvent(
    new CustomEvent<CollapseToCmdkDetail>(COLLAPSE_TO_CMDK_EVENT, {
      detail: { search, openedFrom, origin, returnVia },
    }),
  );
}

// Hold a Back onto the palette's entry until the collapse lands, then replay it to the router.
let replayingPopState = false;
// A Back is held: the URL has moved on, the router has not.
let heldBack = false;
// An expand is on its way, from the click until the palette it opens out of has closed.
let openingFullPage = false;
// A Back came while it was: taken once full page is open, as the collapse it would have been then.
let owedBack = false;
// The results page that is up, if any: hands over its search as it stands, for the palette.
let fullPageWatcher: { currentSearch: () => string } | null = null;

function replayPopState(): void {
  heldBack = false;
  replayingPopState = true;
  try {
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state as unknown }));
  } finally {
    replayingPopState = false;
  }
}

function onPopState(event: PopStateEvent): void {
  if (replayingPopState) return;
  const usr = (event.state as { usr?: Record<string, unknown> } | null)?.usr;
  const onPaletteEntry = usr?.[OVERLAY_STATE_KEY] === 'command-menu';
  if (owedBack) {
    owedBack = false;
    if (isFullPageSearchPath(window.location.pathname)) {
      // abandonCollapse's step forward as the palette closed, or the user's own Forward while full
      // page was still opening. The router never saw the Back, so it is where this lands already.
      event.stopImmediatePropagation();
      if (openingFullPage) heldBack = false;
      else window.history.back();
      return;
    }
    // Further back than the palette's entry: a plain navigation.
    heldBack = false;
  }
  if (openingFullPage && onPaletteEntry) {
    // The palette is still up, so there is none to collapse into yet: held until full page is open.
    event.stopImmediatePropagation();
    heldBack = true;
    owedBack = true;
    return;
  }
  if (!fullPageWatcher || standIn || prefersReducedMotion()) return;
  if (isFullPageSearchPath(window.location.pathname) || !onPaletteEntry) return;
  event.stopImmediatePropagation();
  heldBack = true;
  const { pathname, search, hash } = window.location;
  collapseToCmdk(
    fullPageWatcher.currentSearch(),
    { href: `${pathname}${search}${hash}`, historyIndex: null },
    replayPopState,
  );
}

/**
 * The results page is up: a Back from it onto the palette's entry collapses into the palette.
 * `currentSearch` gives the page's search as it stands. Returns the cleanup.
 */
export function watchBackFromFullPage(currentSearch: () => string): () => void {
  const watcher = { currentSearch };
  fullPageWatcher = watcher;
  return (): void => {
    if (fullPageWatcher === watcher) fullPageWatcher = null;
  };
}

// In the capture phase, so it gets the event before the router's listener (added for the bubble
// phase), which renders the navigation — unmounting the results page — wherever it was added.
window.addEventListener('popstate', onPopState, { capture: true });
// A hot reload evaluates this module again; its old listener must not hold events too.
import.meta.hot?.dispose(() =>
  window.removeEventListener('popstate', onPopState, { capture: true }),
);

// The palette's content is ready to be seen after a collapse: it shows the search it carries over,
// settled. Until then full page stays up, so the palette never shows empty first and fills in after.
const collapseContentReady = createLatch(true);
// How long a collapse waits for the palette's search before starting anyway — the search is served
// from the hand-off cache, so it rarely takes much of it. Past CARRIED_SEARCH_HOLD_MS, which shows
// the palette's list whatever has come.
const CONTENT_READY_TIMEOUT_MS = 450;

/** The collapsing palette shows the search it carries, settled. */
export function markCollapseContentReady(): void {
  collapseContentReady.open();
}

// The collapse a mounted palette is landing, until it has.
let landing: CollapseStandIn | null = null;
let holdingPalette = false;

/** The palette is up over full page for a collapse, unseen until it is ready to take its place. */
export const isPaletteHeldUnseen = (): boolean => holdingPalette;

/**
 * Play the collapse this open is owed, if any. With a stand-in up, the palette has mounted over full
 * page unseen: once its content is ready it takes the place of full page in the frame it starts to
 * shrink, so what moves, and what lands, is already the palette. `stillReturning` says whether the
 * page it returns to is still on its way; if not, the cover lifts now.
 */
export function playPendingCollapse(el: HTMLElement, stillReturning: boolean): void {
  const collapse = pendingCollapse && !prefersReducedMotion() ? standIn : null;
  pendingCollapse = false;
  if (!collapse) {
    settleCollapseSoon();
    if (!stillReturning) liftStandIn();
    return;
  }
  landing = collapse;
  holdingPalette = true;
  el.style.opacity = '0';
  el.style.pointerEvents = 'none';
  void collapseContentReady
    .wait(CONTENT_READY_TIMEOUT_MS)
    .then(() => new Promise(resolve => requestAnimationFrame(resolve)))
    .then(() => {
      // Abandoned (the palette closed), or another collapse has begun.
      if (landing !== collapse) return undefined;
      holdingPalette = false;
      const radius = fullPageLayer()?.style.borderRadius || '0px';
      const rest = el.getBoundingClientRect();
      collapseStarted(collapse.origin);
      // Only a collapse that stays on full page has no route change to take the layer away.
      if (stillReturning) hideLayer();
      el.style.removeProperty('opacity');
      el.style.removeProperty('pointer-events');
      // Its own box, not a scale: its layout stays whole, its footer and dates on the edges.
      return el
        .animate(
          [
            frame(fullPageBox(), radius, 'none'),
            frame(rest, MODAL_RADIUS, getComputedStyle(el).boxShadow),
          ],
          { duration: COLLAPSE_MS, easing: MORPH_EASE },
        )
        .finished.then(
          () => undefined,
          () => undefined,
        );
    })
    .then(() => {
      if (landing !== collapse) return;
      landing = null;
      settleCollapseSoon();
    });
  if (!stillReturning) liftStandIn();
}

// Where the palette was opened before expanding, so collapsing puts the user back there rather
// than leaving the modal over the results page. Session-scoped: it only means anything within
// the tab that expanded.
const ORIGIN_KEY = 'xyne:cmdk-full-page-origin';

const currentHistoryIndex = (): number | null => {
  const index = (window.history.state as { idx?: unknown } | null)?.idx;
  return typeof index === 'number' ? index : null;
};

const isFullPageHref = (href: string): boolean =>
  isFullPageSearchPath(new URL(href, window.location.origin).pathname);

// The last page the user was on outside full page, kept app-wide. A collapse with no recorded
// origin — the results page reached by Forward, a reload, a link — goes back there instead of
// leaving the palette over the results.
let lastPageOutsideFullPage: FullPageOrigin | null = null;

/**
 * Called on every route change: remembers where to collapse back to. A page outside full page
 * after the expand (a result opened from it) is the page full page covers from then on, so the
 * origin saved on expand no longer is: a collapse goes back to that page instead.
 */
export function noteLocation(href: string): void {
  if (isFullPageHref(href)) return;
  lastPageOutsideFullPage = { href, historyIndex: currentHistoryIndex() };
  takeSessionItem(ORIGIN_KEY);
}

// How each full page's session started, so a collapse from it reopens the palette as that: a Cmd+F
// one stays one. A session runs along the full page's history entries (its searches rewrite the URL,
// each a new entry in the same slot), so it is carried in memory from one to the next and written
// down under the entry's key — which Back/Forward and a reload keep, and no other entry has — and
// its slot in this load's history (`idx`, which starts again at 0 with every document load, so only
// one load's slots are compared). Session-scoped, like the entries themselves; the latest are kept.
const FULL_PAGE_SESSIONS_KEY = 'xyne:cmdk-full-page-sessions';
const MAX_FULL_PAGE_SESSIONS = 200;
const DOCUMENT_LOAD = Math.random().toString(36).slice(2);

/** An entry's session: its key, how it started, and the load and slot it was written in. */
type FullPageSession = [key: string, session: unknown, load?: unknown, slot?: unknown];
let openingFullPageFrom: CmdkOpenOrigin | null = null;
// How the session of the full page the router last rendered started: the one a Back leaves.
let fullPageEntrySession: CmdkOpenOrigin = 'search';

// The entries' sessions, oldest first.
function readFullPageSessions(): FullPageSession[] {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(FULL_PAGE_SESSIONS_KEY) ?? '[]') as unknown;
    return Array.isArray(parsed)
      ? parsed.filter(
          (entry): entry is FullPageSession => Array.isArray(entry) && typeof entry[0] === 'string',
        )
      : [];
  } catch {
    return [];
  }
}

/** A history entry the router told of: whether it is full page, and its slot when known. */
interface NotedEntry {
  fullPage: boolean;
  slot: number | null;
}

/**
 * The route is on full page, at the history entry `entryKey` (the router's location key) in slot
 * `entrySlot` — its `idx`; null if history is not on it — after `from`, the entry told of before
 * it. Opened anew from another page, the entry starts a session; one pushed on full page itself (a
 * palette opened over it, a search in it), or replacing the entry it was on (the results page's own
 * URL rewrites), carries on the session of the full page it came from. Back and Forward land on an
 * entry that has its own already.
 *
 * The entry it came from is the one in its own slot (a replace) or the slot before (a push). That
 * is `from`, unless a navigation in between went untold: a page that rewrites its URL as Back or
 * Forward lands on it does so inside the router's telling of that landing, so the rewrite is told
 * of first and the landing never. Then the session is the one written for that slot.
 *
 * Written under its slot only, so every entry written is one that can be dropped: after a push,
 * those from its slot on have left history; after a replace, the one in its slot — those after it
 * are still there for Forward. An entry with no slot is covered by the next one's, or its slot's.
 */
function noteFullPageEntry(
  navigation: NavigationType,
  from: NotedEntry,
  entryKey: string,
  entrySlot: number | null,
): void {
  const openedFrom = openingFullPageFrom ?? 'search';
  openingFullPageFrom = null;
  // A document's first entry has no key of its own: only its slot tells it apart.
  const key = entryKey === 'default' ? null : entryKey;
  let session: CmdkOpenOrigin;
  if (navigation === NavigationType.Pop) {
    session = writtenFullPageSession(key, entrySlot) ?? 'search';
  } else {
    const cameFromSlot =
      entrySlot === null ? null : navigation === NavigationType.Push ? entrySlot - 1 : entrySlot;
    const untold = cameFromSlot !== null && from.slot !== null && from.slot !== cameFromSlot;
    if (untold) session = writtenFullPageSession(null, cameFromSlot) ?? openedFrom;
    else session = from.fullPage ? fullPageEntrySession : openedFrom;
  }
  fullPageEntrySession = session;
  if (navigation === NavigationType.Pop || key === null || entrySlot === null) return;
  const left = (slot: unknown): boolean =>
    typeof slot === 'number' &&
    (navigation === NavigationType.Push ? slot >= entrySlot : slot === entrySlot);
  const sessions = readFullPageSessions().filter(
    ([at, , load, slot]) => at !== key && !(load === DOCUMENT_LOAD && left(slot)),
  );
  sessions.push([key, session, DOCUMENT_LOAD, entrySlot]);
  try {
    sessionStorage.setItem(
      FULL_PAGE_SESSIONS_KEY,
      JSON.stringify(sessions.slice(-MAX_FULL_PAGE_SESSIONS)),
    );
  } catch {
    // Storage blocked: collapses reopen the palette as Cmd+K.
  }
}

/** What is read of the data router to follow its history entries. */
interface EntryRouter {
  state: { location: { key: string; pathname: string }; historyAction: NavigationType };
  subscribe: (listener: () => void) => () => void;
}

/**
 * Notes every history entry on full page as its navigation lands (see noteFullPageEntry), from the
 * router itself — it tells its subscribers with history already on the entry — not from a render:
 * an entry the user has left before React rendered it (a Back, a result, a rewrite of the URL
 * straight after) is in history all the same. The entry it starts on did not just land (the
 * palette's host mounting again finds the route where it was): its session is only read, as for an
 * entry Back or Forward lands on. Returns the cleanup.
 */
export function watchFullPageEntries(router: EntryRouter): () => void {
  let notedKey: string | null = null;
  let noted: NotedEntry = { fullPage: false, slot: null };
  const note = (landedBy?: NavigationType): void => {
    const { location, historyAction } = router.state;
    // The router also tells of a navigation starting: the entry is the one already noted.
    if (location.key === notedKey) return;
    notedKey = location.key;
    // Its slot in history. A document's first entry has no key in its state.
    const state = window.history.state as { key?: unknown; idx?: unknown } | null;
    const onEntry = (state?.key ?? 'default') === location.key;
    const entry: NotedEntry = {
      fullPage: isFullPageSearchPath(location.pathname),
      slot: onEntry && typeof state?.idx === 'number' ? state.idx : null,
    };
    if (entry.fullPage) {
      noteFullPageEntry(landedBy ?? historyAction, noted, location.key, entry.slot);
    }
    noted = entry;
  };
  note(NavigationType.Pop);
  return router.subscribe(() => note());
}

/**
 * How the session of the full page at the history entry `key` started, if written: for that entry,
 * else for its slot in this load's history — an entry the router never told of (a landing its own
 * URL rewrite overtook) is in the slot of the one written there, and carries on its session.
 */
function writtenFullPageSession(
  key: string | null,
  slot: number | null,
): CmdkOpenOrigin | undefined {
  const sessions = readFullPageSessions();
  const written =
    (key !== null ? sessions.find(([at]) => at === key) : undefined) ??
    (slot !== null
      ? sessions.reverse().find(([, , load, at]) => load === DOCUMENT_LOAD && at === slot)
      : undefined);
  if (!written) return undefined;
  return written[1] === 'findInChannel' ? 'findInChannel' : 'search';
}

// Read a session-storage item once: it is removed as it is read. Null when absent or unreadable.
function takeSessionItem(key: string): string | null {
  try {
    const value = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    return value;
  } catch {
    return null;
  }
}

// A saved origin, read back; null when absent or unreadable.
function readOrigin(raw: string | null): FullPageOrigin | null {
  try {
    const parsed = raw ? (JSON.parse(raw) as Partial<FullPageOrigin>) : null;
    if (!parsed || typeof parsed.href !== 'string') return null;
    return {
      href: parsed.href,
      historyIndex: typeof parsed.historyIndex === 'number' ? parsed.historyIndex : null,
    };
  } catch {
    return null;
  }
}

/** Full page is opening from a palette session that started as `openedFrom`, at `href`. */
export function saveFullPageOrigin(href: string, openedFrom: CmdkOpenOrigin = 'search'): void {
  openingFullPageFrom = openedFrom;
  const origin: FullPageOrigin = { href, historyIndex: currentHistoryIndex() };
  try {
    sessionStorage.setItem(ORIGIN_KEY, JSON.stringify(origin));
  } catch {
    // Storage blocked: collapsing just stays on the results page.
  }
}

/**
 * Where to collapse back to: the origin saved on expand (read and forgotten — it is good for one
 * collapse), else the last page outside full page, else null.
 */
export function takeFullPageOrigin(): FullPageOrigin | null {
  const saved = readOrigin(takeSessionItem(ORIGIN_KEY));
  // An origin that is itself a results page would only swap stale results in underneath.
  if (saved && !isFullPageHref(saved.href)) return saved;
  return lastPageOutsideFullPage;
}

/**
 * Cmd+K or Cmd+F on the results page: the page has its own search box, so rather than open the
 * palette over it, they send the caret there, after the query.
 */
export const FOCUS_FULL_PAGE_SEARCH_EVENT = 'xyne:focus-full-page-search';

/**
 * Asks the results page to take the keystroke into its search box. True when it did — false
 * off the results page, or where it doesn't listen (mobile), and the palette opens as usual.
 */
export function focusFullPageSearch(): boolean {
  if (!isFullPageSearchPath(window.location.pathname)) return false;
  return !window.dispatchEvent(new Event(FOCUS_FULL_PAGE_SEARCH_EVENT, { cancelable: true }));
}

// The "Search now opens in full page" snackbar is owed on the results page the palette sends the
// user to, which mounts after the navigation — so the debt crosses it in session storage.
const ANNOUNCE_KEY = 'xyne:cmdk-announce-full-page';

export function owedFullPageAnnouncement(): void {
  try {
    sessionStorage.setItem(ANNOUNCE_KEY, '1');
  } catch {
    // Storage blocked: the switch just goes unannounced.
  }
}

/** Read and clear the pending announcement — it is shown once. */
export function takeFullPageAnnouncement(): boolean {
  return takeSessionItem(ANNOUNCE_KEY) === '1';
}

// ─── Policy + metrics ───────────────────────────────────────────────────────

interface SessionIds {
  workspaceId: string;
  userId: string;
  searchSessionId: string | null;
}

/**
 * The palette expanded to full page. Only the app-level palette on desktop teaches the open-size
 * policy (`teachesPolicy`); every palette's expand is counted.
 */
export function recordExpandToFullPage(
  { workspaceId, userId, searchSessionId }: SessionIds,
  source: SearchFullPageOpenEvent['source'],
  teachesPolicy: boolean,
): void {
  if (teachesPolicy) {
    saveCmdkPolicy(workspaceId, userId, onExpandToFull(loadCmdkPolicy(workspaceId, userId)));
  }
  try {
    searchMetricsService.trackFullPageOpen({
      searchSessionId: searchSessionId ?? '',
      userId,
      source,
    });
  } catch {
    // Metrics must never block the expand.
  }
}

/** Cmd+K opened straight into full page because that is the learned default. */
export function recordDefaultFullPageOpen(userId: string): void {
  try {
    searchMetricsService.trackFullPageOpen({ searchSessionId: '', userId, source: 'default' });
  } catch {
    // Metrics must never block the open.
  }
}

export function recordCollapseToModal({ workspaceId, userId, searchSessionId }: SessionIds): void {
  const policy = loadCmdkPolicy(workspaceId, userId);
  saveCmdkPolicy(workspaceId, userId, onCollapseToModal(policy));
  // Only a learned full-page default being undone is a preference switch.
  if (policy.preferredSize !== 'full') return;
  try {
    searchMetricsService.trackSizePreferenceSwitch({
      searchSessionId: searchSessionId ?? '',
      userId,
      to: 'modal',
      reason: 'collapse',
    });
  } catch {
    // Metrics must never block the collapse.
  }
}

/**
 * A Cmd+K session ended. Enough sessions ending in full page switch the default to full page;
 * that switch is logged here, the one place it happens.
 */
export function recordSessionEnd(
  { workspaceId, userId, searchSessionId }: SessionIds,
  endedIn: CmdkSize,
  origin: CmdkOpenOrigin,
  options: CmdkPolicyOptions,
): void {
  const before = loadCmdkPolicy(workspaceId, userId);
  const after = onSessionEnd(before, endedIn, origin, options);
  saveCmdkPolicy(workspaceId, userId, after);
  if (before.preferredSize === after.preferredSize) return;
  try {
    searchMetricsService.trackSizePreferenceSwitch({
      searchSessionId: searchSessionId ?? '',
      userId,
      to: after.preferredSize,
      reason: 'streak',
    });
  } catch {
    // Metrics must never break the palette.
  }
}

/** A search result was opened from the palette: remember its query for a quick return. */
export function recordResultOpened(
  { workspaceId, userId }: Omit<SessionIds, 'searchSessionId'>,
  query: CmdkReturnQuery,
): void {
  saveCmdkPolicy(
    workspaceId,
    userId,
    onResultOpened(loadCmdkPolicy(workspaceId, userId), Date.now(), query),
  );
}

/** The return banner was shown, clicked or dismissed. A show counts toward the max shows. */
export function recordReturnBanner(
  { workspaceId, userId, searchSessionId }: SessionIds,
  action: SearchReturnBannerEvent['action'],
  options: CmdkPolicyOptions,
): void {
  if (action === 'shown') {
    saveCmdkPolicy(
      workspaceId,
      userId,
      onBannerShown(loadCmdkPolicy(workspaceId, userId), options),
    );
  }
  try {
    searchMetricsService.trackReturnBanner({
      searchSessionId: searchSessionId ?? '',
      userId,
      action,
    });
  } catch {
    // Metrics must never break the banner.
  }
}

/** The "now opens in full page" snackbar was shown, undone or dismissed. */
export function recordFullPageSnackbar(
  userId: string,
  action: SearchFullPageSnackbarEvent['action'],
): void {
  try {
    searchMetricsService.trackFullPageSnackbar({ searchSessionId: '', userId, action });
  } catch {
    // Metrics must never break the snackbar.
  }
}

/** The snackbar's Undo: the learned full-page default goes back to the modal. */
export function recordUndoFullPageDefault({
  workspaceId,
  userId,
}: Omit<SessionIds, 'searchSessionId'>): void {
  saveCmdkPolicy(workspaceId, userId, onCollapseToModal(loadCmdkPolicy(workspaceId, userId)));
  try {
    searchMetricsService.trackSizePreferenceSwitch({
      searchSessionId: '',
      userId,
      to: 'modal',
      reason: 'undo',
    });
  } catch {
    // Metrics must never block the undo.
  }
  recordFullPageSnackbar(userId, 'undo');
}

// ─── Queries as results-page URLs ───────────────────────────────────────────

interface PaletteQuery {
  text: string;
  filterChips: ReadonlyArray<{ id: string; type: string; prefix?: string; name?: string }>;
  tab: TabType;
  toggles: { onlyMyChannels: boolean; includeBotMessages: boolean };
}

/**
 * A search as results-page params — its text, results tab and chips, and the palette's scope
 * toggles — through the filter registry the page reads them back with, so the two directions can't
 * drift. All is the page's default, which it leaves out of its URL: written here, the page would
 * strip it again straight away, a second URL change for nothing. Returns the filters too, for the
 * palette's label.
 */
export function searchToResultsParams(search: {
  text: string;
  chips: readonly ResultsMention[];
  docType: SearchResultsFilters['docType'] | undefined;
  toggles: { onlyMyChannels: boolean; includeBotMessages: boolean };
}): { params: URLSearchParams; filters: SearchResultsFilters } {
  const params = new URLSearchParams();
  if (search.text.trim()) params.set('query', search.text.trim());
  if (search.docType && search.docType !== 'all') params.set('tab', search.docType);
  const filters: SearchResultsFilters = {
    ...DEFAULT_SEARCH_FILTERS,
    ...filtersFromChips(search.chips as ResultsMention[]),
    ...search.toggles,
  };
  writeFiltersToParams(filters, params);
  return { params, filters };
}

/** A palette query (a remembered return or a recent search) as results-page params. */
export function resultsParamsForQuery(query: PaletteQuery): URLSearchParams {
  return searchToResultsParams({
    text: query.text,
    chips: query.filterChips as ResultsMention[],
    docType: TAB_TO_DOC_TYPE[query.tab as keyof typeof TAB_TO_DOC_TYPE],
    toggles: query.toggles,
  }).params;
}
