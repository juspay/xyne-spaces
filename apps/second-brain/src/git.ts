// Every build commits the brain folder, so every page rewrite can be diffed or rolled back
// (design decision "current-vs-history").
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureBrain } from "./store.js";

function git(root: string, args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}

/** Commit everything that changed in the user's brain. Returns the short sha, or null when nothing changed. */
export function commitBrain(userId: string, message: string): string | null {
  const root = ensureBrain(userId).root;
  try {
    if (!existsSync(join(root, ".git"))) {
      git(root, ["init", "-q"]);
      writeFileSync(join(root, ".gitignore"), ".brain/*.tmp\n.obsidian/workspace*.json\n");
    }
    git(root, ["add", "-A"]);
    if (!git(root, ["status", "--porcelain"]).trim()) return null;
    git(root, ["-c", "user.name=Second Brain", "-c", "user.email=second-brain@localhost", "commit", "-q", "-m", message.slice(0, 500)]);
    return git(root, ["rev-parse", "--short", "HEAD"]).trim();
  } catch (e) {
    console.warn(`brain commit failed for ${userId}: ${(e as Error).message.split("\n")[0]}`);
    return null;
  }
}
