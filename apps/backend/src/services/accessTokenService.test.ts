const verifyToken = jest.fn((token: string) => ({ sub: 'user-1', token }));

jest.mock('@/config/env', () => ({ config: { env: 'test' } }));
jest.mock('./jwtService', () => ({ jwtService: { verifyToken } }));

import type { Request } from 'express';
import {
  readWorkspaceJwt,
  LAST_WORKSPACE_COOKIE,
  workspaceTokenCookieName,
} from './accessTokenService';

const WS = '6642623f-cca7-43ad-9a6b-5e49c33226b4';

const request = (headers: Record<string, string>, cookies: Record<string, string>): Request =>
  ({ headers, cookies }) as unknown as Request;

describe('readWorkspaceJwt', () => {
  const cookies = { [LAST_WORKSPACE_COOKIE]: WS, [workspaceTokenCookieName(WS)]: 'jwt' };

  it('reads the token of the workspace it is given, whatever x-workspace-id says', () => {
    const read = readWorkspaceJwt(
      request({ 'x-workspace-id': 'workspaces' }, cookies),
      cookies[LAST_WORKSPACE_COOKIE]
    );
    expect(read).toEqual({
      status: 'valid',
      workspaceId: WS,
      payload: { sub: 'user-1', token: 'jwt' },
    });
  });

  it('follows x-workspace-id when no workspace is given', () => {
    expect(readWorkspaceJwt(request({ 'x-workspace-id': 'workspaces' }, cookies))).toEqual({
      status: 'missing',
    });
  });

  it('is missing when the given workspace is empty, without falling back to the header', () => {
    expect(readWorkspaceJwt(request({ 'x-workspace-id': WS }, cookies), '')).toEqual({
      status: 'missing',
    });
  });
});
