jest.mock('@xyne/spec', () => ({ internalApi: { scopeToken: { derive: {} } } }));
jest.mock('@/framework/api', () => {
  class ContractError extends Error {
    constructor(
      public status: number,
      public body: unknown,
    ) {
      super(String(status));
    }
  }
  return { ContractError, controller: (contract: unknown, fn: unknown) => ({ contract, fn }) };
});
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn() } }));
jest.mock('@/services/scopeParent', () => ({ ...jest.requireActual('@/services/scopeParent'), workspaceOfParent: jest.fn() }));
jest.mock('@/services/encryption/scopeToken', () => ({
  SCOPE_TOKEN_HEADER: 'x-scope-token',
  verifyScopeToken: jest.fn(() => ({ wid: 'ws1', oid: 'o1', sub: 'job:x', parent: 'conversation:c0' })),
  mintScopeToken: jest.fn((claims: { wid: string; parent: { kind: string; id: string } }) => `${claims.wid}/${claims.parent.kind}:${claims.parent.id}`),
}));

import { ContractError } from '@/framework/api';
import { workspaceOfParent } from '@/services/scopeParent';
import { deriveScopeToken } from './scope-token.controller';

type Fn = (req: { body: { parent: string; gone?: boolean }; headers: Record<string, string> }, reply: { header: jest.Mock }) => Promise<unknown>;
const derive = (body: { parent: string; gone?: boolean }) =>
  ((deriveScopeToken as unknown as { fn: Fn }).fn)({ body, headers: { 'x-scope-token': 'running' } }, { header: jest.fn() });
const statusOf = (p: Promise<unknown>) => p.then(() => 200, (e: unknown) => (e instanceof ContractError ? e.status : 500));

beforeEach(() => {
  jest.mocked(workspaceOfParent).mockReset();
});

describe('deriveScopeToken', () => {
  it('derives a token for a child in the running token\'s workspace, and refuses one in another', async () => {
    jest.mocked(workspaceOfParent).mockResolvedValueOnce('ws1');
    await expect(derive({ parent: 'conversation:c1' })).resolves.toEqual({ scopeToken: 'ws1/conversation:c1' });
    jest.mocked(workspaceOfParent).mockResolvedValueOnce('ws2');
    expect(await statusOf(derive({ parent: 'conversation:c1' }))).toBe(403);
    jest.mocked(workspaceOfParent).mockResolvedValueOnce(null);
    expect(await statusOf(derive({ parent: 'conversation:c1' }))).toBe(403);
  });

  it('allows a gone child whose row is deleted or still in the workspace, and refuses one still in another', async () => {
    jest.mocked(workspaceOfParent).mockResolvedValueOnce(null);
    await expect(derive({ parent: 'message:m1', gone: true })).resolves.toEqual({ scopeToken: 'ws1/message:m1' });
    jest.mocked(workspaceOfParent).mockResolvedValueOnce('ws1');
    await expect(derive({ parent: 'message:m1', gone: true })).resolves.toEqual({ scopeToken: 'ws1/message:m1' });
    jest.mocked(workspaceOfParent).mockResolvedValueOnce('ws2');
    expect(await statusOf(derive({ parent: 'message:m1', gone: true }))).toBe(403);
    expect(workspaceOfParent).toHaveBeenCalledWith({ kind: 'message', id: 'm1' });
  });

  it('never derives a token for a workspace login', async () => {
    expect(await statusOf(derive({ parent: 'workspaceLogin:wsa1' }))).toBe(400);
    expect(await statusOf(derive({ parent: 'workspaceLogin:wsa1', gone: true }))).toBe(400);
    expect(workspaceOfParent).not.toHaveBeenCalled();
  });
});
