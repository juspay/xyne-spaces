/**
 * A call answered from the lock screen shows over it, so the call screen's people, link, chat
 * and admit actions ask for an unlock first (unlockForCallAction). The action may go ahead only
 * when the native side says the phone is, or now is, unlocked: a cancel or an error keeps it shut.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

type Module = typeof import('@/src/modules/CallNotificationDataModule').default;

function load(
  os: 'android' | 'ios',
  unlock?: () => Promise<boolean>,
  release?: () => void,
): Module {
  jest.resetModules();
  jest.doMock('react-native', () => ({
    Platform: { OS: os },
    NativeModules: {
      CallNotificationDataModule: {
        ...(unlock ? { unlockForCallAction: unlock } : {}),
        ...(release ? { releaseLockScreenCover: release } : {}),
      },
    },
  }));
  return (
    require('@/src/modules/CallNotificationDataModule') as {
      default: Module;
    }
  ).default;
}

beforeEach(() => {
  jest.resetModules();
});

describe('unlockForCallAction', () => {
  it('lets the action go ahead when the native side says unlocked', async () => {
    const unlock = jest.fn(async () => true);
    await expect(load('android', unlock).unlockForCallAction()).resolves.toBe(true);
    expect(unlock).toHaveBeenCalledTimes(1);
  });

  it('keeps it shut when the user cancels the unlock', async () => {
    await expect(load('android', async () => false).unlockForCallAction()).resolves.toBe(false);
  });

  it('keeps it shut when the native call fails', async () => {
    const failing = async (): Promise<boolean> => {
      throw new Error('no activity');
    };
    await expect(load('android', failing).unlockForCallAction()).resolves.toBe(false);
  });

  it('never asks on iPhone, whose own call screen guards a locked phone', async () => {
    const unlock = jest.fn(async () => false);
    await expect(load('ios', unlock).unlockForCallAction()).resolves.toBe(true);
    expect(unlock).not.toHaveBeenCalled();
  });
});

describe('releaseLockScreenCover', () => {
  it('asks the native side to take the cover down on Android', () => {
    const release = jest.fn();
    load('android', undefined, release).releaseLockScreenCover();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('does nothing on iPhone, and never throws', () => {
    const release = jest.fn();
    load('ios', undefined, release).releaseLockScreenCover();
    expect(release).not.toHaveBeenCalled();
    const throwing = (): void => {
      throw new Error('no activity');
    };
    expect(() => load('android', undefined, throwing).releaseLockScreenCover()).not.toThrow();
  });
});
