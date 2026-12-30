import type { ChangeTypes, FileDiffMetadata, ParsedPatch } from '@pierre/diffs';

export type ChangedFileKind = 'text' | 'binary' | 'mode' | 'rename' | 'empty' | 'unchanged';

export interface ChangedFile {
  key: string;
  name: string;
  folder: string;
  prevPath: string | null;
  type: ChangeTypes;
  kind: ChangedFileKind;
  mode: { from: string; to: string } | null;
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

const BINARY_LINE = /^(?:Binary files .* differ|GIT binary patch)$/;

function binaryHeaders(text: string): ReadonlySet<string> {
  const headers = new Set<string>();
  let header: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) header = line;
    else if (header !== null && BINARY_LINE.test(line)) headers.add(header);
  }
  return headers;
}

function modeChange(diff: FileDiffMetadata): ChangedFile['mode'] {
  return diff.prevMode && diff.mode && diff.prevMode !== diff.mode
    ? { from: diff.prevMode, to: diff.mode }
    : null;
}

function fileKind(
  diff: FileDiffMetadata,
  binary: ReadonlySet<string>,
  mode: ChangedFile['mode'],
): ChangedFileKind {
  if (diff.hunks.length > 0) return 'text';
  if (binary.has(`diff --git a/${diff.prevName ?? diff.name} b/${diff.name}`)) return 'binary';
  if (mode) return 'mode';
  if (diff.type === 'rename-pure' || diff.type === 'rename-changed') return 'rename';
  if (diff.type === 'new' || diff.type === 'deleted') return 'empty';
  return 'unchanged';
}

export function changedFiles(patches: readonly ParsedPatch[], text = ''): ChangedFile[] {
  const binary = binaryHeaders(text);
  return patches
    .flatMap(patch => patch.files)
    .map((diff, index) => {
      const slash = diff.name.lastIndexOf('/');
      const mode = modeChange(diff);
      return {
        key: `${index}:${diff.name}`,
        name: diff.name.slice(slash + 1),
        folder: slash === -1 ? '' : diff.name.slice(0, slash),
        prevPath: diff.prevName && diff.prevName !== diff.name ? diff.prevName : null,
        type: diff.type,
        kind: fileKind(diff, binary, mode),
        mode,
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
