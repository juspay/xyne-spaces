// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPreviewRuns, PREVIEW_RUN_OPTIONS, type PreviewRuns } from './livePreviewRuns';

let callback: IntersectionObserverCallback = () => undefined;
const observed = new Set<Element>();
let created = 0;
let disconnected = 0;

const fakeObserver = (cb: IntersectionObserverCallback): IntersectionObserver => {
  callback = cb;
  created += 1;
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

const card = (): Element => document.createElement('div');

const seen = (element: Element, ratio: number): void =>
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

const setHidden = (hidden: boolean): void => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event('visibilitychange'));
};

const liveOf = (runs: PreviewRuns, ids: string[]): string[] => ids.filter(id => runs.isLive(id));

describe('live preview runs', () => {
  let runs: PreviewRuns;

  beforeEach(() => {
    vi.useFakeTimers();
    observed.clear();
    created = 0;
    disconnected = 0;
    setHidden(false);
    runs = createPreviewRuns(PREVIEW_RUN_OPTIONS, fakeObserver);
  });

  afterEach(() => {
    setHidden(true);
    vi.useRealTimers();
  });

  it('runs nothing and watches nothing until a card is started', () => {
    expect(runs.isLive('a')).toBe(false);
    expect(created).toBe(0);
  });

  it('runs a card once it is started and watches only that card', () => {
    const a = card();
    runs.start('a', a);
    expect(runs.isLive('a')).toBe(true);
    expect([...observed]).toEqual([a]);
  });

  it('keeps at most two running and stops the one started first', () => {
    const elements = { a: card(), b: card(), c: card() };
    runs.start('a', elements.a);
    runs.start('b', elements.b);
    runs.start('c', elements.c);
    expect(liveOf(runs, ['a', 'b', 'c'])).toEqual(['b', 'c']);
    expect(observed.has(elements.a)).toBe(false);
  });

  it('leaves the others alone when a running card is started again', () => {
    runs.start('a', card());
    runs.start('b', card());
    runs.start('b', card());
    expect(liveOf(runs, ['a', 'b'])).toEqual(['a', 'b']);
  });

  it('stops a card that stays off screen past the grace period', () => {
    const a = card();
    runs.start('a', a);
    seen(a, 0);
    vi.advanceTimersByTime(PREVIEW_RUN_OPTIONS.graceMs - 1);
    expect(runs.isLive('a')).toBe(true);
    vi.advanceTimersByTime(1);
    expect(runs.isLive('a')).toBe(false);
  });

  it('keeps a card that comes back on screen within the grace period', () => {
    const a = card();
    runs.start('a', a);
    seen(a, 0);
    vi.advanceTimersByTime(PREVIEW_RUN_OPTIONS.graceMs / 2);
    seen(a, 1);
    vi.advanceTimersByTime(PREVIEW_RUN_OPTIONS.graceMs * 2);
    expect(runs.isLive('a')).toBe(true);
  });

  it('keeps a card that is only partly on screen', () => {
    const a = card();
    runs.start('a', a);
    seen(a, 0.05);
    vi.advanceTimersByTime(PREVIEW_RUN_OPTIONS.graceMs * 2);
    expect(runs.isLive('a')).toBe(true);
  });

  it('never starts again by itself once a card is back on screen', () => {
    const a = card();
    runs.start('a', a);
    seen(a, 0);
    vi.advanceTimersByTime(PREVIEW_RUN_OPTIONS.graceMs);
    seen(a, 1);
    expect(runs.isLive('a')).toBe(false);
  });

  it('stops every card when the tab is hidden and does not restart them', () => {
    runs.start('a', card());
    runs.start('b', card());
    setHidden(true);
    expect(liveOf(runs, ['a', 'b'])).toEqual([]);
    expect(disconnected).toBe(1);
    setHidden(false);
    expect(liveOf(runs, ['a', 'b'])).toEqual([]);
  });

  it('does not start while the tab is hidden', () => {
    setHidden(true);
    runs.start('a', card());
    expect(runs.isLive('a')).toBe(false);
    expect(created).toBe(0);
  });

  it('stops watching once the last card stops', () => {
    const a = card();
    runs.start('a', a);
    runs.stop('a');
    expect(observed.size).toBe(0);
    expect(disconnected).toBe(1);
    setHidden(true);
    setHidden(false);
    runs.start('b', card());
    expect(created).toBe(2);
  });

  it('tells subscribers when a card starts or stops', () => {
    const listener = vi.fn();
    const unsubscribe = runs.subscribe(listener);
    runs.start('a', card());
    runs.stop('a');
    runs.stop('a');
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    runs.start('a', card());
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('clears the off screen timer of a card that is stopped', () => {
    const a = card();
    runs.start('a', a);
    seen(a, 0);
    runs.stop('a');
    runs.start('a', a);
    vi.advanceTimersByTime(PREVIEW_RUN_OPTIONS.graceMs * 2);
    expect(runs.isLive('a')).toBe(true);
  });
});
