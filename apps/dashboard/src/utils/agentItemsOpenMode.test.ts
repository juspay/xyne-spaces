import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AGENT_ITEMS_OPEN_MODE_KEY,
  getAgentItemsOpenMode,
  setAgentItemsOpenMode,
} from './agentItemsOpenMode';

describe('agent items open mode', () => {
  beforeEach(() => {
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens in the side panel by default', () => {
    expect(getAgentItemsOpenMode()).toBe('side-panel');
  });

  it('ignores the old file setting', () => {
    localStorage.setItem('xyne:artifact-open-mode', 'dialog');
    expect(getAgentItemsOpenMode()).toBe('side-panel');
  });

  it('remembers a switch to the dialog and back', () => {
    setAgentItemsOpenMode('dialog');
    expect(localStorage.getItem(AGENT_ITEMS_OPEN_MODE_KEY)).toBe('dialog');
    expect(getAgentItemsOpenMode()).toBe('dialog');
    setAgentItemsOpenMode('side-panel');
    expect(getAgentItemsOpenMode()).toBe('side-panel');
  });

  it('falls back to the side panel when storage is unavailable', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
    });
    expect(getAgentItemsOpenMode()).toBe('side-panel');
  });
});
