import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  previewDependencyMove: vi.fn(),
  isDependenciesDisabledError: vi.fn(
    (error: unknown) => (error as { disabled?: boolean })?.disabled === true,
  ),
}));

vi.mock('../../../services/clients/dependenciesApi', () => api);

import {
  confirmDependencyMove,
  dependencyOverrideArgs,
  dependencyOverrideForUpdate,
  rememberDependencyOverride,
  resetDependencyGateState,
  useDependencyGateStore,
} from './dependencyGateStore';

const gated = {
  gated: true,
  hard: false,
  blockers: [],
  restrictedCount: 1,
};

beforeEach(() => {
  resetDependencyGateState();
  api.previewDependencyMove.mockReset();
});

describe('dependency override registry', () => {
  it('hands back a reason only for the exact ticket and stage it was given for', () => {
    rememberDependencyOverride('t1', 'Release', { reason: 'CTO approved' });
    expect(dependencyOverrideArgs('t1', 'Release')).toEqual({
      dependencyOverride: { reason: 'CTO approved' },
    });
    expect(dependencyOverrideArgs('t1', 'QA')).toEqual({});
    expect(dependencyOverrideArgs('t2', 'Release')).toEqual({});
    expect(dependencyOverrideArgs('t1', undefined)).toEqual({});
  });

  it('forgets a reason after two minutes, so it cannot excuse a later move', () => {
    vi.useFakeTimers();
    try {
      rememberDependencyOverride('t1', 'Release', { reason: 'ok' });
      vi.advanceTimersByTime(2 * 60_000 + 1);
      expect(dependencyOverrideArgs('t1', 'Release')).toEqual({});
    } finally {
      vi.useRealTimers();
    }
  });

  it('finds the override for a stage move and for a status-only completion', () => {
    rememberDependencyOverride('t1', 'Release', { reason: 'a' });
    rememberDependencyOverride('t1', 'status:COMPLETED', { reason: 'b' });
    expect(dependencyOverrideForUpdate({ id: 't1', stageName: 'Release' })).toEqual({
      dependencyOverride: { reason: 'a' },
    });
    expect(dependencyOverrideForUpdate({ id: 't1', statusV2: 'COMPLETED' })).toEqual({
      dependencyOverride: { reason: 'b' },
    });
    expect(dependencyOverrideForUpdate({ id: 't1', statusV2: 'CANCELLED' })).toEqual({});
    expect(dependencyOverrideForUpdate({ id: 't1', statusV2: 'STARTED' })).toEqual({});
  });
});

describe('confirmDependencyMove', () => {
  it('lets an ungated move through without opening anything', async () => {
    api.previewDependencyMove.mockResolvedValue({ ...gated, gated: false });
    await expect(confirmDependencyMove({ ticketId: 't1', stageName: 'Dev' })).resolves.toBe(true);
    expect(useDependencyGateStore.getState().pending).toBeNull();
  });

  it('never blocks a move on its own failure: the server enforces the gate anyway', async () => {
    api.previewDependencyMove.mockRejectedValue(new Error('network'));
    await expect(confirmDependencyMove({ ticketId: 't1', stageName: 'Dev' })).resolves.toBe(true);
  });

  it('remembers that dependencies are off and stops asking the server', async () => {
    api.previewDependencyMove.mockRejectedValue({ disabled: true });
    await expect(confirmDependencyMove({ ticketId: 't1', stageName: 'Dev' })).resolves.toBe(true);
    await expect(confirmDependencyMove({ ticketId: 't2', stageName: 'Dev' })).resolves.toBe(true);
    expect(api.previewDependencyMove).toHaveBeenCalledTimes(1);
  });

  it('opens the dialog for a gated move and resolves with the person’s answer', async () => {
    api.previewDependencyMove.mockResolvedValue(gated);
    const answer = confirmDependencyMove({ ticketId: 't1', stageName: 'Release' });
    await vi.waitFor(() => expect(useDependencyGateStore.getState().pending).not.toBeNull());
    const pending = useDependencyGateStore.getState().pending!;
    expect(pending).toMatchObject({ ticketId: 't1', stageName: 'Release' });
    pending.resolve(false);
    await expect(answer).resolves.toBe(false);
  });

  it('tells the first caller no when a second move replaces the open dialog', async () => {
    api.previewDependencyMove.mockResolvedValue(gated);
    const first = confirmDependencyMove({ ticketId: 't1', stageName: 'Release' });
    await vi.waitFor(() => expect(useDependencyGateStore.getState().pending?.ticketId).toBe('t1'));
    void confirmDependencyMove({ ticketId: 't2', stageName: 'Release' });
    await expect(first).resolves.toBe(false);
  });

  it('does not ask twice when a reason was just given for this exact move', async () => {
    rememberDependencyOverride('t1', 'Release', { reason: 'ok' });
    await expect(confirmDependencyMove({ ticketId: 't1', stageName: 'Release' })).resolves.toBe(
      true,
    );
    expect(api.previewDependencyMove).not.toHaveBeenCalled();
  });

  it('keys a status-only completion separately from any stage', async () => {
    rememberDependencyOverride('t1', 'status:COMPLETED', { reason: 'ok' });
    await expect(confirmDependencyMove({ ticketId: 't1', statusV2: 'COMPLETED' })).resolves.toBe(
      true,
    );
    expect(api.previewDependencyMove).not.toHaveBeenCalled();
  });
});
