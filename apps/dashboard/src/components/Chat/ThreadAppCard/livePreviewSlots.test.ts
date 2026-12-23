// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPreviewSlots, PREVIEW_SLOT_OPTIONS, type PreviewSlots } from './livePreviewSlots';

let callback: IntersectionObserverCallback = () => undefined;
const observed = new Set<Element>();
let disconnected = 0;

const fakeObserver = (cb: IntersectionObserverCallback): IntersectionObserver => {
  callback = cb;
  return {
    observe: (element: Element) => observed.add(element),
    unobserve: (element: Element) => observed.delete(element),
    disconnect: () => {
      disconnected += 1;
      observed.clear();
    },
    takeRecords: () => [],
    root: null,
    rootMargin: '',
    thresholds: [],
  } as unknown as IntersectionObserver;
};

const cardAt = (top: number): Element => {
  const element = document.createElement('div');
  element.getBoundingClientRect = (): DOMRect => ({ top }) as DOMRect;
  return element;
};

const show = (element: Element, ratio = 1): void =>
  callback(
    [
      {
        target: element,
        isIntersecting: ratio > 0,
        intersectionRatio: ratio,
      } as IntersectionObserverEntry,
    ],
    {} as IntersectionObserver,
  );

const live = (slots: PreviewSlots, ids: string[]): string[] => ids.filter(id => slots.isLive(id));

const setHidden = (hidden: boolean): void => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('live preview slots', () => {
  let slots: PreviewSlots;

  beforeEach(() => {
    vi.useFakeTimers();
    observed.clear();
    disconnected = 0;
    setHidden(false);
    slots = createPreviewSlots(PREVIEW_SLOT_OPTIONS, fakeObserver);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs nothing until a card is on screen', () => {
    slots.register('a', cardAt(0));
    expect(slots.isLive('a')).toBe(false);
  });

  it('runs a card once enough of it is on screen', () => {
    const a = cardAt(0);
    slots.register('a', a);
    show(a, 0.2);
    expect(slots.isLive('a')).toBe(false);
    show(a, 0.6);
    expect(slots.isLive('a')).toBe(true);
  });

  it('runs at most two, the top ones first', () => {
    const cards = { a: cardAt(300), b: cardAt(0), c: cardAt(600) };
    Object.entries(cards).forEach(([id, element]) => slots.register(id, element));
    Object.values(cards).forEach(element => show(element));
    expect(live(slots, ['a', 'b', 'c'])).toEqual(['a', 'b']);
  });

  it('starts nothing new while scrolling, then fills once scrolling stops', () => {
    const a = cardAt(0);
    slots.register('a', a);
    document.dispatchEvent(new Event('scroll'));
    show(a);
    expect(slots.isLive('a')).toBe(false);
    vi.advanceTimersByTime(PREVIEW_SLOT_OPTIONS.idleMs);
    expect(slots.isLive('a')).toBe(true);
  });

  it('keeps a card running briefly after it leaves the screen, then stops it', () => {
    const a = cardAt(0);
    slots.register('a', a);
    show(a);
    show(a, 0);
    expect(slots.isLive('a')).toBe(true);
    vi.advanceTimersByTime(PREVIEW_SLOT_OPTIONS.graceMs);
    expect(slots.isLive('a')).toBe(false);
  });

  it('keeps a card running when it comes back within the grace time', () => {
    const a = cardAt(0);
    slots.register('a', a);
    show(a);
    show(a, 0);
    vi.advanceTimersByTime(PREVIEW_SLOT_OPTIONS.graceMs - 500);
    show(a);
    vi.advanceTimersByTime(PREVIEW_SLOT_OPTIONS.graceMs);
    expect(slots.isLive('a')).toBe(true);
  });

  it('gives a leaving card’s slot to a card now on screen', () => {
    const cards = { a: cardAt(0), b: cardAt(300), c: cardAt(600) };
    Object.entries(cards).forEach(([id, element]) => slots.register(id, element));
    show(cards.a);
    show(cards.b);
    show(cards.a, 0);
    show(cards.c);
    expect(live(slots, ['a', 'b', 'c'])).toEqual(['b', 'c']);
  });

  it('stops everything while the tab is hidden and resumes after', () => {
    const a = cardAt(0);
    slots.register('a', a);
    show(a);
    setHidden(true);
    expect(slots.isLive('a')).toBe(false);
    setHidden(false);
    expect(slots.isLive('a')).toBe(true);
  });

  it('stops a card that unmounts and frees its slot', () => {
    const cards = { a: cardAt(0), b: cardAt(300), c: cardAt(600) };
    const unregister = slots.register('a', cards.a);
    slots.register('b', cards.b);
    slots.register('c', cards.c);
    Object.values(cards).forEach(element => show(element));
    unregister();
    expect(live(slots, ['a', 'b', 'c'])).toEqual(['b', 'c']);
  });

  it('tells subscribers only when the running set changes', () => {
    const listener = vi.fn();
    slots.subscribe(listener);
    const a = cardAt(0);
    slots.register('a', a);
    show(a);
    show(a);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('drops its observer and listeners once no card is left', () => {
    const unregister = slots.register('a', cardAt(0));
    unregister();
    expect(disconnected).toBe(1);
    const scroll = vi.spyOn(document, 'removeEventListener');
    slots.register('b', cardAt(0))();
    expect(scroll).toHaveBeenCalledWith('scroll', expect.any(Function), { capture: true });
  });
});
