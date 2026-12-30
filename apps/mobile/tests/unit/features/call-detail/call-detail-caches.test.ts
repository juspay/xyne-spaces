import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  callLabelCache,
  callLabelsInFlight,
  canvasDocumentCache,
  clearCallDetailCaches,
} from '../../../../src/features/call-detail/utils/call-detail-caches';

/**
 * Opened call notes and label names belong to the account and workspace being left. AuthContext
 * and the panels need native modules, so they are read from source.
 */
const read = (path: string): string => readFileSync(resolve(process.cwd(), path), 'utf8');

describe('call detail caches', () => {
  it('are all emptied at once', () => {
    canvasDocumentCache.set('canvas-1:0', []);
    callLabelCache.set('tag-1', { name: 'Escalation', method: 'MANUAL' as never });
    callLabelsInFlight.set('tag-2', Promise.resolve());

    clearCallDetailCaches();

    assert.equal(canvasDocumentCache.size, 0);
    assert.equal(callLabelCache.size, 0);
    assert.equal(callLabelsInFlight.size, 0);
  });

  it('are emptied at sign-out and on a workspace change', () => {
    const source = read('src/contexts/AuthContext.tsx');
    assert.match(source, /stage: 'clear_runtime_caches',\s*run: clearRuntimeCaches,/);
    const signOut = source.slice(source.indexOf('async function clearRuntimeCaches('));
    assert.match(signOut.slice(0, signOut.indexOf('\n}\n')), /clearCallDetailCaches\(\);/);
    const start = source.indexOf('const clearWorkspaceRuntimeCaches = ');
    assert.match(
      source.slice(start, source.indexOf('\n  };\n', start)),
      /clearCallDetailCaches\(\);/,
    );
  });

  it('back the notes and labels hooks, so the clear reaches what they show', () => {
    assert.match(
      read('src/features/call-detail/hooks/use-canvas-document.ts'),
      /const yDocCache = canvasDocumentCache;/,
    );
    const labels = read('src/features/call-detail/hooks/use-call-labels.ts');
    assert.match(labels, /const tagCache: Map<string, ResolvedLabel> = callLabelCache;/);
    assert.match(labels, /const inFlight = callLabelsInFlight;/);
  });

  it('a refused canvas shows an error in both notes panels', () => {
    for (const path of [
      'src/features/call-detail/components/summary-panel.tsx',
      'src/features/call-detail/components/v2/notes-section.tsx',
    ]) {
      const source = read(path);
      assert.match(source, /document\.status === 'denied'/, path);
      assert.match(source, /You don't have access to these notes\./, path);
    }
  });
});
