// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createActor, fromPromise, waitFor } from 'xstate';

const destroyTransitKeys = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('../../services/transitKeyStore', () => ({ destroyTransitKeys }));
vi.mock('../../config', () => ({ API_BASE_URL: 'http://localhost/api', isTestEnv: false }));
vi.mock('../../utils/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), pushlogs: vi.fn() },
  Event: new Proxy({}, { get: (_target, name): string => String(name) }),
}));
vi.mock('../../utils/reactNativeBridge', () => ({
  reactNativeBridge: { isAvailable: (): boolean => false, notifySignOut: vi.fn() },
}));
vi.mock('../../services/Analytics/posthogService', () => ({
  posthogService: { identify: vi.fn(), reset: vi.fn() },
}));
vi.mock('../../services/clients/sessionRefresh', () => ({ noteAccessTokenExpiry: vi.fn() }));
vi.mock('../../services/indexedDBService', () => ({
  indexedDBService: { dropAllUserDatabases: vi.fn(async () => {}) },
}));
vi.mock('../encryptionMachine', () => ({ resetEncryption: vi.fn() }));
vi.mock('../stateMachine', () => ({ stateMachineActor: { send: vi.fn() } }));
vi.mock('@xyne/shared', () => ({ decryptionCache: { clear: vi.fn() } }));
vi.mock('@xyne/shared/hooks', () => ({ resetGlobalEncryptionBootstrap: vi.fn() }));
vi.mock('@rocicorp/zero', () => ({ dropAllDatabases: vi.fn(async () => {}) }));
vi.mock('../../utils/pendingSdkSso', () => ({
  getPendingSdkSso: (): null => null,
  takePendingSdkSso: (): null => null,
}));
vi.mock('../../utils/onboardingOrgCreator', () => ({ markOrgCreator: vi.fn() }));
vi.mock('../../services/clients/dynamicHeaders', () => ({ clearDynamicHeaders: vi.fn() }));
vi.mock('axios', () => {
  const axios = {
    get: vi.fn(() => Promise.reject(Object.assign(new Error('unauthorized'), { status: 401 }))),
    post: vi.fn(() => Promise.resolve({ status: 200, data: {} })),
    isAxiosError: (): boolean => false,
  };
  return { default: axios };
});

const { authMachine } = await import('../authMachine');

const user = {
  id: 'u1',
  email: 'a@example.com',
  workspaceId: 'ws1',
  role: '',
  orgRole: '',
  memberId: 'm1',
};
const pendingUserData = { email: 'a@example.com', name: 'A' };

/** The machine with its server calls answered here; the session check fails unless `valid`. */
function start(
  options: { valid?: boolean; loginFails?: boolean } = {},
): ReturnType<typeof createActor<typeof authMachine>> {
  const actor = createActor(
    authMachine.provide({
      actors: {
        validateSession: fromPromise(() =>
          options.valid
            ? Promise.resolve({ user })
            : Promise.reject(Object.assign(new Error('unauthorized'), { status: 401 })),
        ),
        loginWorkspace: fromPromise(() =>
          options.loginFails
            ? Promise.reject(new Error('Failed to login to workspace'))
            : Promise.resolve({ user, isNewUser: false }),
        ),
        createOrg: fromPromise(() => Promise.resolve({ user })),
      },
    }),
  );
  actor.start();
  return actor;
}

describe('auth machine: transit keys', () => {
  beforeEach(() => {
    destroyTransitKeys.mockClear();
    localStorage.clear();
  });

  it('a page load with a valid session keeps the keys', async () => {
    const actor = start({ valid: true });
    await waitFor(actor, s => s.matches('authenticated'));
    expect(destroyTransitKeys).not.toHaveBeenCalled();
  });

  it('logout deletes them once', async () => {
    const actor = start({ valid: true });
    await waitFor(actor, s => s.matches('authenticated'));
    actor.send({ type: 'LOGOUT' });
    await waitFor(actor, s => s.matches('unauthenticated'));
    expect(destroyTransitKeys).toHaveBeenCalledTimes(1);
  });

  it('a logout after a 401 deletes them too', async () => {
    const actor = start({ valid: true });
    await waitFor(actor, s => s.matches('authenticated'));
    actor.send({ type: 'LOGOUT', skipApi: true });
    await waitFor(actor, s => s.matches('unauthenticated'));
    expect(destroyTransitKeys).toHaveBeenCalledTimes(1);
  });

  it('a sign-in that picks a workspace deletes them once, as it completes', async () => {
    const actor = start();
    await waitFor(actor, s => s.matches('unauthenticated'));
    actor.send({
      type: 'OAUTH_CALLBACK_COMPLETE',
      output: { workspaces: [{ id: 'ws1', name: 'One', role: 'member' }], pendingUserData },
    });
    await waitFor(actor, s => s.matches('selectingWorkspace'));
    expect(destroyTransitKeys).not.toHaveBeenCalled();
    actor.send({ type: 'SELECT_WORKSPACE', workspaceId: 'ws1' });
    await waitFor(actor, s => s.matches('authenticated'));
    expect(destroyTransitKeys).toHaveBeenCalledTimes(1);
  });

  it('a sign-in that creates an organization deletes them once', async () => {
    const actor = start();
    await waitFor(actor, s => s.matches('unauthenticated'));
    actor.send({ type: 'OAUTH_CALLBACK_COMPLETE', output: { workspaces: [], pendingUserData } });
    await waitFor(actor, s => s.matches('creatingOrg'));
    actor.send({ type: 'SUBMIT_CREATE_ORG', orgName: 'Org', workspaceName: 'One' });
    await waitFor(actor, s => s.matches('authenticated'));
    expect(destroyTransitKeys).toHaveBeenCalledTimes(1);
  });

  it('a desktop or native sign-in deletes them once', async () => {
    for (const from of ['unauthenticated', 'authenticating'] as const) {
      destroyTransitKeys.mockClear();
      const actor = start();
      await waitFor(actor, s => s.matches('unauthenticated'));
      if (from === 'authenticating') {
        actor.send({ type: 'EMAIL_SIGNIN' });
        await waitFor(actor, s => s.matches('authenticating'));
      }
      actor.send({ type: 'SESSION_VALIDATED', user });
      await waitFor(actor, s => s.matches('authenticated'));
      expect(destroyTransitKeys, from).toHaveBeenCalledTimes(1);
    }
  });

  it('a sign-in that fails keeps them', async () => {
    const actor = start({ loginFails: true });
    await waitFor(actor, s => s.matches('unauthenticated'));
    actor.send({
      type: 'OAUTH_CALLBACK_COMPLETE',
      output: { workspaces: [{ id: 'ws1', name: 'One', role: 'member' }], pendingUserData },
    });
    actor.send({ type: 'SELECT_WORKSPACE', workspaceId: 'ws1' });
    await waitFor(actor, s => s.matches('selectingWorkspace') && s.context.error !== null);
    expect(destroyTransitKeys).not.toHaveBeenCalled();
  });
});
