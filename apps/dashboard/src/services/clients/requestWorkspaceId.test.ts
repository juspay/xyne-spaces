// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { requestWorkspaceId } from './requestWorkspaceId';

const WS = '6642623f-cca7-43ad-9a6b-5e49c33226b4';
const at = (pathname: string, search = ''): { pathname: string; search: string } => ({
  pathname,
  search,
});
const noEmail = (): string | null => null;

describe('requestWorkspaceId', () => {
  beforeEach(() => localStorage.clear());

  it('takes the workspace id from a workspace route', () => {
    expect(requestWorkspaceId(at(`/${WS}/chat/abc`), noEmail)).toBe(WS);
  });

  it.each(['/workspaces', '/invite', '/auth', '/sdk-sso/authorize', '/no-access', '/launch', '/'])(
    'sends none from the top-level page %s',
    pathname => {
      expect(requestWorkspaceId(at(pathname), noEmail)).toBeUndefined();
    },
  );

  it('takes a standalone window workspace from its query param', () => {
    expect(requestWorkspaceId(at('/newWindow/chat/dir', `?workspaceId=${WS}`), noEmail)).toBe(WS);
  });

  it("falls back to the user's last active workspace in a standalone window", () => {
    localStorage.setItem('lastActiveWorkspaceId_a@b.c', WS);
    expect(requestWorkspaceId(at('/newWindow/claw'), () => 'a@b.c')).toBe(WS);
    expect(requestWorkspaceId(at('/newWindow/claw'), noEmail)).toBeUndefined();
  });
});
