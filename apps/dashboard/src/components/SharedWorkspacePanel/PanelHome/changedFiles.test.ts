import { describe, expect, it } from 'vitest';
import { parsePatchFiles } from '@pierre/diffs';
import { changeTitle, changeTotals, changedFiles, splitFolder } from './changedFiles';

const PATCH = [
  'diff --git a/src/board/Board.tsx b/src/board/Board.tsx',
  '--- a/src/board/Board.tsx',
  '+++ b/src/board/Board.tsx',
  '@@ -1,2 +1,3 @@',
  ' export function Board() {',
  '-  const items = useItems();',
  '+  const [sprint, setSprint] = useState(null);',
  '+  const items = useItems({ sprint });',
  'diff --git a/README.md b/README.md',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/README.md',
  '@@ -0,0 +1,2 @@',
  '+# Board',
  '+Sprint filters',
  'diff --git a/src/old.ts b/src/old.ts',
  'deleted file mode 100644',
  '--- a/src/old.ts',
  '+++ /dev/null',
  '@@ -1,1 +0,0 @@',
  '-export const old = 1;',
].join('\n');

describe('changedFiles', () => {
  it('lists each file with its name, folder, type and line counts', () => {
    const files = changedFiles(parsePatchFiles(PATCH));
    expect(
      files.map(({ name, folder, type, added, removed }) => ({
        name,
        folder,
        type,
        added,
        removed,
      })),
    ).toEqual([
      { name: 'Board.tsx', folder: 'src/board', type: 'change', added: 2, removed: 1 },
      { name: 'README.md', folder: '', type: 'new', added: 2, removed: 0 },
      { name: 'old.ts', folder: 'src', type: 'deleted', added: 0, removed: 1 },
    ]);
    expect(new Set(files.map(file => file.key)).size).toBe(3);
  });

  it('adds up every file', () => {
    expect(changeTotals(changedFiles(parsePatchFiles(PATCH)))).toEqual({
      files: 3,
      added: 4,
      removed: 2,
    });
    expect(changeTotals([])).toEqual({ files: 0, added: 0, removed: 0 });
  });

  it('returns nothing for an empty or unreadable patch', () => {
    expect(changedFiles(parsePatchFiles(''))).toEqual([]);
    expect(changedFiles(parsePatchFiles('not a patch at all'))).toEqual([]);
  });

  it('keeps the last folder whole so long paths cut in the middle', () => {
    expect(splitFolder('apps/dashboard/src/components')).toEqual({
      head: 'apps/dashboard/src/',
      tail: 'components',
    });
    expect(splitFolder('src')).toEqual({ head: '', tail: 'src' });
    expect(splitFolder('')).toEqual({ head: '', tail: '' });
  });
});

describe('changeTitle', () => {
  it('drops a trailing file count and keeps everything else', () => {
    expect(changeTitle('Changes on main (1 file)')).toBe('Changes on main');
    expect(changeTitle('Rename helpers across the app (12 files)')).toBe(
      'Rename helpers across the app',
    );
    expect(changeTitle('Fix rounding (3 Files)  ')).toBe('Fix rounding');
    expect(changeTitle('Add rate limiter (new file)')).toBe('Add rate limiter (new file)');
    expect(changeTitle('Compare (2 files) of main')).toBe('Compare (2 files) of main');
    expect(changeTitle('Changes on main')).toBe('Changes on main');
    expect(changeTitle('(4 files)')).toBe('(4 files)');
  });
});
