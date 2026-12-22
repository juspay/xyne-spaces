// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The click tracker's imports read the build-time app version, which Vite defines and Vitest does not.
vi.hoisted(() => {
  (globalThis as { __APP_VERSION__?: string }).__APP_VERSION__ = 'test';
});

import { globalClickTracker } from '../../../services/Analytics/globalClickTracker';
import { Tooltip } from '../../ui/Tooltip';
import { ReactionToggle } from './ReactionToggle';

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

const metadata = { messageId: 'm1', emojiName: '👍', hadReacted: true };

const chip = (props: Partial<Parameters<typeof ReactionToggle>[0]> = {}): ReactNode =>
  createElement(
    ReactionToggle,
    {
      reacted: true,
      onToggle: () => {},
      'data-testid': 'message-reaction-chip',
      track: { category: 'MESSAGE', name: 'TOGGLE_REACTION', metadata },
      ...props,
    },
    createElement('span', null, '👍'),
    createElement('span', { className: 'text-xs font-medium text-foreground' }, '3'),
  );

describe('ReactionToggle', () => {
  it('is a type=button with aria-pressed from reacted, on the reaction variant at xs', async () => {
    const el = await mount(chip());
    expect(el.getAttribute('type')).toBe('button');
    expect(el.getAttribute('aria-pressed')).toBe('true');
    expect(el.className).toContain('rounded-4xl');
    expect(el.className).toContain('h-6');
    expect(el.className).toContain('aria-pressed:border-action-primary');
    act(() => root?.render(chip({ reacted: false })));
    expect(el.getAttribute('aria-pressed')).toBe('false');
  });

  it('runs onToggle on click and never lets the click reach the message row', async () => {
    const onToggle = vi.fn();
    const onRow = vi.fn();
    const el = await mount(createElement('div', { onClick: onRow }, chip({ onToggle })));
    act(() => el.click());
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onRow).not.toHaveBeenCalled();
    expect(el.getAttribute('aria-pressed')).toBe('true');
  });

  it('runs an injected onClick and still toggles (the dashboard Tooltip trigger injects one)', async () => {
    const onToggle = vi.fn();
    const injected = vi.fn();
    const el = await mount(chip({ onToggle, onClick: injected }));
    act(() => el.click());
    expect(injected).toHaveBeenCalledTimes(1);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('keeps its props when wrapped in the dashboard Tooltip', async () => {
    const onToggle = vi.fn();
    const el = await mount(createElement(Tooltip, { content: 'Ana reacted' }, chip({ onToggle })));
    act(() => el.click());
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(el.getAttribute('data-testid')).toBe('message-reaction-chip');
    expect(el.getAttribute('aria-pressed')).toBe('true');
  });

  it('is disabled and never toggles when read-only', async () => {
    const onToggle = vi.fn();
    const el = await mount(chip({ onToggle, readOnly: true }));
    expect(el.disabled).toBe(true);
    act(() => el.click());
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('keeps data-testid and the tracker payload of the hand-built chip', async () => {
    const el = await mount(chip());
    expect(el.getAttribute('data-testid')).toBe('message-reaction-chip');
    const before = document.createElement('button');
    before.setAttribute('data-track-category', 'MESSAGE');
    before.setAttribute('data-track-name', 'TOGGLE_REACTION');
    before.setAttribute('data-track-metadata', JSON.stringify(metadata));
    before.innerHTML = el.innerHTML;
    document.body.appendChild(before);
    expect(el.getAttribute('data-track-metadata')).toBe(before.getAttribute('data-track-metadata'));
    expect(el.hasAttribute('aria-label')).toBe(false);
    expect(el.hasAttribute('data-track-label')).toBe(false);
    expect(tracked(el)).toEqual(tracked(before));
    before.remove();
  });
});
