// @vitest-environment jsdom
import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const observed = new Set<Element>();

class FakeObserver {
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

const { useLivePreviewRun } = await import('./livePreviewRuns');

const Card = ({ id }: { id: string }): React.ReactElement => {
  const ref = useRef<HTMLDivElement>(null);
  const { live, start, stop } = useLivePreviewRun(id, ref);
  return (
    <div ref={ref} data-card={id} data-live={String(live)}>
      <button
        type='button'
        aria-label='Start'
        data-action='start'
        data-track-category='TEST'
        data-track-name='START'
        onClick={start}
      />
      <button
        type='button'
        aria-label='Stop'
        data-action='stop'
        data-track-category='TEST'
        data-track-name='STOP'
        onClick={stop}
      />
    </div>
  );
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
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

const press = (index: number, action: 'start' | 'stop'): void =>
  act(() =>
    container
      .querySelectorAll<HTMLElement>('[data-card]')
      [index]?.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)
      ?.click(),
  );

const liveStates = (): string[] =>
  [...container.querySelectorAll<HTMLElement>('[data-card]')].map(card => card.dataset.live ?? '');

describe('useLivePreviewRun', () => {
  it('runs two cards for the same item on their own', () => {
    act(() =>
      root.render(
        <>
          <Card id='att-1' />
          <Card id='att-1' />
        </>,
      ),
    );
    expect(liveStates()).toEqual(['false', 'false']);
    press(1, 'start');
    expect(liveStates()).toEqual(['false', 'true']);
    press(0, 'start');
    expect(liveStates()).toEqual(['true', 'true']);
    press(1, 'stop');
    expect(liveStates()).toEqual(['true', 'false']);
  });

  it('stops a running card when it unmounts and frees its place', () => {
    const render = (ids: string[]): void =>
      act(() =>
        root.render(
          <>
            {ids.map(id => (
              <Card key={id} id={id} />
            ))}
          </>,
        ),
      );
    render(['a', 'b']);
    press(0, 'start');
    press(1, 'start');
    expect(observed.size).toBe(2);
    render(['b']);
    expect(observed.size).toBe(1);
    expect(liveStates()).toEqual(['true']);
  });
});
