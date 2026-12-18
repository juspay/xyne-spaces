import { beforeEach, describe, expect, it, jest } from '@jest/globals';

type Listener = (event: { id: string; type: string; reason?: string }) => void;

const mockNative = {
  show: jest.fn(),
  update: jest.fn(),
  hide: jest.fn(),
  hideAll: jest.fn(),
  setInsets: jest.fn(),
  listener: null as Listener | null,
};
const mockHaptic = jest.fn();

jest.mock('@/modules/xyne-toast', () => ({
  XyneToast: {
    show: (payload: unknown) => mockNative.show(payload),
    update: (payload: unknown) => mockNative.update(payload),
    hide: (id: string) => mockNative.hide(id),
    hideAll: () => mockNative.hideAll(),
    setInsets: (top: number, bottom: number) => mockNative.setInsets(top, bottom),
    addListener: (_name: string, listener: Listener) => {
      mockNative.listener = listener;
      return { remove: () => undefined };
    },
  },
}));
jest.mock('uniwind', () => ({
  useCSSVariable: () => '#abcdef',
  useUniwind: () => ({ theme: 'light' }),
}));
jest.mock('@/src/utils/haptics', () => ({
  triggerHaptic: (scenario: string) => mockHaptic(scenario),
}));

import { toast } from '@/src/ui/toast';
import { escapeToastMarkup, parseToastMarkup } from '@/src/ui/toast/markup';
import { buildToastPayload } from '@/src/ui/toast/toast';

function emit(id: string, type: string, reason?: string): void {
  mockNative.listener?.(reason ? { id, type, reason } : { id, type });
}

function lastShown(): Record<string, unknown> {
  return mockNative.show.mock.calls.at(-1)?.[0] as Record<string, unknown>;
}

beforeEach(() => {
  mockNative.show.mockClear();
  mockNative.update.mockClear();
  mockNative.hide.mockClear();
  mockHaptic.mockClear();
  toast.hideAll();
});

describe('parseToastMarkup', () => {
  it('reads bold ranges out of the text', () => {
    expect(parseToastMarkup('Pin up to **10 chats** with **Premium**.')).toEqual({
      text: 'Pin up to 10 chats with Premium.',
      bold: [10, 18, 24, 31],
    });
  });

  it('leaves an unclosed marker and escaped asterisks as written', () => {
    expect(parseToastMarkup('2 \\* 3 is **six')).toEqual({ text: '2 * 3 is **six', bold: [] });
  });

  it('keeps escaped user text literal, a trailing backslash included', () => {
    expect(
      parseToastMarkup(`**${escapeToastMarkup('a\\')}** and **${escapeToastMarkup('*b*')}**`),
    ).toEqual({
      text: 'a\\ and *b*',
      bold: [0, 2, 7, 10],
    });
  });
});

describe('buildToastPayload', () => {
  it('needs a title or a description', () => {
    expect(buildToastPayload('a', { title: '  ' })).toBeNull();
  });

  it('picks the duration from what the toast holds', () => {
    expect(buildToastPayload('a', { title: 'Copied' })?.duration).toBe(2750);
    expect(buildToastPayload('a', { title: 'Deleted', action: { label: 'Undo' } })?.duration).toBe(
      5000,
    );
    expect(buildToastPayload('a', { title: 'Uploading', tone: 'loading' })?.duration).toBe(-1);
    expect(buildToastPayload('a', { title: 'Copied', duration: 'short' })?.duration).toBe(1500);
    expect(buildToastPayload('a', { title: 'Stay', duration: 'persistent' })?.duration).toBe(-1);
  });

  it('takes away every way to dismiss it when not dismissible', () => {
    const payload = buildToastPayload('a', {
      title: 'Locked',
      dismissible: false,
      closeButton: true,
      dismissOnPress: true,
    });
    expect(payload).toMatchObject({
      swipeToDismiss: false,
      closeButton: false,
      dismissOnPress: false,
      pressable: false,
    });
  });

  it('shows the tone icon unless told otherwise', () => {
    expect(buildToastPayload('a', { title: 'Saved', tone: 'success' })?.icon).toMatchObject({
      kind: 'vector',
    });
    expect(
      buildToastPayload('a', { title: 'Saved', tone: 'success', icon: null })?.icon,
    ).toBeUndefined();
    expect(buildToastPayload('a', { title: 'Wait', tone: 'loading' })?.icon).toEqual({
      kind: 'spinner',
    });
  });

  it('is pressable once it has a press handler', () => {
    expect(buildToastPayload('a', { title: 'Open', onPress: () => undefined })?.pressable).toBe(
      true,
    );
  });
});

