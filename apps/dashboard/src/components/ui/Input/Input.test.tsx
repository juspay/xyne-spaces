// @vitest-environment jsdom
import React, { act, createElement, createRef, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The click tracker's imports read the build-time app version, which Vite defines and Vitest does not.
vi.hoisted(() => {
  (globalThis as { __APP_VERSION__?: string }).__APP_VERSION__ = 'test';
});

import { globalClickTracker } from '../../../services/Analytics/globalClickTracker';
import { Button } from '../Button/Button';
import { Toggle } from '../Toggle';
import Input from './Input';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

const mount = (node: ReactNode): HTMLInputElement => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root?.render(node);
  });
  const el = host.querySelector('input');
  if (!el) throw new Error('no input rendered');
  return el;
};

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
  vi.restoreAllMocks();
});

const tracker = globalClickTracker as unknown as {
  parseTrackingData: (e: HTMLElement) => unknown;
  handleBlur: (e: FocusEvent) => void;
  trackEvent: (...args: unknown[]) => void;
};

describe('Input wrapper (the @xyne/ui Input, unchanged)', () => {
  it('passes the ref through to the <input>', () => {
    const ref = createRef<HTMLInputElement>();
    const el = mount(createElement(Input, { ref, defaultValue: 'x' }));
    expect(ref.current).toBe(el);
  });

  it("keeps today's 36px through size='lg'", () => {
    const el = mount(createElement(Input, { size: 'lg' }));
    expect(el.className.split(/\s+/)).toContain('h-9');
    expect(el.getAttribute('data-slot')).toBe('input');
  });

  it("lets a site's own classes win over the package's", () => {
    const el = mount(
      createElement(Input, {
        size: 'lg',
        className: 'h-10 rounded-none focus-visible:ring-0 bg-background',
      }),
    );
    const cls = el.className.split(/\s+/);
    expect(cls).toEqual(
      expect.arrayContaining(['h-10', 'rounded-none', 'focus-visible:ring-0', 'bg-background']),
    );
    expect(cls).not.toContain('h-9');
    expect(cls).not.toContain('rounded-lg');
    expect(cls).not.toContain('focus-visible:ring-2');
    expect(cls).not.toContain('bg-transparent');
  });

  it('puts data-track-* attributes on the <input>, where the tracker reads them', () => {
    const attrs = {
      'data-track-category': 'settings',
      'data-track-name': 'rename',
      'data-track-label': 'name',
    };
    const el = mount(createElement(Input, attrs));
    const plain = document.createElement('input');
    for (const [k, v] of Object.entries(attrs)) plain.setAttribute(k, v);
    expect(tracker.parseTrackingData(el)).not.toBeNull();
    expect(tracker.parseTrackingData(el)).toEqual(tracker.parseTrackingData(plain));
  });

  it('sends one BLUR event with the length for a tracked text input, and none for a password', () => {
    const spy = vi.spyOn(tracker, 'trackEvent').mockImplementation(() => {});
    const text = mount(
      createElement(Input, {
        'data-track-category': 'settings',
        'data-track-name': 'rename',
        defaultValue: 'hello',
      }),
    );
    tracker.handleBlur({ target: text } as unknown as FocusEvent);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[2]).toEqual({ input_length: 5, filled: true });

    act(() => root?.unmount());
    host?.remove();
    const pw = mount(
      createElement(Input, {
        type: 'password',
        'data-track-category': 'auth',
        'data-track-name': 'login',
        defaultValue: 'secret',
      }),
    );
    tracker.handleBlur({ target: pw } as unknown as FocusEvent);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('Input type="password": the show/hide button', () => {
  const button = (): HTMLButtonElement => {
    const b = host?.querySelector('button');
    if (!b) throw new Error('no button rendered');
    return b;
  };
  const press = (b: HTMLButtonElement): boolean => {
    let defaultPrevented = false;
    act(() => {
      const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      b.dispatchEvent(down);
      defaultPrevented = down.defaultPrevented;
      b.click();
    });
    return defaultPrevented;
  };

  it('flips the field between password and text and reports the state', () => {
    const ref = createRef<HTMLInputElement>();
    const el = mount(createElement(Input, { type: 'password', ref, defaultValue: 'secret' }));
    expect(ref.current).toBe(el);
    expect(el.type).toBe('password');
    expect(button().getAttribute('aria-label')).toBe('Show password');
    expect(button().getAttribute('aria-pressed')).toBe('false');
    expect(button().getAttribute('aria-controls')).toBe(el.id);

    press(button());
    expect(el.type).toBe('text');
    expect(button().getAttribute('aria-pressed')).toBe('true');
    expect(el.value).toBe('secret');

    press(button());
    expect(el.type).toBe('password');
    expect(button().getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps focus and the caret in the field on a pointer press', () => {
    const el = mount(createElement(Input, { type: 'password', defaultValue: 'secret' }));
    act(() => el.focus());
    el.setSelectionRange(2, 4);
    const prevented = press(button());
    expect(prevented).toBe(true);
    expect(document.activeElement).toBe(el);
    expect(el.type).toBe('text');
    expect([el.selectionStart, el.selectionEnd]).toEqual([2, 4]);
  });

  it('leaves focus on the button when toggled from the keyboard', () => {
    mount(createElement(Input, { type: 'password', defaultValue: 'secret' }));
    act(() => button().focus());
    act(() => button().click());
    expect(document.activeElement).toBe(button());
  });

  it('never submits the form it sits in', () => {
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    mount(
      createElement(
        'form',
        { onSubmit },
        createElement(Input, { type: 'password', defaultValue: 'secret' }),
      ),
    );
    press(button());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('turns a revealed password back into type="password" before its form submits', () => {
    let typeAtSubmit = '';
    const el = mount(
      createElement(
        'form',
        {
          onSubmit: (e: { preventDefault: () => void }) => {
            e.preventDefault();
            typeAtSubmit = (host?.querySelector('input') as HTMLInputElement).type;
          },
        },
        createElement(Input, { type: 'password', defaultValue: 'secret' }),
      ),
    );
    press(button());
    expect(el.type).toBe('text');
    act(() => {
      el.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(typeAtSubmit).toBe('password');
    expect(el.type).toBe('password');
    expect(button().getAttribute('aria-pressed')).toBe('false');
  });

  it('sends no BLUR event for a password, hidden or revealed', () => {
    const spy = vi.spyOn(tracker, 'trackEvent').mockImplementation(() => {});
    const el = mount(
      createElement(Input, {
        type: 'password',
        'data-track-category': 'auth',
        'data-track-name': 'login',
        defaultValue: 'secret',
      }),
    );
    tracker.handleBlur({ target: el } as unknown as FocusEvent);
    press(button());
    expect(el.type).toBe('text');
    tracker.handleBlur({ target: el } as unknown as FocusEvent);
    expect(spy).not.toHaveBeenCalled();
  });

  it('draws a plain field with revealable={false}', () => {
    const el = mount(createElement(Input, { type: 'password', revealable: false }));
    expect(host?.querySelector('button')).toBeNull();
    expect(el.getAttribute('data-slot')).toBe('input');
  });
});

// The analytics events of the two sites that drew their own eye, today versus the package eye. "Today" copies the
// sites' current markup (WebhookStepForm's AuthEditor, Preferences' change-password rows); "after" is the planned
// markup. Each row is what the global tracker hands to trackEvent: [category, name, label, metadata, trigger].
describe('Password eye: analytics events today versus the package eye', () => {
  type Row = [string, string, string | undefined, unknown, string];
  const record = (run: () => void): Row[] => {
    const rows: Row[] = [];
    vi.spyOn(tracker, 'trackEvent').mockImplementation((...args: unknown[]) => {
      const [data, trigger, extra] = args as [
        {
          eventCategory: string;
          eventName: string;
          eventLabel?: string;
          contextMetadata?: unknown;
        },
        string,
        unknown,
      ];
      rows.push([
        data.eventCategory,
        data.eventName,
        data.eventLabel,
        data.contextMetadata ?? extra,
        trigger,
      ]);
    });
    run();
    vi.restoreAllMocks();
    return rows;
  };
  const clickHandler = (globalClickTracker as unknown as { handleClick: (e: MouseEvent) => void })
    .handleClick;
  /** Click the eye twice (reveal, hide), blurring the field in each state, as a user would. */
  const session = (): void => {
    const input = host?.querySelector('input');
    const eye = Array.from(host?.querySelectorAll('button') ?? []).at(-1);
    if (!input || !eye) throw new Error('missing field or eye');
    for (let i = 0; i < 2; i++) {
      tracker.handleBlur({ target: input } as unknown as FocusEvent);
      const icon = eye.querySelector('svg') ?? eye;
      act(() => {
        clickHandler({ target: icon } as unknown as MouseEvent);
        eye.click();
      });
    }
    tracker.handleBlur({ target: input } as unknown as FocusEvent);
  };

  function WebhookToday(): React.ReactElement {
    const [showPassword, setShowPassword] = useState(false);
    return (
      <div className='flex items-center gap-2'>
        <div className='flex-1'>
          {/* revealable={false}: today's Input had no eye of its own. */}
          <Input
            size='lg'
            type={showPassword ? 'text' : 'password'}
            revealable={false}
            defaultValue='secret'
            autoComplete='off'
          />
        </div>
        <Toggle
          pressed={showPassword}
          onClick={() => setShowPassword(s => !s)}
          variant='outline'
          size='icon'
          label='Show password'
          track={{
            category: 'automation-builder',
            name: 'webhook-toggle-password-visibility',
            label: showPassword ? 'Hide password' : 'Show password',
          }}
          className='shrink-0'
        >
          <svg aria-hidden='true' />
        </Toggle>
      </div>
    );
  }
  const WebhookAfter = (): React.ReactElement => (
    <Input
      size='lg'
      type='password'
      defaultValue='secret'
      autoComplete='off'
      revealButtonProps={revealed => ({
        'data-track-category': 'automation-builder',
        'data-track-name': 'webhook-toggle-password-visibility',
        'data-track-label': revealed ? 'Hide password' : 'Show password',
      })}
    />
  );

  const PREFS = [
    ['CurrentPasswordInput', 'ToggleShowCurrentPassword', 'current password', 'Current password'],
    [
      'NewPasswordInput',
      'ToggleShowNewPassword',
      'new password',
      'New password (min 8 characters)',
    ],
    [
      'ConfirmPasswordInput',
      'ToggleShowConfirmPassword',
      'password confirmation',
      'Confirm new password',
    ],
  ] as const;
  function PrefsToday({ row }: { row: (typeof PREFS)[number] }): React.ReactElement {
    const [shown, setShown] = useState(false);
    return (
      <div className='relative'>
        <input
          type={shown ? 'text' : 'password'}
          placeholder={row[3]}
          defaultValue='secret'
          data-track-category='PREFERENCES'
          data-track-name={row[0]}
        />
        <Button
          variant='ghost'
          size='inline'
          type='button'
          aria-label={shown ? `Hide ${row[2]}` : `Show ${row[2]}`}
          onClick={() => setShown(!shown)}
          className='absolute right-3 top-1/2'
          data-track-category='PREFERENCES'
          data-track-name={row[1]}
        >
          <svg />
        </Button>
      </div>
    );
  }
  const PrefsAfter = ({ row }: { row: (typeof PREFS)[number] }): React.ReactElement => (
    <Input
      type='password'
      placeholder={row[3]}
      defaultValue='secret'
      data-track-category='PREFERENCES'
      data-track-name={row[0]}
      revealButtonProps={revealed => ({
        'data-track-category': 'PREFERENCES',
        'data-track-name': row[1],
        'data-track-label': revealed ? `Hide ${row[2]}` : `Show ${row[2]}`,
      })}
    />
  );

  it('Webhook: the same click events, label following the state', () => {
    mount(<WebhookToday />);
    const today = record(session);
    act(() => root?.unmount());
    host?.remove();
    mount(<WebhookAfter />);
    const after = record(session);
    const clicks: Row[] = [
      [
        'automation-builder',
        'webhook-toggle-password-visibility',
        'Show password',
        undefined,
        'CLICK',
      ],
      [
        'automation-builder',
        'webhook-toggle-password-visibility',
        'Hide password',
        undefined,
        'CLICK',
      ],
    ];
    expect(today).toEqual(clicks);
    expect(after).toEqual(clicks);
  });

  for (const row of PREFS) {
    it(`Preferences ${row[1]}: the same click events; a revealed field no longer sends its length on blur`, () => {
      mount(<PrefsToday row={row} />);
      const today = record(session);
      act(() => root?.unmount());
      host?.remove();
      mount(<PrefsAfter row={row} />);
      const after = record(session);
      const clicks: Row[] = [
        ['PREFERENCES', row[1], `Show ${row[2]}`, undefined, 'CLICK'],
        ['PREFERENCES', row[1], `Hide ${row[2]}`, undefined, 'CLICK'],
      ];
      // Today: blur hidden (nothing), click, blur revealed (the length, sent as INPUT_CHANGE), click, blur hidden
      // (nothing). After: the clicks only, since a password never sends its length now, revealed or not.
      expect(today).toEqual([
        clicks[0],
        ['PREFERENCES', row[0], row[3], { input_length: 6, filled: true }, 'INPUT_CHANGE'],
        clicks[1],
      ]);
      expect(after).toEqual(clicks);
    });
  }
});
