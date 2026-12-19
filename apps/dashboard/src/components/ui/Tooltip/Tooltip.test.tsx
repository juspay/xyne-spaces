// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

// The wrapper only pulls in the overlay z-index context; the Escape rule is a module-level listener.
vi.mock('../../../contexts/OverlayZIndexContext', () => ({ useOverlayZIndex: () => undefined }));

import './Tooltip';

const tooltip = (open: boolean): HTMLDivElement => {
  const el = document.createElement('div');
  el.setAttribute('data-slot', 'tooltip-content');
  if (open) el.setAttribute('data-open', '');
  document.body.append(el);
  return el;
};

const press = (key: string): KeyboardEvent => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  document.body.dispatchEvent(event);
  return event;
};

afterEach(() => {
  document.body.replaceChildren();
});

describe('Tooltip Escape', () => {
  it('marks Escape handled while a tooltip is open, so an editor behind it does not cancel too', () => {
    tooltip(true);
    expect(press('Escape').defaultPrevented).toBe(true);
  });

  it('leaves Escape alone when no tooltip is open', () => {
    tooltip(false);
    expect(press('Escape').defaultPrevented).toBe(false);
  });

  it('leaves other keys alone while a tooltip is open', () => {
    tooltip(true);
    expect(press('Enter').defaultPrevented).toBe(false);
  });
});
