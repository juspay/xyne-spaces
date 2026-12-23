import { pushListProblems } from '../../../../../packages/xyne-claw-shared/src/git-scope/push-branches';
import type { SandboxRepoAccess } from './sandboxEnvironmentRequestsService';

/**
 * Why a repository's branches to push would be refused, each reason in plain words, by the rules claw-auth and the
 * approval screen use (pushListProblems): `"*" must be …`, `at most 32 branches`, a list on a read only repository.
 * `branch` is the repository's own branch, which no list may cover. None when the list can be sent. claw-auth checks
 * it again.
 */
export function pushBranchReasons(
  access: SandboxRepoAccess,
  push: readonly string[],
  branch: string,
): string[] {
  return pushListProblems([...push], access, branch.trim() || undefined).map(problem => {
    const at = /^push\.(\d+): /.exec(problem);
    if (at) return `"${push[Number(at[1])] ?? ''}" ${problem.slice(at[0].length)}`;
    return problem.replace(/^push: /, '');
  });
}
