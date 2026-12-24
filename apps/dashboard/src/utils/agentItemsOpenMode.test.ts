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

  it('opens in a dialog by default', () => {
    expect(getAgentItemsOpenMode()).toBe('dialog');
  });

  it('ignores the old file setting', () => {
    localStorage.setItem('xyne:artifact-open-mode', 'side-panel');
    expect(getAgentItemsOpenMode()).toBe('dialog');
  });

  it('remembers a switch to the side panel and back', () => {
    setAgentItemsOpenMode('side-panel');
    expect(localStorage.getItem(AGENT_ITEMS_OPEN_MODE_KEY)).toBe('side-panel');
    expect(getAgentItemsOpenMode()).toBe('side-panel');
    setAgentItemsOpenMode('dialog');
    expect(getAgentItemsOpenMode()).toBe('dialog');
  });

  it('falls back to the dialog when storage is unavailable', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
    });
    expect(getAgentItemsOpenMode()).toBe('dialog');
  });
});
