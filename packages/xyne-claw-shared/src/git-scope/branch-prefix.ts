/**
 *
 * Human explanation of this file :
 *
 * branchPrefix -> the conversation's own claw/<tag>/: what a sandbox may push when its profile names no branches
 *
 * Why this is its own file : it hashes with node:crypto, and push-branches.ts must stay usable in a browser (the
 * dashboard's request form reads repos.ts, which reads push-branches.ts). The runtime imports it from the package.
 */

import { createHash } from "node:crypto";

/**
 * The branches a conversation's sandbox may push when its profile names none: "claw/<tag>/", the tag a hash
 * of the conversation, so no id shows in a branch name and one conversation's sandbox can't move or delete
 * another's branches. claw-auth signs `${prefix}*`; the runtime tells the agent the same prefix.
 */
export function branchPrefix(conversation: string): string {
  return `claw/${createHash("sha256").update(`claw-branch\n${conversation}`).digest("hex").slice(0, 10)}/`;
}
