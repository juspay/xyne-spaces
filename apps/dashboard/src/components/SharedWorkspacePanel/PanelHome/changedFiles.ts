import type { ChangeTypes, FileDiffMetadata, ParsedPatch } from '@pierre/diffs';

export interface ChangedFile {
  key: string;
  name: string;
  folder: string;
  type: ChangeTypes;
  added: number;
  removed: number;
  lineCount: number;
  diff: FileDiffMetadata;
}

export interface ChangeTotals {
  files: number;
  added: number;
  removed: number;
}

export function changedFiles(patches: readonly ParsedPatch[]): ChangedFile[] {
  return patches
    .flatMap(patch => patch.files)
    .filter(diff => diff.hunks.length > 0 || diff.type === 'rename-pure')
    .map((diff, index) => {
      const slash = diff.name.lastIndexOf('/');
      return {
        key: `${index}:${diff.name}`,
        name: diff.name.slice(slash + 1),
        folder: slash === -1 ? '' : diff.name.slice(0, slash),
        type: diff.type,
        added: diff.hunks.reduce((sum, hunk) => sum + hunk.additionLines, 0),
        removed: diff.hunks.reduce((sum, hunk) => sum + hunk.deletionLines, 0),
        lineCount: diff.unifiedLineCount,
        diff,
      };
    });
}

export function changeTotals(files: readonly ChangedFile[]): ChangeTotals {
  return files.reduce<ChangeTotals>(
    (totals, file) => ({
      files: totals.files + 1,
      added: totals.added + file.added,
      removed: totals.removed + file.removed,
    }),
    { files: 0, added: 0, removed: 0 },
  );
}

export function splitFolder(folder: string): { head: string; tail: string } {
  const slash = folder.lastIndexOf('/');
  return slash === -1
    ? { head: '', tail: folder }
    : { head: folder.slice(0, slash + 1), tail: folder.slice(slash + 1) };
}

const FILE_COUNT_SUFFIX = /\s*\(\d+ files?\)\s*$/i;

export function changeTitle(title: string): string {
  const stripped = title.replace(FILE_COUNT_SUFFIX, '').trim();
  return stripped || title.trim();
}
