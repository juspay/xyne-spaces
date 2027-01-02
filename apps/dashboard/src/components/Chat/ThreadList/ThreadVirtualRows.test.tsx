// @vitest-environment jsdom
import React, { act, useRef, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Virtualizer } from '@tanstack/react-virtual';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThreadVirtualRows } from './ThreadVirtualRows';

const VIEWPORT_HEIGHT = 600;
const ESTIMATED_ROW_HEIGHT = 88;
const REPLY_COUNT = 300;

let rowHeight = ESTIMATED_ROW_HEIGHT;
let root: Root;
let host: HTMLDivElement;
let virtualizer: Virtualizer<HTMLDivElement, Element> | null = null;

const Thread = ({ conversationId }: { conversationId: string }): ReactElement => {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const virtualizerRef = useRef<Virtualizer<HTMLDivElement, Element> | null>(null);
  virtualizer = virtualizerRef.current;
  return (
    <div ref={scrollContainerRef} data-scroll-container style={{ overflow: 'auto' }}>
      <ThreadVirtualRows
        key={conversationId}
        conversationId={conversationId}
        count={REPLY_COUNT}
        getItemKey={index => `reply-${index}`}
        renderRow={index => <p>reply {index}</p>}
        scrollContainerRef={scrollContainerRef}
        contentRef={contentRef}
        virtualizerRef={virtualizerRef}
        paddingEnd={16}
      />
    </div>
  );
};

const settle = async (update: () => void): Promise<void> => {
  await act(async () => {
    update();
    await Promise.resolve();
  });
};

const render = async (conversationId: string): Promise<void> => {
  await settle(() => root.render(<Thread conversationId={conversationId} />));
  await settle(() => root.render(<Thread conversationId={conversationId} />));
};

const renderedIndexes = (): number[] =>
  Array.from(host.querySelectorAll<HTMLElement>('[data-index]')).map(row =>
    Number(row.dataset['index']),
  );

const scrollTo = async (offset: number): Promise<void> => {
  const container = host.querySelector<HTMLElement>('[data-scroll-container]')!;
  await settle(() => {
    container.scrollTop = offset;
    container.dispatchEvent(new Event('scroll'));
  });
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  rowHeight = ESTIMATED_ROW_HEIGHT;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly onResize: ResizeObserverCallback) {}
      observe(target: Element): void {
        queueMicrotask(() =>
          this.onResize([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver),
        );
      }
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ): number {
    return this.hasAttribute('data-index') ? rowHeight : VIEWPORT_HEIGHT;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(400);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  virtualizer = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ThreadVirtualRows', () => {
  it('builds only the replies on screen and a few around them', async () => {
    await render('conv-window');

    const indexes = renderedIndexes();
    expect(indexes[0]).toBe(0);
    expect(indexes.length).toBeGreaterThan(Math.floor(VIEWPORT_HEIGHT / rowHeight));
    expect(indexes.length).toBeLessThan(30);
  });

  it('moves the window with the scroll position', async () => {
    await render('conv-scroll');
    await scrollTo(150 * ESTIMATED_ROW_HEIGHT);

    const indexes = renderedIndexes();
    expect(indexes).toContain(150);
    expect(indexes).not.toContain(0);
    expect(indexes.length).toBeLessThan(30);
  });

  it('remembers measured heights when the same thread opens again', async () => {
    rowHeight = 140;
    await render('conv-remembered');
    await scrollTo(150 * ESTIMATED_ROW_HEIGHT);
    await settle(() => root.unmount());

    rowHeight = ESTIMATED_ROW_HEIGHT;
    root = createRoot(host);
    await render('conv-remembered');
    expect(virtualizer?.measurementsCache[150]?.size).toBe(140);

    await settle(() => root.unmount());
    root = createRoot(host);
    await render('conv-fresh');
    expect(virtualizer?.measurementsCache[150]?.size).toBe(ESTIMATED_ROW_HEIGHT);
  });
});
