import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

/**
 * The new-DM drawer's box saves what is typed under a one-off id; the drawer drops that draft once it
 * is gone, a tick after the box's own save as it closes. Unsent new-DM text older versions left is
 * dropped at start and when someone signs in. Read from source: these need native modules.
 */
const read = (path: string): string => readFileSync(resolve(process.cwd(), path), 'utf8');

describe('new-DM drawer draft', () => {
  it('drops its draft after the drawer closes, sent or not', () => {
    const drawer = read('src/components/chat/create-dm-drawer.tsx');
    assert.match(drawer, /const draftId = useMemo\(\(\) => uuidv4\(\), \[\]\);/);
    assert.match(
      drawer,
      /useEffect\(\n\s*\(\) => \(\): void => \{\n\s*setTimeout\(\(\) => discardDraft\(draftId\), 0\);\n\s*\},\n\s*\[draftId\],\n\s*\);/,
    );
  });

  it('drops what older versions left, at start and at sign-in', () => {
    assert.match(
      read('src/contexts/AuthContext.tsx'),
      /'initialization_start' \}\);\n[^\n]*\n\s*discardNewDmDrafts\(\);/,
    );
    assert.match(
      read('src/services/workspaceSessionReset.ts'),
      /setStorageMember\(next\);\n\s*discardNewDmDrafts\(\);\n\}/,
    );
  });

  it('every other box keys its draft by its chat or thread', () => {
    // Only these ids can reach the drafts store, so a bare UUID is always the drawer's.
    assert.match(
      read('src/components/input-composer/input-composer-root.tsx'),
      /const draftId = threadId \? `\$\{conversationId\}:\$\{threadId\}` : conversationId;/,
    );
  });
});
