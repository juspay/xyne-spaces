// @vitest-environment jsdom
import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let notify: IntersectionObserverCallback = () => undefined;
const observed = new Set<Element>();

class FakeObserver {
  constructor(callback: IntersectionObserverCallback) {
    notify = callback;
  }
  observe(element: Element): void {
    observed.add(element);
  }
  unobserve(element: Element): void {
    observed.delete(element);
  }
  disconnect(): void {
    observed.clear();
  }
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

const { useLivePreviewSlot } = await import('./livePreviewSlots');

const Card = ({ id }: { id: string }): React.ReactElement => {
  const ref = useRef<HTMLDivElement>(null);
  const live = useLivePreviewSlot(id, ref, true);
  return <div ref={ref} data-card={id} data-live={String(live)} />;
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', FakeObserver);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const showAll = (): void =>
  act(() => {
    notify(
      [...observed].map(
        target =>
          ({ target, isIntersecting: true, intersectionRatio: 1 }) as IntersectionObserverEntry,
      ),
      {} as IntersectionObserver,
    );
  });

const liveStates = (): string[] =>
  [...container.querySelectorAll<HTMLElement>('[data-card]')].map(card => card.dataset.live ?? '');

describe('useLivePreviewSlot', () => {
  it('tracks two cards for the same item on their own', () => {
    const render = (both: boolean): void =>
      act(() =>
        root.render(
          <>
            <Card id='att-1' />
            {both && <Card id='att-1' />}
          </>,
        ),
      );
    render(true);
    expect(observed.size).toBe(2);
    showAll();
    expect(liveStates()).toEqual(['true', 'true']);
    render(false);
    expect(observed.size).toBe(1);
    expect(liveStates()).toEqual(['true']);
  });
});
