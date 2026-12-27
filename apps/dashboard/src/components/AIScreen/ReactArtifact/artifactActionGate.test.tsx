// @vitest-environment jsdom
import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MutableRefObject } from 'react';
import type { PreviewClientRef } from './useArtifactDataBridge';
import type { XyneAppContext } from './artifactData.constants';
import type { ArtifactApprovalNeed } from './useArtifactAgentBridge';

const { executeFallbackMutate, startArtifactAppAgentRun, navigateFromApp, relayBroadcast } =
  vi.hoisted(() => ({
    navigateFromApp: vi.fn(),
    relayBroadcast: vi.fn(),
    executeFallbackMutate: vi.fn<(name: string, args: unknown) => Promise<unknown>>(),
    startArtifactAppAgentRun: vi.fn<(input: unknown) => Promise<unknown>>(),
  }));

vi.mock('../../../services/zeroMutateFallbackClient', () => ({ executeFallbackMutate }));
vi.mock('../../../services/zeroFallbackClient', () => ({ executeFallbackQuery: vi.fn() }));
vi.mock('../../../services/artifactAstClient', () => ({ executeArtifactAstQuery: vi.fn() }));
vi.mock('../../../services/claw/artifactAppAgentsService', () => ({
  cancelArtifactAppAgentRun: vi.fn(),
  getArtifactAppAgentRun: vi.fn(),
  listArtifactAppAgentRuns: vi.fn(() => Promise.resolve({ runs: [] })),
  listArtifactAppAgents: vi.fn(() => Promise.resolve({ agents: [] })),
  startArtifactAppAgentRun,
}));
vi.mock('../../../services/XyneAI/liveConversationStream', () => ({
  consumeConversationLiveStream: vi.fn(),
}));
vi.mock('../../ArtifactSurfaces/surfaceRegistry', () => ({
  navigateFromApp,
  relayBroadcast,
  registerRunningApp: vi.fn((): (() => void) => () => undefined),
}));
vi.mock('../../ArtifactSurfaces/surfacesStore', () => ({
  previewOverlay: vi.fn(),
  resizeWidget: vi.fn(),
  turnOffOverlayFor: vi.fn(),
}));
vi.mock('../../../config', () => ({ API_BASE_URL: 'http://localhost:3000/api' }));
vi.mock('@xyne/shared', () => ({ refetchClientManifest: vi.fn(() => Promise.resolve(false)) }));
vi.mock('../../../services/encryptionInterceptors', () => ({
  decryptResponseText: vi.fn((text: string) => Promise.resolve(text)),
}));
vi.mock('./sdkMutationEncryption', () => ({
  SDK_MUTATE_PATH: '/api/sdk/v3/mutate',
  forgetRules: vi.fn(),
  isStaleManifestReply: vi.fn(() => Promise.resolve(false)),
}));
vi.mock('./sdkRequestEncryption', () => ({
  encryptSdkRequest: vi.fn((_method: string, _path: string, plain: string) =>
    Promise.resolve(plain),
  ),
}));

const { ACTION_GATE_MESSAGE, actionsAllowed, isReadRequest } = await import('./artifactActionGate');
const { useArtifactDataBridge } = await import('./useArtifactDataBridge');
const { useArtifactAgentBridge } = await import('./useArtifactAgentBridge');
const { useArtifactRequestBridge } = await import('./useArtifactRequestBridge');
const { useArtifactSurfaceBridge } = await import('./useArtifactSurfaceBridge');

describe('isReadRequest', () => {
  it('lets reads through and holds writes', () => {
    expect(isReadRequest('get', '/api/sdk/v3/tickets')).toBe(true);
    expect(isReadRequest('HEAD', '/api/sdk/v3/me')).toBe(true);
    expect(isReadRequest('POST', '/api/sdk/v3/query')).toBe(true);
    expect(isReadRequest('POST', '/api/sdk/v3/query/')).toBe(true);
    expect(isReadRequest('POST', '/api/sdk/v3/channels/member-counts')).toBe(true);
    expect(isReadRequest('POST', '/api/sdk/v3/mutate')).toBe(false);
    expect(isReadRequest('POST', '/api/sdk/v3/tickets')).toBe(false);
    expect(isReadRequest('POST', '/api/sdk/v3/query/extra')).toBe(false);
    expect(isReadRequest('DELETE', '/api/sdk/v3/query')).toBe(false);
    expect(isReadRequest('PATCH', '/api/sdk/v3/channels/member-counts')).toBe(false);
  });

  it('allows everything when no gate is given', () => {
    expect(actionsAllowed(undefined)).toBe(true);
    expect(actionsAllowed({ current: false })).toBe(false);
  });
});

const NAVIGATE_TARGET = { kind: 'channel', channelId: 'channel-1' };

let container: HTMLDivElement;
let root: Root;
let frame: HTMLIFrameElement;
let sent: unknown[];
const gate: MutableRefObject<boolean> = { current: false };

