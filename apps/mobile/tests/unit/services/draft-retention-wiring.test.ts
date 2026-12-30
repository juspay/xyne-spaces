import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const read = (path: string): string => readFileSync(path, 'utf8');

describe('draft age limit wiring', () => {
  it('drops old drafts at start, before the shared store reads them, and at every sign-in', () => {
    const bridge = read('src/services/registerSyncStorage.ts');
    assert.ok(bridge.indexOf('pruneOldDrafts();') < bridge.indexOf('registerSyncStorage({'));
    assert.match(
      read('src/services/workspaceSessionReset.ts'),
      /switchStorageMember\(next: StorageMember\): void \{\s*\/\/[^\n]*\n\s*pruneOldDrafts\(\);/,
    );
  });

  it('keeps a chat draft’s time when it is saved again unchanged', () => {
    assert.match(
      read('src/services/registerSyncStorage.ts'),
      /key === CHAT_DRAFTS_KEY \? keepChatDraftTimes\(getString\(ownKey\), value\) : value/,
    );
  });

  it('empties the desk contact list with the other desk lists at sign-out and workspace switch', () => {
    assert.match(read('src/services/deskPaintCaches.ts'), /clearDeskContactsCache\(\);/);
  });
});
