const store = new Map<string, string>();
const redisSet = jest.fn(async (key: string, value: string) => {
  store.set(key, value);
  return true;
});
// The atomic GET + DEL script, run against the map.
const redisEval = jest.fn(async (_script: string, _keys: number, key: string) => {
  const value = store.get(key) ?? null;
  store.delete(key);
  return value;
});
jest.mock('@/services/redisService', () => ({ redisService: { set: redisSet, getClient: () => ({ eval: redisEval }) } }));

import { outboundPendingRequests, sha256Hex } from './outboundPendingRequests';

const request = { credential: 'jira', purpose: 'desk.jira.sync', workspaceId: 'ws1', method: 'POST', path: '/rest/api/3/issue', body: '{"a":1}' };
const questionFor = (requestId: string) => ({
  requestId,
  name: 'jira',
  purpose: 'desk.jira.sync',
  workspaceId: 'ws1',
  method: 'POST',
  path: '/rest/api/3/issue',
  bodySha256: sha256Hex('{"a":1}'),
});

beforeEach(() => {
  store.clear();
  jest.clearAllMocks();
});

describe('outboundPendingRequests', () => {
  it('confirms the registered request once', async () => {
    const id = await outboundPendingRequests.register(request);
    expect(id).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(redisSet).toHaveBeenCalledWith(`outbound:pending:${id}`, expect.any(String), 120);
    await expect(outboundPendingRequests.spend(questionFor(id))).resolves.toBe(true);
    await expect(outboundPendingRequests.spend(questionFor(id))).resolves.toBe(false);
  });

  it.each([
    ['name', { name: 'github' }],
    ['purpose', { purpose: 'other.use' }],
    ['workspace', { workspaceId: 'ws2' }],
    ['method', { method: 'DELETE' }],
    ['path', { path: '/rest/api/3/user' }],
    ['body', { bodySha256: sha256Hex('{"a":2}') }],
  ])('refuses a request with another %s, and spends the id', async (_case, change) => {
    const id = await outboundPendingRequests.register(request);
    await expect(outboundPendingRequests.spend({ ...questionFor(id), ...change })).resolves.toBe(false);
    await expect(outboundPendingRequests.spend(questionFor(id))).resolves.toBe(false);
  });

  it('refuses an id it never registered', async () => {
    await expect(outboundPendingRequests.spend(questionFor('abcdefghijklmnopqrstuvwx'))).resolves.toBe(false);
  });
});
