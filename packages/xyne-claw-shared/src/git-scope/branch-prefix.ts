// Apart from push-branches.ts, which browser code uses too: node:crypto isn't there.
import { createHash } from "node:crypto";

/**
 * The branches a conversation's sandbox may push when its profile names none: "claw/<tag>/", the tag a hash
 * of the conversation, so no id shows in a branch name and one conversation's sandbox can't move or delete
 * another's branches. The vault signs `${prefix}*`; the runtime tells the agent the same prefix.
 */
export function branchPrefix(conversation: string): string {
  return `claw/${createHash("sha256").update(`claw-branch\n${conversation}`).digest("hex").slice(0, 10)}/`;
}
