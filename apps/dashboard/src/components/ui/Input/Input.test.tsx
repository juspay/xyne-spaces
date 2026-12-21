// @vitest-environment jsdom
import { act, createElement, createRef, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The click tracker's imports read the build-time app version, which Vite defines and Vitest does not.
vi.hoisted(() => {
  (globalThis as { __APP_VERSION__?: string }).__APP_VERSION__ = 'test';
});

import { globalClickTracker } from '../../../services/Analytics/globalClickTracker';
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
