import { describe, expect, it } from 'vitest';
import { pushBranchReasons } from './sandboxPushBranches';

const NOT_A_PATTERN =
  'must be a branch name such as "dev", or a start followed by "*" such as "fix/*" (never "*" alone, and nothing that covers main, master or a branch whose name starts with "release")';

describe("a repository's branches to push, before the form sends them", () => {
  it('has no reason for claw/* (no list), or a list of branch names and starts', () => {
    expect(pushBranchReasons('rw', [], 'main')).toEqual([]);
    expect(pushBranchReasons('r', [], 'main')).toEqual([]);
    expect(pushBranchReasons('rw', ['dev', 'fix/*', 'claw/*'], 'main')).toEqual([]);
  });

  it('names each branch that is refused, and why', () => {
    for (const refused of [
      '*',
      'main',
      'master',
      'Main',
      'release*',
      'release/x',
      'Release-1',
      'm*',
      'rel*',
    ]) {
      expect(pushBranchReasons('rw', ['dev', refused], 'trunk'), refused).toEqual([
        `"${refused}" ${NOT_A_PATTERN}`,
      ]);
    }
    expect(pushBranchReasons('rw', ['*', 'dev', 'main'], 'trunk')).toEqual([
      `"*" ${NOT_A_PATTERN}`,
      `"main" ${NOT_A_PATTERN}`,
    ]);
  });

  it("refuses a branch that covers the repository's own branch", () => {
    expect(pushBranchReasons('rw', ['dev', 'tr*', 'trunk'], ' trunk ')).toEqual([
      '"tr*" covers the repository\'s own branch, which takes work by pull request only',
      '"trunk" covers the repository\'s own branch, which takes work by pull request only',
    ]);
  });

  it('refuses 33 branches', () => {
    const many = Array.from({ length: 33 }, (_, at) => `dev-${at}`);
    expect(pushBranchReasons('rw', many, 'main')).toEqual(['at most 32 branches']);
    expect(pushBranchReasons('rw', many.slice(0, 32), 'main')).toEqual([]);
  });

  it('refuses any list on a read only repository', () => {
    expect(pushBranchReasons('r', ['dev'], 'main')).toEqual([
      'a read-only repository is never pushed to, so it has no branches; choose read and write, or leave the list empty',
    ]);
  });
});
