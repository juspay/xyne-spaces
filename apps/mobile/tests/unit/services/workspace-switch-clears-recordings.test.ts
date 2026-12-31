import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

/**
 * Played and downloaded recordings belong to the workspace they came from: like sign-out, every
 * way of changing workspace removes them. Read from source: AuthContext needs native modules a
 * logic test cannot load.
 */
const SOURCE = readFileSync(resolve(process.cwd(), 'src/contexts/AuthContext.tsx'), 'utf8');

function body(name: string): string {
  const start = SOURCE.indexOf(`const ${name} = `);
  assert.ok(start >= 0, `${name} is defined`);
  const end = SOURCE.indexOf('\n  };\n', start);
  return SOURCE.slice(start, end);
}

describe('workspace switch and recordings', () => {
  it('clears saved recordings with the other workspace caches', () => {
    assert.match(body('clearWorkspaceRuntimeCaches'), /void clearRecordingMediaCache\(\);/);
  });

  it('clears saved pictures and opened files with them', () => {
    assert.match(body('clearWorkspaceRuntimeCaches'), /void clearMediaPreviewCache\(\);/);
    assert.match(body('clearWorkspaceRuntimeCaches'), /void clearMtlsAttachmentCache\(\);/);
  });

  it('runs that clear on a switch, a community join and a new workspace', () => {
    const callers = SOURCE.split('clearWorkspaceRuntimeCaches(previousUserId)').length - 1;
    assert.ok(callers >= 3, `expected 3 paths, found ${callers}`);
    for (const name of ['switchWorkspace', 'joinCommunityAndSwitch']) {
      assert.match(body(name), /clearWorkspaceRuntimeCaches\(/, name);
    }
  });
});
