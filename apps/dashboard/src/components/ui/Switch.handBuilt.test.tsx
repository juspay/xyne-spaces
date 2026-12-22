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
import { BehaviourToggle } from '../../routes/AIScreen/library/agents/detail/behaviour/BehaviourRows';
import { DetailToggle } from '../Tickets/TicketDetails/DetailSection';
import { ToggleGlyph } from '../BarCustomize/ToggleGlyph';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The hand-built switches (behaviour rows, skill header, dashboard share, SLA priorities) moved onto
 * ui/Switch, and the Exact time row and the bar menus keep their own button with a picture of a switch.
 * Each hand-built switch was a `<button role="switch">` carrying `data-track-*` props, which is what the
 * tracker read. The reference below is that markup, so each check compares the events the old markup
 * produced with the events the new switch produces, for the same props.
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
  'data-ph-capture-attribute-track-id'?: string;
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

const oneEvent = async (node: ReactNode, pick: (h: HTMLElement) => Element = h => control(h)) => {
  const h = await mount(node);
  await click(pick(h));
  const out = flush();
  act(() => root?.unmount());
  h.remove();
  root = undefined;
  host = undefined;
  return out;
};

describe('BehaviourToggle (agent behaviour, awakening and memory rows)', () => {
  const props = {
    checked: false,
    editable: true,
    label: 'Shadow mode',
    trackName: 'Agent detail v2: toggle awakening shadow',
    onChange: () => {},
  };

  it('sends the same single event as the hand-built button: its category, name, aria-label, no payload', async () => {
    const old = await oneEvent(
      createElement(Controlled, {
        render: (checked, set) =>
          createElement(RadixLikeSwitch, {
            checked,
            onCheckedChange: set,
            'aria-label': props.label,
            'data-track-category': 'Claw Agents',
            'data-track-name': props.trackName,
          }),
      }),
    );
    const now = await oneEvent(createElement(BehaviourToggle, props));
    expect(old).toHaveLength(1);
    expect(now).toEqual(old);
    expect(now[0]).toMatchObject({
      category: 'Claw Agents',
      name: props.trackName,
      label: 'Shadow mode',
    });
    expect(now[0]?.hasPayloadKey).toBe(false);
  });

  it('calls onChange with the new state', async () => {
    const seen: boolean[] = [];
    await oneEvent(
      createElement(BehaviourToggle, { ...props, onChange: (n: boolean) => seen.push(n) }),
    );
    expect(seen).toEqual([true]);
  });

  it('shows On or Off as text, and no switch, when it is not editable', async () => {
    const on = await mount(
      createElement(BehaviourToggle, { ...props, editable: false, checked: true }),
    );
    expect(on.textContent).toBe('On');
    expect(on.querySelector('[role="switch"]')).toBeNull();
    act(() => root?.unmount());
    on.remove();
    const off = await mount(createElement(BehaviourToggle, { ...props, editable: false }));
    expect(off.textContent).toBe('Off');
    expect(off.querySelector('[role="switch"]')).toBeNull();
    expect(flush()).toHaveLength(0);
  });

  it('a disabled one sends nothing and does not call onChange', async () => {
    const seen: boolean[] = [];
    const out = await oneEvent(
      createElement(BehaviourToggle, {
        ...props,
        disabled: true,
        onChange: (n: boolean) => seen.push(n),
      }),
    );
    expect(out).toHaveLength(0);
    expect(seen).toHaveLength(0);
  });
});

