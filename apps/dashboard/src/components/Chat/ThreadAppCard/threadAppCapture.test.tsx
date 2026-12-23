// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  captureKeyOf,
  finishThreadAppCapture,
  requestThreadAppCapture,
  resetThreadAppCaptures,
  useThreadAppCaptureTurn,
  withdrawThreadAppCapture,
} from './threadAppCapture';

const first = captureKeyOf('app-1', 'ver-1');
const second = captureKeyOf('app-1', 'ver-2');

function Turn({ cardId }: { cardId: string }): React.ReactElement {
  const mine = useThreadAppCaptureTurn(cardId);
  return <span data-card={cardId} data-turn={String(mine)} />;
}

let container: HTMLDivElement;
let root: Root;

const turns = (): Record<string, boolean> => {
  const result: Record<string, boolean> = {};
  for (const node of container.querySelectorAll<HTMLElement>('[data-card]')) {
    result[(node.dataset.card ?? '').replace('card-', '')] = node.dataset.turn === 'true';
  }
  return result;
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  resetThreadAppCaptures();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <>
        {['card-a', 'card-b', 'card-c'].map(cardId => (
          <Turn key={cardId} cardId={cardId} />
        ))}
      </>,
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('thread app capture queue', () => {
  it('gives the turn to one card at a time, in order', () => {
    act(() => {
      requestThreadAppCapture('card-a', first);
      requestThreadAppCapture('card-b', second);
    });
    expect(turns()).toEqual({ a: true, b: false, c: false });
    act(() => finishThreadAppCapture(first));
    expect(turns()).toEqual({ a: false, b: true, c: false });
  });

  it('never queues a version twice, nor once it is finished', () => {
    act(() => {
      requestThreadAppCapture('card-a', first);
      requestThreadAppCapture('card-b', first);
    });
    act(() => finishThreadAppCapture(first));
    expect(turns()).toEqual({ a: false, b: false, c: false });
    act(() => requestThreadAppCapture('card-c', first));
    expect(turns()).toEqual({ a: false, b: false, c: false });
  });

  it('passes the turn on when a card goes away and lets it ask again later', () => {
    act(() => {
      requestThreadAppCapture('card-a', first);
      requestThreadAppCapture('card-b', second);
    });
    act(() => withdrawThreadAppCapture('card-a'));
    expect(turns()).toEqual({ a: false, b: true, c: false });
    act(() => requestThreadAppCapture('card-c', first));
    act(() => finishThreadAppCapture(second));
    expect(turns()).toEqual({ a: false, b: false, c: true });
  });
});
