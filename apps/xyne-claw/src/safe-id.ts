import path from "node:path";
import { isTempSessionDirName } from "./debug/keys.js";

// sessionId / conversationId / agentSlug all end up in filesystem paths
// (workspace dir, session dir, debug dumps) and in the claw-auth callback URL
// path. Restrict them to the same conservative charset claw-auth's
// isSafeConversationId uses — no separators, no dots, so no traversal.
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function isSafeId(id: string): boolean {
  return SAFE_ID_RE.test(id);
}

/** isSafeId for an id built from others (`<conversation>__branch__<message>`): longer, still one path
 *  segment, and not named like the copies the session store puts aside (`<id>.stale-<time>`). */
export function isSafeDerivedId(id: string): boolean {
  return /^(?!\.)[A-Za-z0-9._-]{1,255}$/.test(id) && !isTempSessionDirName(id);
}

/** An idempotency key, which names an object: some hold `:` (`slash:<team>:<channel>:<ts>`) or a provider's id with a `/` in it. */
export function isSafeObjectKey(key: string): boolean {
  return key.length <= 512 && !/[\\\u0000-\u001f\u007f]/.test(key) && key !== "" && !key.startsWith("/") && key.split("/").every((part) => part !== "." && part !== "..");
}

/** The folder `name` directly in `root`, as an absolute path. Throws for a name with anything but the characters of our ids. */
export function childDir(root: string, name: string): string {
  const base = path.resolve(root);
  const dir = path.resolve(base, name);
  if (!/^[A-Za-z0-9._-]+$/.test(name) || !dir.startsWith(base + path.sep)) throw new Error("not a name of a directory here");
  return dir;
}