describe('Skill detail switch (ClawSkillDetailV2)', () => {
  const skill = (Impl: 'old' | 'new') =>
    createElement(Controlled, {
      render: (checked, set) => {
        const common = {
          checked,
          'aria-label': checked ? 'Disable skill' : 'Enable skill',
          'data-track-category': 'Claw Agents',
          'data-track-name': 'Skill detail v2: toggle enabled',
        };
        return Impl === 'old'
          ? createElement(RadixLikeSwitch, { ...common, onCheckedChange: set })
          : createElement(Switch, { ...common, onCheckedChange: set, trackMetadata: null });
      },
    });

  it('sends the same events as the button, and its label follows the state at the click', async () => {
    const run = async (impl: 'old' | 'new') => {
      const h = await mount(skill(impl));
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
    expect(now.map(e => e.label)).toEqual(['Enable skill', 'Disable skill']);
  });
});

describe('Dashboard share switch (DashboardShareModal)', () => {
  it('sends the same single event as the button and calls the toggle handler once', async () => {
    let calls = 0;
    const build = (Impl: 'old' | 'new') =>
      createElement(Controlled, {
        render: (checked, set) => {
          const common = {
            checked,
            'aria-label': 'Make visible to workspace',
            'data-track-category': 'DYNAMIC_DASHBOARD',
            'data-track-name': 'Toggle_Visibility',
          };
          return Impl === 'old'
            ? createElement(RadixLikeSwitch, {
                ...common,
                onCheckedChange: () => {
                  calls += 1;
                  set(!checked);
                },
              })
            : createElement(Switch, {
                ...common,
                onCheckedChange: () => {
                  calls += 1;
                  set(!checked);
                },
                trackMetadata: null,
              });
        },
      });
    const old = await oneEvent(build('old'));
    const now = await oneEvent(build('new'));
    expect(now).toEqual(old);
    expect(now).toHaveLength(1);
    expect(now[0]).toMatchObject({
      category: 'DYNAMIC_DASHBOARD',
      name: 'Toggle_Visibility',
      label: 'Make visible to workspace',
    });
    expect(calls).toBe(2);
  });

  it("a switch that is not the owner's is disabled: no event, no call", async () => {
    let calls = 0;
    const out = await oneEvent(
      createElement(Switch, {
        checked: false,
        disabled: true,
        onCheckedChange: () => {
          calls += 1;
        },
        'aria-label': 'Make visible to workspace',
        'data-track-category': 'DYNAMIC_DASHBOARD',
        'data-track-name': 'Toggle_Visibility',
        trackMetadata: null,
      }),
    );
    expect(out).toHaveLength(0);
    expect(calls).toBe(0);
  });
});

describe('SLA priority switch (SlaSettings)', () => {
  const sla = (Impl: 'old' | 'new', priority: string) =>
    createElement(Controlled, {
      render: (checked, set) => {
        const common = {
          checked,
          'aria-label': `${priority} SLA`,
          'data-track-category': 'BOARD_SLA_SETTINGS',
          'data-track-name': 'TOGGLE_SLA_PRIORITY',
          'data-ph-capture-attribute-track-id': 'toggle_sla_priority',
        };
        return Impl === 'old'
          ? createElement(RadixLikeSwitch, {
              ...common,
              onCheckedChange: set,
              'data-track-metadata': JSON.stringify({ priority }),
            })
          : createElement(Switch, { ...common, onCheckedChange: set, trackMetadata: { priority } });
      },
    });

  for (const priority of ['P0', 'P3']) {
    it(`${priority}: sends the same single event as the button, with its own { priority } and no toChecked`, async () => {
      const old = await oneEvent(sla('old', priority));
      const now = await oneEvent(sla('new', priority));
      expect(old).toHaveLength(1);
      expect(now).toEqual(old);
      expect(now[0]?.payload).toEqual({ priority });
    });
  }

  it('keeps the PostHog capture attribute on the switch, and no data-track-* on the page', async () => {
    const h = await mount(sla('new', 'P1'));
    const sw = control(h);
    expect(sw.getAttribute('data-ph-capture-attribute-track-id')).toBe('toggle_sla_priority');
    expect(
      sw.getAttributeNames().some(n => n.startsWith('data-track-') && n !== 'data-track-managed'),
    ).toBe(false);
  });
});

describe('Exact time (DetailToggle): the row stays the control', () => {
  const mountToggle = (checked: boolean) =>
    createElement(Controlled, {
      render: (_c, set) =>
        createElement(DetailToggle, { checked, onChange: set, label: 'Exact time' }),
    });

  it("sends one event, the row's own, whether the label or the picture is clicked", async () => {
    const h = await mount(mountToggle(false));
    await click(h.querySelector('span.whitespace-nowrap') as Element);
    await click(h.querySelector('[data-size="sm"]') as Element);
    const out = flush();
    expect(out).toHaveLength(2);
    for (const e of out) {
      expect(e).toMatchObject({
        category: 'Tickets',
        name: 'ToggleDetailOption',
        payload: { option: 'Exact time' },
      });
    }
  });

  it('is one switch for assistive tech: the button, with a picture inside that has no role', async () => {
    const h = await mount(mountToggle(true));
    expect(h.querySelectorAll('[role="switch"]')).toHaveLength(1);
    const glyph = h.querySelector('[data-size="sm"]') as HTMLElement;
    expect(glyph.getAttribute('aria-hidden')).toBe('true');
    expect(glyph.getAttribute('role')).toBeNull();
    expect(glyph.hasAttribute('data-checked')).toBe(true);
  });
});

describe('ToggleGlyph', () => {
  it('draws both sizes and both states as data attributes, with no role or input', async () => {
    const h = await mount(
      createElement(
        'div',
        null,
        createElement(ToggleGlyph, { checked: true }),
        createElement(ToggleGlyph, { checked: false, size: 'sm' }),
      ),
    );
    const [a, b] = Array.from(h.querySelectorAll<HTMLElement>('span[aria-hidden="true"]'));
    expect(a?.getAttribute('data-size')).toBe('default');
    expect(a?.hasAttribute('data-checked')).toBe(true);
    expect(a?.hasAttribute('data-unchecked')).toBe(false);
    expect(b?.getAttribute('data-size')).toBe('sm');
    expect(b?.hasAttribute('data-unchecked')).toBe(true);
    expect(h.querySelector('input,[role]')).toBeNull();
  });
});
