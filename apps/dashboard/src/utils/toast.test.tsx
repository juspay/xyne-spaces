// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider, toast as manager, useToastManager } from '@xyne/ui/components/toast';
import { TOAST_TIMEOUT, toast } from './toast';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Seen = { id: string; type: string | undefined; title: unknown; ending: boolean }[];
type Click = (event: never) => void;
let seen: Seen = [];
let clicks: Record<string, Click | undefined> = {};

// Mounts the provider the dashboard mounts, so the real Base UI store (timers, merging an
// existing id) is what these calls run against.
function Probe(): null {
  const { toasts } = useToastManager();
  seen = toasts.map(t => ({
    id: t.id,
    type: t.type,
    title: t.title,
    ending: t.transitionStatus === 'ending',
  }));
  clicks = Object.fromEntries(toasts.map(t => [t.id, t.actionProps?.onClick as Click | undefined]));
  return null;
}

let root: Root;
let container: HTMLElement;

// A closed toast stays in the list as `ending` until its exit animation finishes, which
// needs a rendered toast; "open" means not closed.
const ids = (): string[] => seen.filter(t => !t.ending).map(t => t.id);
const advance = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
const run = async (fn: () => void): Promise<void> => {
  await act(async () => {
    fn();
    await Promise.resolve();
  });
};

beforeEach(async () => {
  vi.useFakeTimers();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    await Promise.resolve();
    root.render(
      createElement(
        ToastProvider,
        { toastManager: manager, timeout: TOAST_TIMEOUT },
        createElement(Probe),
      ),
    );
  });
});

afterEach(async () => {
  await run(() => manager.close());
  await advance(1000);
  await act(async () => {
    await Promise.resolve();
    root.unmount();
  });
  container.remove();
  vi.useRealTimers();
});

describe('toast adapter', () => {
  it('closes a toast after the shared default timeout', async () => {
    await run(() => toast.success('Saved'));
    expect(ids()).toHaveLength(1);
    await advance(TOAST_TIMEOUT - 1);
    expect(ids()).toHaveLength(1);
    await advance(2);
    await advance(1000);
    expect(ids()).toHaveLength(0);
  });

  it('a success that replaces a loading toast with the same id closes after the default timeout', async () => {
    await run(() => toast.loading('Working…', { id: 'job' }));
    await advance(60_000);
    expect(seen[0]?.type).toBe('loading');
    expect(ids()).toEqual(['job']);
    await run(() => toast.success('Done', { id: 'job' }));
    expect(ids()).toEqual(['job']);
    expect(seen[0]?.type).toBe('success');
    await advance(TOAST_TIMEOUT + 1000);
    expect(ids()).toHaveLength(0);
  });

  it('a message that replaces a loading toast switches type and closes at its own duration', async () => {
    await run(() => toast.loading('Forwarding…', { id: 'fwd' }));
    await run(() => toast.message('Still forwarding…', { id: 'fwd', duration: 5000 }));
    expect(seen[0]?.type).toBe('default');
    await advance(4999);
    expect(ids()).toEqual(['fwd']);
    await advance(1000);
    expect(ids()).toHaveLength(0);
  });

  it('Infinity and 0 never close on their own', async () => {
    await run(() => toast.error('Stays', { id: 'a', duration: Infinity }));
    await run(() => toast.error('Stays too', { id: 'b', duration: 0 }));
    await advance(10 * 60_000);
    expect(ids().sort()).toEqual(['a', 'b']);
  });

  it('returns the id as a string, whatever id the caller passes', async () => {
    let returned: unknown;
    await run(() => {
      returned = toast.info('x', { id: 7 });
    });
    expect(returned).toBe('7');
  });
});

describe('onDismiss and onAutoClose', () => {
  it('onAutoClose fires when the timer closes the toast', async () => {
    const onDismiss = vi.fn();
    const onAutoClose = vi.fn();
    await run(() => toast.info('Timed', { id: 't', onDismiss, onAutoClose }));
    await advance(TOAST_TIMEOUT + 10);
    expect(onAutoClose).toHaveBeenCalledTimes(1);
    expect(onAutoClose).toHaveBeenCalledWith({ id: 't' });
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it('onDismiss fires for dismiss(id)', async () => {
    const onDismiss = vi.fn();
    const onAutoClose = vi.fn();
    await run(() => toast.info('Closed', { id: 'd', onDismiss, onAutoClose }));
    await run(() => toast.dismiss('d'));
    await advance(10);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onAutoClose).not.toHaveBeenCalled();
  });

  it('onDismiss fires for every toast when dismiss() has no id', async () => {
    const first = { onDismiss: vi.fn(), onAutoClose: vi.fn() };
    const second = { onDismiss: vi.fn(), onAutoClose: vi.fn() };
    await run(() => {
      toast.info('One', { id: 'one', ...first });
      toast.info('Two', { id: 'two', ...second });
    });
    await run(() => toast.dismiss());
    await advance(10);
    for (const handlers of [first, second]) {
      expect(handlers.onDismiss).toHaveBeenCalledTimes(1);
      expect(handlers.onAutoClose).not.toHaveBeenCalled();
    }
  });

  it('an action click closes the toast and counts as a dismissal', async () => {
    const onDismiss = vi.fn();
    const onAutoClose = vi.fn();
    const onClick = vi.fn();
    await run(() =>
      toast.info('Act', { id: 'act', action: { label: 'Go', onClick }, onDismiss, onAutoClose }),
    );
    // Call the stored action's onClick as the rendered button would.
    await run(() => clicks['act']?.({ defaultPrevented: false } as never));
    await advance(10);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onAutoClose).not.toHaveBeenCalled();
    expect(ids()).toHaveLength(0);
  });

  it('an action click that calls preventDefault keeps the toast open', async () => {
    const onClick = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    await run(() =>
      toast.info('Keep', { id: 'keep', duration: Infinity, action: { label: 'Go', onClick } }),
    );
    const event = {
      defaultPrevented: false,
      preventDefault(): void {
        this.defaultPrevented = true;
      },
    };
    await run(() => clicks['keep']?.(event as never));
    await advance(1000);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(ids()).toEqual(['keep']);
  });
});
