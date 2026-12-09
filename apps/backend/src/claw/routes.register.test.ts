jest.mock('@xyne/shared', () => ({ OrgRole: { OWNER: 'OWNER', ADMIN: 'ADMIN' }, WorkspaceRole: { OWNER: 'OWNER', ADMIN: 'ADMIN' } }));
jest.mock('@/middleware/auth', () => ({
  authMiddleware: { authenticate: jest.fn(), requireAdminOrOwner: jest.fn() },
}));
jest.mock('./serviceAuth', () => ({ authenticateClawService: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock('./agentApps', () => ({ ClawAgentError: class extends Error {}, mintAgentAppToken: jest.fn() }));
jest.mock('@/bypassAcl/workspace/claw', () => ({
  findAgentBotInstall: jest.fn(), agentBotDirectoryUser: jest.fn(), agentBotFindUsers: jest.fn(), agentBotGroupsByAlias: jest.fn(),
}));
jest.mock('./passkeyVouch', () => ({}));
jest.mock('./directory', () => ({}));

import { authenticateClawService } from './serviceAuth';
import { clawAgentRoutes } from './routes';

type Layer = { regexp?: RegExp; route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> } };
const stack = (clawAgentRoutes as unknown as { stack: Layer[] }).stack;
const route = (method: string, path: string) =>
  stack.find((l) => l.route?.path === path && l.route.methods[method])?.route?.stack.map((s) => s.handle) ?? [];

describe('/api/claw-agents', () => {
  it('service routes take only claw-auth\'s assertion', () => {
    for (const [m, p] of [['post', '/service/app-token'], ['get', '/service/users/:id'], ['get', '/service/users'], ['get', '/service/groups'], ['post', '/claw-user-binding']] as const) {
      expect(route(m, p)).toContain(authenticateClawService);
    }
  });
  it('has no app API of its own: agents call /api/apps through the ingress transit proxy', () => {
    expect(stack.some((l) => l.regexp?.test('/bot/chat/postMessage') && !l.route)).toBe(false);
  });
});
