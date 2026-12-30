jest.mock('@/config/env', () => ({ config: { backendUrl: 'https://public.example', internalBackendUrl: 'http://backend/', internalS2sKey: 's2s' } }));

import { cachedDerivedScopeToken, clearDerivedScopeTokens, deriveScopeToken } from './deriveScopeToken';

const conv = (id: string) => ({ kind: 'conversation', id }) as const;
const fetchMock = jest.fn();

beforeEach(() => {
  clearDerivedScopeTokens();
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
});

const answer = (scopeToken: string) => ({ ok: true, status: 200, json: async () => ({ scopeToken }) });

describe('deriveScopeToken', () => {
  it('asks the backend once per running token and child, and remembers the answer', async () => {
    fetchMock.mockResolvedValue(answer('t-c2'));
    expect(cachedDerivedScopeToken('running', conv('c2'))).toBeUndefined();
    expect(await deriveScopeToken('running', conv('c2'))).toBe('t-c2');
    expect(await deriveScopeToken('running', conv('c2'))).toBe('t-c2');
    expect(cachedDerivedScopeToken('running', conv('c2'))).toBe('t-c2');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://backend/internal/scope-token/derive');
    expect(init.headers).toMatchObject({ 'x-s2s-key': 's2s', 'x-scope-token': 'running' });
    expect(JSON.parse(init.body)).toEqual({ parent: 'conversation:c2' });
  });

  it('keeps answers apart per running token and per child', async () => {
    fetchMock.mockResolvedValueOnce(answer('a')).mockResolvedValueOnce(answer('b')).mockResolvedValueOnce(answer('c'));
    expect(await deriveScopeToken('r1', conv('c2'))).toBe('a');
    expect(await deriveScopeToken('r2', conv('c2'))).toBe('b');
    expect(await deriveScopeToken('r1', conv('c3'))).toBe('c');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('says when the child row is gone, and keeps that answer apart from a checked one', async () => {
    fetchMock.mockResolvedValueOnce(answer('gone')).mockResolvedValueOnce(answer('checked'));
    expect(await deriveScopeToken('running', conv('c2'), { gone: true })).toBe('gone');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ parent: 'conversation:c2', gone: true });
    expect(cachedDerivedScopeToken('running', conv('c2'))).toBeUndefined();
    expect(await deriveScopeToken('running', conv('c2'))).toBe('checked');
    expect(cachedDerivedScopeToken('running', conv('c2'), { gone: true })).toBe('gone');
  });

  it('shares one request between concurrent calls', async () => {
    let release: (value: unknown) => void = () => undefined;
    fetchMock.mockReturnValue(new Promise((resolve) => (release = resolve)));
    const both = Promise.all([deriveScopeToken('running', conv('c2')), deriveScopeToken('running', conv('c2'))]);
    release(answer('shared'));
    expect(await both).toEqual(['shared', 'shared']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('remembers nothing when the backend refuses', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({}) }).mockResolvedValueOnce(answer('later'));
    await expect(deriveScopeToken('running', conv('c2'))).rejects.toThrow(/HTTP 403/);
    expect(cachedDerivedScopeToken('running', conv('c2'))).toBeUndefined();
    expect(await deriveScopeToken('running', conv('c2'))).toBe('later');
  });
});
