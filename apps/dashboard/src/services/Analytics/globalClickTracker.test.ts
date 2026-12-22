// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// The tracker's imports read the build-time app version, which Vite defines and Vitest does not.
vi.hoisted(() => {
  (globalThis as { __APP_VERSION__?: string }).__APP_VERSION__ = 'test';
});

import { websocketService } from '../clients/socketClient';
import { globalClickTracker } from './globalClickTracker';

const emitted: Array<Record<string, unknown>> = [];

beforeAll(() => {
  vi.spyOn(
    globalClickTracker as unknown as { getCurrentUserId: () => string | undefined },
    'getCurrentUserId',
  ).mockReturnValue('user-1');
  vi.spyOn(websocketService, 'isConnectedToServer').mockReturnValue(true);
  vi.spyOn(websocketService, 'emit').mockImplementation(((_name: string, event: unknown) => {
    emitted.push(event as Record<string, unknown>);
  }) as never);
  globalClickTracker.initialize();
});

afterEach(() => {
  emitted.length = 0;
  document.body.innerHTML = '';
});

const html = (markup: string): HTMLElement => {
  document.body.innerHTML = markup;
  return document.body;
};

/** The parts of an event that identify it (the user, session and time differ per run). */
const shape = (e: Record<string, unknown>) => ({
  trigger: e.trigger_type,
  category: e.event_category,
  name: e.event_name,
  label: e.event_label,
  payload: e.context_metadata,
});

describe('globalClickTracker: change events', () => {
  it('logs a tracked checkbox change with { checked }', () => {
    html(
      '<input type="checkbox" data-track-category="C" data-track-name="N" id="a" />' +
        '<label for="a">x</label>',
    );
    (document.getElementById('a') as HTMLInputElement).click();
    expect(emitted.map(shape)).toEqual([
      {
        trigger: 'SELECTION_CHANGE',
        category: 'C',
        name: 'N',
        label: 'NO_LABEL_FOUND',
        payload: { checked: true },
      },
    ]);
  });

  it('ignores the change of a checkbox marked data-track-managed', () => {
    html(
      '<div data-track-category="ROW" data-track-name="ROW_NAME">' +
        '<input type="checkbox" data-track-managed="" aria-hidden="true" id="m" />' +
        '</div>',
    );
    (document.getElementById('m') as HTMLInputElement).click();
    expect(emitted).toEqual([]);
  });

  it('still logs an aria-hidden checkbox that carries its own attributes', () => {
    // The Checkbox keeps its tracking on its hidden input, so aria-hidden alone must not silence it.
    html(
      '<input type="checkbox" aria-hidden="true" id="h" data-track-category="CB" data-track-name="CB_NAME" />',
    );
    (document.getElementById('h') as HTMLInputElement).click();
    expect(emitted.map(shape)).toEqual([
      {
        trigger: 'SELECTION_CHANGE',
        category: 'CB',
        name: 'CB_NAME',
        label: 'NO_LABEL_FOUND',
        payload: { checked: true },
      },
    ]);
  });
});

describe('globalClickTracker: click events', () => {
  it('logs a click on a tracked element', () => {
    html('<button id="b" data-track-category="C" data-track-name="N" aria-label="Go"></button>');
    document.getElementById('b')?.click();
    expect(emitted.map(shape)).toEqual([
      { trigger: 'CLICK', category: 'C', name: 'N', label: 'Go', payload: undefined },
    ]);
  });

  it('logs a click inside a tracked row as the row', () => {
    html(
      '<div data-track-category="ROW" data-track-name="ROW_NAME"><span id="s">text</span></div>',
    );
    document.getElementById('s')?.click();
    expect(emitted.map(shape)).toEqual([
      { trigger: 'CLICK', category: 'ROW', name: 'ROW_NAME', label: 'text', payload: undefined },
    ]);
  });

  it('does not credit a click on a data-track-managed element to a tracked ancestor', () => {
    html(
      '<div data-track-category="ROW" data-track-name="ROW_NAME">' +
        '<span data-track-managed="" id="s"><i id="thumb"></i></span>' +
        '</div>',
    );
    document.getElementById('s')?.click();
    document.getElementById('thumb')?.click();
    expect(emitted).toEqual([]);
  });

  it('still logs the row when its own text is clicked beside a managed element', () => {
    html(
      '<div data-track-category="ROW" data-track-name="ROW_NAME">' +
        '<b id="t">title</b><span data-track-managed=""></span></div>',
    );
    document.getElementById('t')?.click();
    expect(emitted.map(e => e.event_name)).toEqual(['ROW_NAME']);
  });
});
