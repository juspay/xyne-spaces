// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The click tracker's imports read the build-time app version, which Vite defines and Vitest does not.
vi.hoisted(() => {
  (globalThis as { __APP_VERSION__?: string }).__APP_VERSION__ = 'test';
});

import { globalClickTracker } from '../../../services/Analytics/globalClickTracker';
import { Tooltip } from '../Tooltip';
import { Toggle } from './Toggle';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

const mount = async (node: ReactNode): Promise<HTMLButtonElement> => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root?.render(node);
  });
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 10));
  });
  const el = host.querySelector('button');
  if (!el) throw new Error('no button rendered');
  return el;
};

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

/** What the global click tracker records for an element (its parser is private). */
const tracked = (el: HTMLElement): unknown =>
  (
    globalClickTracker as unknown as { parseTrackingData: (e: HTMLElement) => unknown }
  ).parseTrackingData(el);

/** A hand-built toggle, as the sites have it today, for the tracker comparison. */
const handBuilt = (attrs: Record<string, string>, text = ''): HTMLButtonElement => {
  const b = document.createElement('button');
  for (const [k, v] of Object.entries(attrs)) b.setAttribute(k, v);
  b.textContent = text;
  document.body.appendChild(b);
  return b;
};

describe('Toggle state', () => {
  it('writes aria-pressed from pressed, and is a type=button', async () => {
    const on = await mount(
      createElement(Toggle, { pressed: true, size: 'icon-sm', label: 'Bold' }, 'B'),
    );
    expect(on.getAttribute('aria-pressed')).toBe('true');
    expect(on.getAttribute('type')).toBe('button');
    expect(on.getAttribute('data-slot')).toBe('toggle');
  });

  it('a click asks for the other state and runs onClick; the site keeps the state', async () => {
    const onPressedChange = vi.fn();
    const onClick = vi.fn();
    const el = await mount(
      createElement(
        Toggle,
        { pressed: false, onPressedChange, onClick, size: 'icon-sm', label: 'Bold' },
        'B',
      ),
    );
    act(() => {
      el.click();
    });
    expect(onPressedChange).toHaveBeenCalledWith(true);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(el.getAttribute('aria-pressed')).toBe('false');
  });

  it('does nothing when disabled', async () => {
    const onPressedChange = vi.fn();
    const el = await mount(
      createElement(
        Toggle,
        { pressed: false, onPressedChange, disabled: true, size: 'icon-sm', label: 'Bold' },
        'B',
      ),
    );
    act(() => {
      el.click();
    });
    expect(onPressedChange).not.toHaveBeenCalled();
  });

  it('keeps one label in both states', async () => {
    const el = await mount(
      createElement(Toggle, { pressed: true, size: 'icon-sm', label: 'Bold' }, 'B'),
    );
    expect(el.getAttribute('aria-label')).toBe('Bold');
  });

  it('passes the size and variant to the package Toggle', async () => {
    const el = await mount(
      createElement(
        Toggle,
        { pressed: false, size: 'icon-xs', variant: 'outline', label: 'Bold' },
        'B',
      ),
    );
    expect(el.classList.contains('size-6')).toBe(true);
    expect(el.classList.contains('border-input')).toBe(true);
  });

  it('keeps site attributes such as onMouseDown, title and data-testid', async () => {
    const onMouseDown = vi.fn();
    const el = await mount(
      createElement(
        Toggle,
        {
          pressed: false,
          size: 'icon-sm',
          label: 'Bold',
          onMouseDown,
          title: 'Bold (⌘B)',
          'data-testid': 'bold',
        } as never,
        'B',
      ),
    );
    act(() => {
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(onMouseDown).toHaveBeenCalledTimes(1);
    expect(el.getAttribute('title')).toBe('Bold (⌘B)');
    expect(el.getAttribute('data-testid')).toBe('bold');
  });
});

describe('Toggle tracking', () => {
  it('writes track as the data-track-* attributes', async () => {
    const el = await mount(
      createElement(
        Toggle,
        {
          pressed: false,
          size: 'icon-sm',
          label: 'Add title',
          track: {
            category: 'CHAT_INPUT',
            name: 'TOGGLE_DISCUSSION_TITLE',
            label: 'Add title',
            metadata: { kind: 'file' },
          },
        },
        'T',
      ),
    );
    expect(el.getAttribute('data-track-category')).toBe('CHAT_INPUT');
    expect(el.getAttribute('data-track-name')).toBe('TOGGLE_DISCUSSION_TITLE');
    expect(el.getAttribute('data-track-label')).toBe('Add title');
    expect(el.getAttribute('data-track-metadata')).toBe('{"kind":"file"}');
  });

  it('writes string metadata as it is', async () => {
    const el = await mount(
      createElement(
        Toggle,
        {
          pressed: false,
          size: 'icon-sm',
          label: 'x',
          track: { category: 'C', name: 'N', metadata: '{"a":1}' },
        },
        'x',
      ),
    );
    expect(el.getAttribute('data-track-metadata')).toBe('{"a":1}');
  });

  it.each([
    {
      shape: 'static name, aria-label',
      today: {
        'aria-label': 'Bold',
        'data-track-category': 'EDITOR_TOOLBAR',
        'data-track-name': 'FORMAT_BOLD',
      },
      props: {
        label: 'Bold',
        size: 'icon-sm',
        track: { category: 'EDITOR_TOOLBAR', name: 'FORMAT_BOLD' },
      },
      text: '',
    },
    {
      shape: 'swapping label kept as track.label',
      today: {
        'aria-label': 'Remove title',
        'data-track-category': 'CHAT_INPUT',
        'data-track-name': 'TOGGLE_DISCUSSION_TITLE',
      },
      props: {
        label: 'Discussion title',
        size: 'icon-sm',
        track: { category: 'CHAT_INPUT', name: 'TOGGLE_DISCUSSION_TITLE', label: 'Remove title' },
      },
      text: '',
    },
    {
      shape: 'metadata',
      today: {
        'aria-label': 'Discussions about a.ts',
        'data-track-category': 'SdlcHub',
        'data-track-name': 'FilesRowChatOpened',
        'data-track-metadata': '{"kind":"FILE"}',
      },
      props: {
        label: 'Discussions about a.ts',
        size: 'icon-sm',
        track: { category: 'SdlcHub', name: 'FilesRowChatOpened', metadata: { kind: 'FILE' } },
      },
      text: '',
    },
    {
      shape: 'text toggle named by its text',
      today: { 'data-track-category': 'CANVAS', 'data-track-name': 'TOGGLE_VERSION_DIFF' },
      props: { track: { category: 'CANVAS', name: 'TOGGLE_VERSION_DIFF' } },
      text: 'Diff',
    },
  ])('the tracker records the same event as today: $shape', async ({ today, props, text }) => {
    const before = tracked(handBuilt(today, text));
    const el = await mount(createElement(Toggle, { pressed: true, ...props } as never, text));
    expect(tracked(el)).toEqual(before);
  });
});

describe('Toggle tooltip', () => {
  it('renders bare without a tooltip', async () => {
    const el = await mount(
      createElement(Toggle, { pressed: false, size: 'icon-sm', label: 'Bold' }, 'B'),
    );
    expect(el.getAttribute('data-slot')).toBe('toggle');
  });

  it('wraps itself in the dashboard Tooltip when given one', async () => {
    const el = await mount(
      createElement(
        Toggle,
        { pressed: false, size: 'icon-sm', label: 'Bold', tooltip: 'Bold (⌘B)' },
        'B',
      ),
    );
    expect(el.getAttribute('aria-pressed')).toBe('false');
    expect(el.getAttribute('aria-description')).toBe('Bold (⌘B)');
  });

  it('works as the child of an outer Tooltip, as the toolbars use it', async () => {
    const el = await mount(
      createElement(
        Tooltip,
        { content: 'Italic (⌘I)' },
        createElement(Toggle, { pressed: true, size: 'icon-sm', label: 'Italic' }, 'I'),
      ),
    );
    expect(el.getAttribute('aria-pressed')).toBe('true');
    expect(el.getAttribute('aria-label')).toBe('Italic');
    expect(el.getAttribute('aria-description')).toBe('Italic (⌘I)');
  });
});
