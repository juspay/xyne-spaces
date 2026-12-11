import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The artifact-app run-start client, now on the canonical v2 door.
 *
 * What must hold after the flip: the START goes to POST /claw/api/v2/runs in
 * the T-01 shape (identity in the credential, app in `source`), while reads and
 * cancel keep the legacy app-run routes — they are row-scoped, not run-start,
 * and stay by design.
 */

const calls = vi.hoisted(() => ({
  requests: [] as Array<{ path: string; init?: RequestInit }>,
}));

vi.mock('./clawRequest', () => ({
  clawRequest: vi.fn((path: string, init?: RequestInit) => {
    calls.requests.push({ path, ...(init ? { init } : {}) });
    return Promise.resolve({ success: true, run: { id: 'app-row-1', sessionId: 'sess-1' } });
  }),
}));

const {
  startArtifactAppAgentRun,
  listArtifactAppAgentRuns,
  cancelArtifactAppAgentRun,
} = await import('./artifactAppAgentsService');

beforeEach(() => {
  calls.requests.length = 0;
});

describe('startArtifactAppAgentRun → POST /api/v2/runs', () => {
  it('posts the T-01 shape with the app in `source`', async () => {
    await startArtifactAppAgentRun({ appId: 'app-7', prompt: 'make a chart', agentSlug: 'helper', key: 'left-panel' });
    expect(calls.requests).toHaveLength(1);
    const { path, init } = calls.requests[0]!;
    expect(path).toBe('/api/v2/runs');
    expect(init?.method).toBe('POST');
    const body = JSON.parse(init?.body as string) as Record<string, unknown>;
    expect(body).toEqual({
      input: { text: 'make a chart' },
      agent: 'helper',
      source: { type: 'app', appId: 'app-7', key: 'left-panel' },
    });
  });

  it('identifies an unsaved app by its attachment', async () => {
    await startArtifactAppAgentRun({ attachmentId: 'att-9', prompt: 'go' });
    const body = JSON.parse(calls.requests[0]!.init?.body as string) as Record<string, unknown>;
    expect(body['source']).toEqual({ type: 'app', attachmentId: 'att-9' });
    expect(body['agent']).toBeUndefined();
  });

  it('sends NO identity fields — identity is the credential', async () => {
    await startArtifactAppAgentRun({ appId: 'app-7', prompt: 'go' });
    const raw = calls.requests[0]!.init?.body as string;
    for (const f of ['userId', 'userName', 'userEmail', 'orgId', 'workspaceId']) {
      expect(raw).not.toContain(`"${f}"`);
    }
  });

  it('returns the app-run payload the callers key off (row id + sessionId)', async () => {
    const res = await startArtifactAppAgentRun({ appId: 'app-7', prompt: 'go' });
    expect((res as { run: { id: string } }).run.id).toBe('app-row-1');
  });
});

describe('reads and cancel stay on the row-scoped app routes', () => {
  it('lists runs from the legacy app route', async () => {
    await listArtifactAppAgentRuns({ appId: 'app-7' }, 'left-panel');
    expect(calls.requests[0]!.path).toContain('/api/v1/artifact-app-agents/runs?');
  });

  it('cancels by app-run row id on the legacy app route', async () => {
    await cancelArtifactAppAgentRun('app-row-1');
    expect(calls.requests[0]!.path).toBe('/api/v1/artifact-app-agents/runs/app-row-1/cancel');
  });
});
