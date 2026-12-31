import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const AUTH = readFileSync('src/contexts/AuthContext.tsx', 'utf8');
const SERVICES = readFileSync('src/services/AuthServices.ts', 'utf8');

describe('sign-out the server did not confirm', () => {
  it('is saved before any clean-up or request, and forgotten once the server confirms', () => {
    const signOut = AUTH.slice(AUTH.indexOf('const signOut = async'));
    const saved = signOut.indexOf('await savePendingSignOut(');
    assert.ok(saved > 0);
    assert.ok(saved < signOut.indexOf('runBestEffortCleanup('));
    assert.ok(saved < signOut.indexOf('await signOutUser(userId)'));
    assert.match(signOut, /readSessionRefreshToken\(\)[\s\S]*savePendingSignOut/);
    assert.match(signOut, /if \(remoteLogout\.confirmed\) await clearPendingSignOut\(\);/);
  });

  it('tells the member, and is sent again whenever nobody is signed in', () => {
    assert.match(AUTH, /title: 'Signed out on this phone'/);
    assert.match(
      AUTH,
      /if \(isLoading \|\| user\) return undefined;[\s\S]*?return finishPendingSignOut\(\(\) => isAuthScopeCurrent\(generation, operation\)\);[\s\S]*?\}, \[isLoading, user\]\);/,
    );
  });

  it('asks for a JSON answer, as the server otherwise redirects even after ending the session', () => {
    assert.match(
      SERVICES,
      /'\/v2\/auth\/logout',\s*\{ userId, signOut: true \},\s*\{ headers: \{ Accept: 'application\/json' \} \}/,
    );
  });

  it('no longer relies on a retry kept only in memory', () => {
    assert.doesNotMatch(SERVICES + AUTH, /retrySignOut/);
  });
});