describe('toast', () => {
  it('routes native events to the toast that raised them', () => {
    const onAction = jest.fn();
    const onDismiss = jest.fn();
    const handle = toast.show({
      id: 'premium',
      title: 'Premium required',
      action: { label: 'Unlock', onPress: onAction },
      onDismiss,
    });

    emit('premium', 'show');
    emit('premium', 'action');
    expect(onAction).toHaveBeenCalledWith(handle);
    expect(handle.isVisible).toBe(true);

    emit('premium', 'dismiss', 'action');
    expect(onDismiss).toHaveBeenCalledWith('action', handle);
    expect(handle.isVisible).toBe(false);
  });

  it('is visible only once native has shown it, and can be changed on its way in', () => {
    const handle = toast.show({ title: 'Saving' });
    expect(handle.isVisible).toBe(false);

    handle.update({ title: 'Saved' });
    expect(mockNative.update).toHaveBeenCalledTimes(1);

    emit(handle.id, 'show');
    expect(handle.isVisible).toBe(true);
  });

  it('lets go of a toast native could not show', () => {
    const onDismiss = jest.fn();
    const handle = toast.show({ title: 'Nowhere to go', onDismiss });
    emit(handle.id, 'dismiss', 'failed');

    expect(onDismiss).toHaveBeenCalledWith('failed', handle);
    expect(handle.isVisible).toBe(false);
    handle.hide();
    expect(mockNative.hide).not.toHaveBeenCalled();
  });

  it('stays visible when shown again in place', () => {
    const handle = toast.show({ id: 'sync', title: 'Syncing' });
    emit('sync', 'show');
    toast.show({ id: 'sync', title: 'Still syncing' });
    expect(handle.isVisible).toBe(true);
  });

  it('does nothing to a toast once it has gone', () => {
    const handle = toast.show({ title: 'Gone soon' });
    emit(handle.id, 'dismiss', 'timeout');
    handle.update({ title: 'Too late' });
    handle.hide();
    expect(mockNative.update).not.toHaveBeenCalled();
    expect(mockNative.hide).not.toHaveBeenCalled();
  });

  it('keeps what an update leaves out', () => {
    const handle = toast.show({ title: 'Uploading', description: 'photo.jpg', tone: 'loading' });
    handle.update({ title: 'Uploaded', tone: 'success' });
    expect(mockNative.update.mock.calls.at(-1)?.[0]).toMatchObject({
      title: 'Uploaded',
      description: 'photo.jpg',
      icon: { kind: 'vector' },
    });
    expect(mockHaptic).toHaveBeenCalledWith('success');
  });

  it('plays the tone haptic on show, and not again for the same tone', () => {
    toast.error({ id: 'net', title: 'Offline' });
    toast.error({ id: 'net', title: 'Still offline' });
    expect(mockHaptic).toHaveBeenCalledTimes(1);
    expect(mockHaptic).toHaveBeenCalledWith('error');
    toast.show({ title: 'Quiet', tone: 'error', haptic: false });
    expect(mockHaptic).toHaveBeenCalledTimes(1);
  });

  it('follows a promise from loading to its outcome', async () => {
    let resolve: (value: string) => void = () => undefined;
    const work = new Promise<string>(next => {
      resolve = next;
    });
    const result = toast.promise(work, {
      loading: 'Exporting…',
      success: name => ({ title: 'Exported', description: name }),
      error: 'Export failed',
    });

    expect(lastShown()).toMatchObject({ title: 'Exporting…', duration: -1, swipeToDismiss: false });
    resolve('report.pdf');
    await result;
    await Promise.resolve();

    expect(mockNative.update.mock.calls.at(-1)?.[0]).toMatchObject({
      title: 'Exported',
      description: 'report.pdf',
      duration: 2750,
      swipeToDismiss: true,
    });
  });

  it('does not bring back a promise toast the user dismissed', async () => {
    const result = toast.promise(Promise.resolve(1), {
      loading: 'Working',
      success: 'Done',
      error: 'Failed',
    });
    emit(lastShown()['id'] as string, 'dismiss', 'swipe');
    await result;
    await Promise.resolve();
    expect(mockNative.update).not.toHaveBeenCalled();
  });
});
