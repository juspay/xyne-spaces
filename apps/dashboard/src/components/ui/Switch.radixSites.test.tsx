// @vitest-environment jsdom
import { act, createElement, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// The click tracker's imports read the build-time app version, which Vite defines and Vitest does not.
vi.hoisted(() => {
  (globalThis as { __APP_VERSION__?: string }).__APP_VERSION__ = 'test';
});

import { websocketService } from '../../services/clients/socketClient';
import { globalClickTracker } from '../../services/Analytics/globalClickTracker';
import { Switch } from './Switch';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The four Radix switches of the Channel Notifications tab and the two in the Activity list moved onto
 * ui/Switch. Radix drew `<button role="switch">` and put the caller's `data-track-*` props on it, which is
 * what the tracker read. The reference below is that markup, so each check compares the events the old
 * markup produced with the events the new switch produces, for the same props.
 */
interface RadixLikeProps {
  id?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  'aria-label'?: string;
  'data-track-category': string;
  'data-track-name': string;
  'data-track-metadata'?: string;
}
const RadixLikeSwitch = ({ checked, onCheckedChange, disabled, ...rest }: RadixLikeProps) =>
  createElement(
    'button',
    {
      ...rest,
      type: 'button',
      role: 'switch',
      'aria-checked': checked,
      'data-state': checked ? 'checked' : 'unchecked',
      disabled,
      onClick: () => onCheckedChange(!checked),
    },
    createElement('span'),
  );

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

let root: Root | undefined;
let host: HTMLDivElement | undefined;

const mount = async (node: ReactNode): Promise<HTMLDivElement> => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root?.render(node);
  });
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 10));
  });
  return host;
};

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
  emitted.length = 0;
});

const shape = (e: Record<string, unknown>) => ({
  trigger: e.trigger_type,
  category: e.event_category,
  name: e.event_name,
  label: e.event_label,
  payload: e.context_metadata,
  hasLabelKey: 'event_label' in e,
  hasPayloadKey: 'context_metadata' in e,
});

const control = (h: HTMLElement): HTMLElement =>
  h.querySelector<HTMLElement>('[role="switch"]') as HTMLElement;

const click = (el: Element): Promise<void> =>
  act(async () => {
    (el as HTMLElement).click();
    await Promise.resolve();
  });

/** A stateful host, so a second click really goes from on to off. */
const Controlled = ({
  render,
}: {
  render: (checked: boolean, set: (c: boolean) => void) => ReactNode;
}) => {
  const [checked, set] = useState(false);
  return createElement(
    'div',
    { 'data-testid': 'host', 'data-checked': String(checked) },
    render(checked, set),
  );
};

const flush = () => {
  const out = emitted.map(shape);
  emitted.length = 0;
  return out;
};

describe('Channel Notifications switches (NotificationsTab)', () => {
  const NAMES = [
    ['desktop-toggle', 'toggle_desktop_notifications'],
    ['mobile-toggle', 'toggle_mobile_notifications'],
    ['channel-thread-reply-toggle', 'toggle_channel_thread_reply'],
    ['channel-wide-mentions-toggle', 'toggle_channel_wide_mentions'],
  ] as const;

  const oldSwitch = (id: string, name: string) =>
    createElement(Controlled, {
      render: (checked, set) =>
        createElement(RadixLikeSwitch, {
          id,
          checked,
          onCheckedChange: set,
          'data-track-category': 'NOTIFICATIONS',
          'data-track-name': name,
        }),
    });
  const newSwitch = (id: string, name: string) =>
    createElement(Controlled, {
      render: (checked, set) =>
        createElement(Switch, {
          id,
          checked,
          onCheckedChange: set,
          'data-track-category': 'NOTIFICATIONS',
          'data-track-name': name,
          trackMetadata: null,
        }),
    });

  for (const [id, name] of NAMES) {
    it(`${id}: the same single event, with no payload, as the Radix button`, async () => {
      const before = await mount(oldSwitch(id, name));
      await click(control(before));
      const old = flush();
      act(() => root?.unmount());
      before.remove();

      const after = await mount(newSwitch(id, name));
      await click(control(after));
      const now = flush();

      expect(old).toHaveLength(1);
      expect(now).toEqual(old);
      expect(now[0]).toMatchObject({ category: 'NOTIFICATIONS', name, label: 'NO_LABEL_FOUND' });
      expect(now[0]?.hasPayloadKey).toBe(false);
    });
  }

  it('a label tied to the switch through its id toggles it with one event', async () => {
    const h = await mount(
      createElement(
        'div',
        null,
        createElement('label', { htmlFor: 'desktop-toggle' }, 'Desktop'),
        newSwitch('desktop-toggle', 'toggle_desktop_notifications'),
      ),
    );
    await click(h.querySelector('label') as Element);
    expect(control(h).getAttribute('aria-checked')).toBe('true');
    const out = flush();
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      category: 'NOTIFICATIONS',
      name: 'toggle_desktop_notifications',
    });
  });

  it('a disabled switch sends nothing and does not toggle', async () => {
    const h = await mount(
      createElement(Switch, {
        id: 'desktop-toggle',
        checked: false,
        disabled: true,
        onCheckedChange: () => {},
        'data-track-category': 'NOTIFICATIONS',
        'data-track-name': 'toggle_desktop_notifications',
        trackMetadata: null,
      }),
    );
    await click(control(h));
    expect(flush()).toHaveLength(0);
    expect(control(h).getAttribute('aria-checked')).toBe('false');
  });
});

