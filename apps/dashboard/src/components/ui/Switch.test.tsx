// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// The click tracker's imports read the build-time app version, which Vite defines and Vitest does not.
vi.hoisted(() => {
  (globalThis as { __APP_VERSION__?: string }).__APP_VERSION__ = 'test';
});

import { websocketService } from '../../services/clients/socketClient';
import { globalClickTracker } from '../../services/Analytics/globalClickTracker';
import { cn } from '../../utils/classNames';
import { Switch } from './Switch';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The Switch before the package rebuild, kept here as the reference. Every event check below runs the
 * same props through this and through the new Switch and compares what the tracker sent.
 */
interface LegacyProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: string;
  'aria-label'?: string;
  id?: string;
  disabled?: boolean;
  className?: string;
  'data-track-category'?: string;
  'data-track-name'?: string;
}
const LegacySwitch = ({
  checked,
  onCheckedChange,
  label,
  'aria-label': ariaLabel,
  id,
  disabled = false,
  className,
  'data-track-category': trackCategory,
  'data-track-name': trackName,
}: LegacyProps) =>
  createElement(
    'div',
    { className: cn('flex items-center', label ? 'gap-3' : '', className) },
    createElement(
      'button',
      {
        id,
        type: 'button',
        role: 'switch',
        'aria-checked': checked,
        'aria-label': ariaLabel,
        onClick: () => !disabled && onCheckedChange(!checked),
        disabled,
        'data-track-category': trackCategory ?? 'SWITCH',
        'data-track-name': trackName ?? id ?? ariaLabel ?? label ?? 'TOGGLE',
        'data-track-metadata': JSON.stringify({ toChecked: !checked }),
      },
      createElement('span'),
    ),
    label && createElement('label', { htmlFor: id }, label),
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

/** What identifies an event (the user, session and time differ per run). */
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

type AnyProps = Record<string, unknown>;

/** Mount a switch (old or new), click the switch or its label, and return the events sent. */
const events = async (
  Impl: unknown,
  props: AnyProps,
  how: 'switch' | 'label' = 'switch',
  wrap?: (n: ReactNode) => ReactNode,
) => {
  const node = createElement(Impl as never, {
    checked: false,
    onCheckedChange: () => {},
    ...props,
  });
  const h = await mount(wrap ? wrap(node) : node);
  await click(how === 'switch' ? control(h) : (h.querySelector('label') as Element));
  const out = emitted.map(shape);
  emitted.length = 0;
  return out;
};

const CASES: Array<[string, AnyProps]> = [
  ['an id and a label', { id: 'auto-save', label: 'Auto-save' }],
  ['only an aria-label', { 'aria-label': 'Use my instructions' }],
  ['id, aria-label and label', { id: 'x', 'aria-label': 'AL', label: 'L' }],
  ['nothing to name it by', {}],
  ['only a label', { label: 'Only label' }],
  [
    'the caller names the event',
    { 'data-track-category': 'DeskSettings', 'data-track-name': 'AiSyncToggleAutoDraft', id: 'q' },
  ],
  [
    'a caller data-track-metadata, which has always been ignored',
    { id: 'n', 'data-track-metadata': '{"userId":"u1"}' },
  ],
  [
    'a caller data-track-event, which has always been ignored',
    { id: 'e', 'data-track-event': 'Other' },
  ],
  ['an empty id (no event is sent)', { id: '' }],
];

describe('Switch events are the old Switch events', () => {
  for (const [name, props] of CASES) {
    it(`click: ${name}`, async () => {
      const before = await events(LegacySwitch, props);
      const after = await events(Switch, props);
      expect(before).toHaveLength(props.id === '' ? 0 : 1);
      expect(after).toEqual(before);
    });
  }

  it('click on a label that is tied to the switch: one event, the same as before', async () => {
    const props = { id: 'save', label: 'Auto-save' };
    const before = await events(LegacySwitch, props, 'label');
    const after = await events(Switch, props, 'label');
    expect(before).toHaveLength(1);
    expect(after).toEqual(before);
  });

  it('a disabled switch sends nothing, as before', async () => {
    const props = { id: 'd', label: 'Off', disabled: true };
    expect(await events(Switch, props)).toEqual(await events(LegacySwitch, props));
    expect(await events(Switch, props)).toEqual([]);
  });

  it('inside a tracked row it sends its own event only, as before', async () => {
    const row = (n: ReactNode) =>
      createElement('div', { 'data-track-category': 'CANVAS', 'data-track-name': 'ROW' }, n);
    const props = { id: 'only-bot', 'aria-label': 'Only bot' };
    const before = await events(LegacySwitch, props, 'switch', row);
    const after = await events(Switch, props, 'switch', row);
    expect(before).toHaveLength(1);
    expect(after).toEqual(before);
  });

  it('the label beside a switch in a tracked row is credited to the row, as before', async () => {
    const row = (n: ReactNode) =>
      createElement('div', { 'data-track-category': 'CANVAS', 'data-track-name': 'ROW' }, n);
    const props = { id: 'lab', label: 'Auto-save' };
    const before = await events(LegacySwitch, props, 'label', row);
    const after = await events(Switch, props, 'label', row);
    expect(after.map(e => e.name).sort()).toEqual(before.map(e => e.name).sort());
  });
});

describe('Switch trackMetadata', () => {
  it('sends { toChecked } when it is left out', async () => {
    const out = await events(Switch, { id: 'a' });
    expect(out[0]?.payload).toEqual({ toChecked: true });
  });

  it('sends exactly the given object, with no toChecked', async () => {
    const out = await events(Switch, { id: 'a', trackMetadata: { priority: 'P1' } });
    expect(out).toHaveLength(1);
    expect(out[0]?.payload).toEqual({ priority: 'P1' });
  });

  it('sends no payload at all for null', async () => {
    const out = await events(Switch, { id: 'a', trackMetadata: null });
    expect(out).toHaveLength(1);
    expect(out[0]?.hasPayloadKey).toBe(false);
  });
});

describe('Switch markup and state', () => {
  it('is a role=switch with the state, the aria-label and passed-through data and aria props', async () => {
    const h = await mount(
      createElement(Switch, {
        checked: true,
        onCheckedChange: () => {},
        'aria-label': 'Awakening',
        'aria-describedby': 'hint',
        'data-ph-capture-attribute-track-id': 'toggle_sla_priority',
        'data-track-category': 'X',
        'data-track-name': 'Y',
        'data-track-metadata': '{"a":1}',
      } as never),
    );
    const el = control(h);
    expect(el.getAttribute('aria-checked')).toBe('true');
    expect(el.getAttribute('aria-label')).toBe('Awakening');
    expect(el.getAttribute('aria-describedby')).toBe('hint');
    expect(el.getAttribute('data-ph-capture-attribute-track-id')).toBe('toggle_sla_priority');
    // Never a data-track-* attribute from the caller: the tracker would log a second event.
    expect(el.getAttribute('data-track-category')).toBeNull();
    expect(el.getAttribute('data-track-name')).toBeNull();
    expect(el.getAttribute('data-track-metadata')).toBeNull();
    expect(el.hasAttribute('data-track-managed')).toBe(true);
    expect(h.querySelector('input[type="checkbox"]')?.hasAttribute('data-track-managed')).toBe(
      true,
    );
  });

  it('calls onCheckedChange with the new state, from a click and from the label', async () => {
    const seen: boolean[] = [];
    const h = await mount(
      createElement(Switch, {
        checked: false,
        onCheckedChange: (v: boolean) => seen.push(v),
        id: 'lbl',
        label: 'Auto-save',
      }),
    );
    await click(control(h));
    await click(h.querySelector('label') as Element);
    expect(seen).toEqual([true, true]);
  });

  it('one click sends exactly one event, not a second from the hidden checkbox', async () => {
    const h = await mount(
      createElement(Switch, { checked: false, onCheckedChange: () => {}, id: 'one' }),
    );
    await click(control(h));
    expect(emitted).toHaveLength(1);
  });
});