const Host = (): null => {
  const previewRef = useRef<PreviewClientRef | null>({
    getClient: () => ({ iframe: frame }),
  } as unknown as PreviewClientRef);
  const refreshRef = useRef<(() => Promise<void>) | null>(null);
  const approvalRef = useRef<((need: ArtifactApprovalNeed | null) => void) | null>(null);
  useArtifactDataBridge({
    requirements: [],
    canWrite: true,
    appId: 'app-1',
    previewRef,
    refreshRef,
    actionGateRef: gate,
  });
  useArtifactAgentBridge({
    canInvokeAgents: true,
    appId: 'app-1',
    previewRef,
    approvalRef,
    actionGateRef: gate,
  });
  useArtifactRequestBridge({ previewRef, appId: 'app-1', actionGateRef: gate });
  const contextRef = useRef<XyneAppContext | null>({ v: 1, surface: 'chat', layout: 'panel' });
  useArtifactSurfaceBridge({
    previewRef,
    contextRef,
    appId: 'app-1',
    isOverlayApp: false,
    actionGateRef: gate,
  });
  return null;
};

const fromApp = async (data: Record<string, unknown>): Promise<void> => {
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { source: 'xyne-artifact', v: 1, ...data },
        source: frame.contentWindow,
      }),
    );
    await new Promise(resolve => setTimeout(resolve, 0));
  });
};

const lastSent = (type: string): Record<string, unknown> | undefined =>
  [...sent]
    .reverse()
    .find(
      (message): message is Record<string, unknown> =>
        typeof message === 'object' &&
        message !== null &&
        (message as { type?: string }).type === type,
    );

beforeEach(() => {
  gate.current = false;
  sent = [];
  executeFallbackMutate.mockReset().mockResolvedValue({});
  navigateFromApp.mockReset();
  relayBroadcast.mockReset();
  startArtifactAppAgentRun.mockReset().mockResolvedValue({
    run: { id: 'run-1', conversationId: 'conv-1', agentSlug: 'helper', status: 'running' },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        new Response('{}', { status: 200, headers: [['content-type', 'application/json']] }),
      ),
    ),
  );
  frame = document.createElement('iframe');
  document.body.appendChild(frame);
  vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation((message: unknown) => {
    sent.push(message);
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<Host />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  frame.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a gated app before the first click', () => {
  it('refuses a data change and saves nothing', async () => {
    await fromApp({ type: 'mutate', requestId: 'm-1', name: 'todo.add', args: {} });
    expect(executeFallbackMutate).not.toHaveBeenCalled();
    expect(lastSent('mutate-result')).toMatchObject({ ok: false, error: ACTION_GATE_MESSAGE });
  });

  it('refuses to start an agent run', async () => {
    await fromApp({ type: 'agent-run', runKey: 'default', prompt: 'hello' });
    expect(startArtifactAppAgentRun).not.toHaveBeenCalled();
    expect(lastSent('agent-event')).toMatchObject({ kind: 'error', error: ACTION_GATE_MESSAGE });
  });

  it('refuses a write request but lets a read through', async () => {
    await fromApp({
      type: 'request',
      requestId: 'r-1',
      method: 'POST',
      url: '/api/sdk/v3/tickets',
      body: '{}',
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(lastSent('request-result')).toMatchObject({
      requestId: 'r-1',
      status: 403,
      error: ACTION_GATE_MESSAGE,
    });
    await fromApp({
      type: 'request',
      requestId: 'r-2',
      method: 'POST',
      url: '/api/sdk/v3/query',
      body: '{}',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('a gated app moving the page before the first click', () => {
  it('neither navigates nor messages other copies of itself', async () => {
    await fromApp({ type: 'navigate', target: NAVIGATE_TARGET });
    await fromApp({ type: 'broadcast', payload: { hello: true } });
    expect(navigateFromApp).not.toHaveBeenCalled();
    expect(relayBroadcast).not.toHaveBeenCalled();
    gate.current = true;
    await fromApp({ type: 'navigate', target: NAVIGATE_TARGET });
    await fromApp({ type: 'broadcast', payload: { hello: true } });
    expect(navigateFromApp).toHaveBeenCalledTimes(1);
    expect(relayBroadcast).toHaveBeenCalledTimes(1);
  });
});

describe('a gated app after the first click', () => {
  it('makes changes and runs agents as before', async () => {
    gate.current = true;
    await fromApp({ type: 'mutate', requestId: 'm-1', name: 'todo.add', args: { title: 'x' } });
    expect(executeFallbackMutate).toHaveBeenCalledWith('todo.add', { title: 'x' });
    await fromApp({ type: 'agent-run', runKey: 'default', prompt: 'hello' });
    expect(startArtifactAppAgentRun).toHaveBeenCalledTimes(1);
    await fromApp({
      type: 'request',
      requestId: 'r-1',
      method: 'POST',
      url: '/api/sdk/v3/tickets',
      body: '{}',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
