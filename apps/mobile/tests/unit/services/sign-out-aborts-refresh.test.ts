import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const AUTH_CONTEXT = readFileSync('src/contexts/AuthContext.tsx', 'utf8');

describe('sign-out and a refresh still on the wire', () => {
  it('cancels it after waiting for auth work and before clearing cookies', () => {
    const wait = AUTH_CONTEXT.indexOf("stage: 'wait_for_auth_operations'");
    const abort = AUTH_CONTEXT.indexOf("stage: 'abort_session_refreshes'");
    const clear = AUTH_CONTEXT.indexOf("stage: 'clear_cookies'");
    assert.ok(wait > 0 && abort > wait && clear > abort);
    assert.match(AUTH_CONTEXT, /stage: 'abort_session_refreshes',\s*run: abortSessionRefreshes,/);
  });
});
