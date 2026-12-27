// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Button, buttonVariants } from './Button';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

const mount = async (node: unknown): Promise<HTMLButtonElement> => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root?.render(node as never);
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

const has = (el: Element, ...classes: string[]): boolean =>
  classes.every(c => el.classList.contains(c));

describe('Button takes the package size names as they are', () => {
  it.each([
    ['xs', 'h-6'],
    ['sm', 'h-7'],
    ['default', 'h-8'],
    ['lg', 'h-9'],
    ['xl', 'h-10'],
    ['icon-xs', 'size-6'],
    ['icon-sm', 'size-7'],
    ['icon', 'size-8'],
    ['icon-lg', 'size-9'],
    ['icon-xl', 'size-10'],
  ] as const)('size %s renders %s', async (size, cls) => {
    const el = await mount(createElement(Button, { size, 'aria-label': 'x' } as never, 'Go'));
    expect(has(el, cls)).toBe(true);
  });

  it('with no size is the package default, 32px', async () => {
    const el = await mount(createElement(Button, null, 'Go'));
    expect(has(el, 'h-8')).toBe(true);
  });

  it('inline carries no height or padding, and follows its context text', async () => {
    const el = await mount(createElement(Button, { size: 'inline' }, 'Go'));
    expect(
      has(el, 'h-auto', 'p-0', 'justify-start', 'text-[length:inherit]', 'font-[inherit]'),
    ).toBe(true);
    expect(el.classList.contains('h-8')).toBe(false);
    expect(el.classList.contains('px-2.5')).toBe(false);
  });

  it('lets a call-site className override the package class', async () => {
    const el = await mount(createElement(Button, { size: 'sm', className: 'h-5' }, 'Go'));
    expect(has(el, 'h-5')).toBe(true);
    expect(el.classList.contains('h-7')).toBe(false);
  });

  it('lets a call-site colour override a variant colour', async () => {
    const el = await mount(
      createElement(
        Button,
        { variant: 'secondary', className: 'bg-foreground text-background hover:bg-foreground/90' },
        'Go',
      ),
    );
    expect(has(el, 'bg-foreground', 'text-background', 'hover:bg-foreground/90')).toBe(true);
    expect(el.classList.contains('bg-secondary')).toBe(false);
  });
});

describe('Button variants are the package ones', () => {
  it('destructive is the soft tint', async () => {
    const el = await mount(createElement(Button, { variant: 'destructive' }, 'Delete'));
    expect(has(el, 'bg-destructive/10', 'text-destructive')).toBe(true);
    expect(el.classList.contains('bg-destructive')).toBe(false);
  });

  it('buttonVariants takes the package size names for non-button elements', () => {
    const cls = buttonVariants({ variant: 'ghost', size: 'sm' }).split(/\s+/);
    expect(cls).toContain('h-7');
    expect(buttonVariants({ size: 'inline' }).split(/\s+/)).toContain('h-auto');
  });
});

describe('Button logic', () => {
  it('keeps the native default type (submit) so existing forms still submit', async () => {
    const el = await mount(createElement(Button, null, 'Go'));
    expect(el.getAttribute('type')).toBe('submit');
  });

  it('an explicit type wins', async () => {
    const el = await mount(createElement(Button, { type: 'button' }, 'Go'));
    expect(el.getAttribute('type')).toBe('button');
  });

  it('surfaces trackId and trackProps as PostHog capture attributes', async () => {
    const el = await mount(
      createElement(Button, { trackId: 'send_message', trackProps: { channel: 'a', n: 2 } }, 'Go'),
    );
    expect(el.getAttribute('data-ph-capture-attribute-track-id')).toBe('send_message');
    expect(el.getAttribute('data-ph-capture-attribute-channel')).toBe('a');
    expect(el.getAttribute('data-ph-capture-attribute-n')).toBe('2');
  });

  it('is disabled and shows a spinner while loading', async () => {
    const el = await mount(createElement(Button, { loading: true }, 'Save'));
    expect(el.disabled).toBe(true);
    expect(el.querySelector('svg.animate-spin')).not.toBeNull();
  });

  it('trackAction shows a spinner while pending and blocks a second click', async () => {
    let resolve: () => void = () => undefined;
    const action = vi.fn(
      () =>
        new Promise<void>(r => {
          resolve = r;
        }),
    );
    const el = await mount(createElement(Button, { trackAction: action }, 'Save'));
    act(() => {
      el.click();
    });
    expect(el.disabled).toBe(true);
    expect(el.querySelector('svg.animate-spin')).not.toBeNull();
    act(() => {
      el.click();
    });
    expect(action).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolve();
      await Promise.resolve();
    });
    expect(el.disabled).toBe(false);
  });

  it('runs onClick, and not when disabled', async () => {
    const onClick = vi.fn();
    const el = await mount(createElement(Button, { onClick }, 'Go'));
    act(() => {
      el.click();
    });
    expect(onClick).toHaveBeenCalledTimes(1);
    act(() => root?.unmount());
    host?.remove();
    const off = await mount(createElement(Button, { onClick, disabled: true }, 'Go'));
    act(() => {
      off.click();
    });
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('names an icon button from its title', async () => {
    const el = await mount(createElement(Button, { size: 'icon-lg', title: 'Close' }, 'x'));
    expect(el.getAttribute('aria-label')).toBe('Close');
  });

  it('asChild makes the child element the button', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(
        createElement(
          Button,
          { asChild: true, variant: 'outline' } as never,
          createElement('a', { href: '/x' }, 'Link'),
        ) as never,
      );
    });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    const a = host.querySelector('a');
    expect(a).not.toBeNull();
    expect(host.querySelector('button')).toBeNull();
    expect(a?.getAttribute('data-slot')).toBe('button');
    expect(a?.textContent).toBe('Link');
  });
});