describe('Activity "Unread" switch (ActivityListView)', () => {
  const unread = (Impl: 'old' | 'new') =>
    createElement(Controlled, {
      render: (checked, set) =>
        createElement(
          'label',
          { htmlFor: 'activity-unread-toggle' },
          createElement('span', null, 'Unread'),
          Impl === 'old'
            ? createElement(RadixLikeSwitch, {
                id: 'activity-unread-toggle',
                checked,
                onCheckedChange: set,
                'aria-label': 'Show unread only',
                'data-track-category': 'ACTIVITY',
                'data-track-name': 'UNREAD_FILTER_TOGGLE',
                'data-track-metadata': JSON.stringify({ filter_value: !checked }),
              })
            : createElement(Switch, {
                id: 'activity-unread-toggle',
                size: 'sm',
                checked,
                onCheckedChange: set,
                'aria-label': 'Show unread only',
                'data-track-category': 'ACTIVITY',
                'data-track-name': 'UNREAD_FILTER_TOGGLE',
                trackMetadata: { filter_value: !checked },
                'data-testid': 'activity-unread-toggle',
              }),
        ),
    });

  it('clicking the switch sends the same single event as the Radix button, each time', async () => {
    const run = async (impl: 'old' | 'new') => {
      const h = await mount(unread(impl));
      await click(control(h));
      await click(control(h));
      const out = flush();
      act(() => root?.unmount());
      h.remove();
      return out;
    };
    const old = await run('old');
    const now = await run('new');
    expect(old).toHaveLength(2);
    expect(now).toEqual(old);
    expect(now[0]).toMatchObject({
      category: 'ACTIVITY',
      name: 'UNREAD_FILTER_TOGGLE',
      label: 'Show unread only',
      payload: { filter_value: true },
    });
    expect(now[1]?.payload).toEqual({ filter_value: false });
  });

  it('clicking the row text (inside the label) toggles once and sends one event', async () => {
    const h = await mount(unread('new'));
    await click(h.querySelector('span') as Element);
    expect(h.querySelector('[data-testid="host"]')?.getAttribute('data-checked')).toBe('true');
    const out = flush();
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ name: 'UNREAD_FILTER_TOGGLE', payload: { filter_value: true } });
  });

  it('keeps the test id on the switch and is the small size', async () => {
    const h = await mount(unread('new'));
    const sw = h.querySelector('[data-testid="activity-unread-toggle"]') as HTMLElement;
    expect(sw.getAttribute('role')).toBe('switch');
    expect(sw.getAttribute('data-size')).toBe('sm');
  });
});

describe('Activity "Actionable" switch inside a tracked menu', () => {
  const menu = (Impl: 'old' | 'new') =>
    createElement(Controlled, {
      render: (checked, set) =>
        createElement(
          'div',
          { 'data-track-category': 'ACTIVITY', 'data-track-name': 'MOBILE_MENU' },
          createElement(
            'div',
            null,
            createElement('span', null, 'Actionable'),
            Impl === 'old'
              ? createElement(RadixLikeSwitch, {
                  checked,
                  onCheckedChange: set,
                  'data-track-category': 'ACTIVITY',
                  'data-track-name': 'ACTIONABLE_FILTER_TOGGLE',
                  'data-track-metadata': JSON.stringify({ filter_value: !checked }),
                })
              : createElement(Switch, {
                  checked,
                  onCheckedChange: set,
                  'data-track-category': 'ACTIVITY',
                  'data-track-name': 'ACTIONABLE_FILTER_TOGGLE',
                  trackMetadata: { filter_value: !checked },
                  'data-testid': 'activity-actionable-toggle',
                }),
          ),
        ),
    });

  it('sends exactly one event, its own, as the Radix button did', async () => {
    const run = async (impl: 'old' | 'new') => {
      const h = await mount(menu(impl));
      await click(control(h));
      const out = flush();
      act(() => root?.unmount());
      h.remove();
      return out;
    };
    const old = await run('old');
    const now = await run('new');
    expect(old).toHaveLength(1);
    expect(now).toHaveLength(1);
    expect(now).toEqual(old);
    expect(now[0]).toMatchObject({
      category: 'ACTIVITY',
      name: 'ACTIONABLE_FILTER_TOGGLE',
      payload: { filter_value: true },
    });
  });

  it('the menu row around the switch is not credited with the click', async () => {
    const h = await mount(menu('new'));
    await click(control(h));
    expect(flush().map(e => e.name)).toEqual(['ACTIONABLE_FILTER_TOGGLE']);
    expect(h.querySelector('[data-testid="activity-actionable-toggle"]')).not.toBeNull();
  });
});
