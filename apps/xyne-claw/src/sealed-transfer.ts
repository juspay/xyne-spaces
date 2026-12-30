/**
 * Moving a sealed session to another conversation of the same user and agent (a conversation
 * forked into another thread).
 *
 * Sealed transcripts open only for the org / user / agent / conversation they were sealed
 * for, so a plain copy of the session dir would be unreadable to the target. With a
 * transfer token claw-auth signed for exactly this source and target, and the user's device
 * signature for the fork, every sealed chunk in the copy is re-sealed: the data plane checks
 * the signature and has xyne-claw-encryption re-seal it; the plaintext never reaches this process.
 * Paths are kept: transcript entries stay `transcript/<id>/…`. Saved tool results aren't
 * here: the data plane keeps them by name and copies them, with the references, when the
 * clone asks (encryption-client.ts forkRefs).
 */

import { readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { chunkPath, resealChunks } from "./encryption-client.js";
import { createLogger } from "./logger.js";
import { readSealedLines, recordPath, SEALED_SESSION_EXT, writeSealedLines } from "./sealed-session.js";

const log = createLogger("sealed-transfer");
const MAX_WALK_ENTRIES = 20_000;

/** Every sealed transcript under a session dir, at any depth (subagents too). */
async function findSealedSessionFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  let seen = 0;
  const walk = async (d: string, depth: number): Promise<void> => {
    if (depth > 8) return;
    const entries = await readdir(d, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (++seen > MAX_WALK_ENTRIES) throw new Error(`session dir ${dir} is too large to re-seal`);
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p, depth + 1);
      else if (e.isFile() && e.name.endsWith(SEALED_SESSION_EXT)) out.push(p);
    }
  };
  await walk(dir, 0);
  return out;
}

/** Re-seal a transcript's lines (`<shape>\t<chunk> <chunk>…`, each entry under `transcript/<id>`). */
async function resealTranscript(path: string, transferToken: string, deviceSignature: string): Promise<void> {
  const lines = await readSealedLines(path);
  const entries = lines.map((l) => ({ path: recordPath(l.meta.i), chunks: l.sealed.split(" ").filter(Boolean) }));
  const moved = await resealChunks(
    transferToken,
    deviceSignature,
    entries.flatMap((e) => e.chunks.map((ciphertext, i) => ({ path: chunkPath(e.path, i, e.chunks.length), ciphertext }))),
  );
  let at = 0;
  await writeSealedLines(path, lines.map((l, i) => ({ meta: l.meta, sealed: moved.slice(at, (at += entries[i]!.chunks.length)).join(" ") })));
}

/**
 * Re-seal every sealed transcript under `dir` (a copy of a forked session) for the target conversation.
 * A subagent's that can't be is left out, and a follow-up to it starts anew: another person's run may
 * have sealed it, in a thread they share. Without the session's own there is no fork.
 */
export async function resealSessionDir(dir: string, transferToken: string, deviceSignature: string): Promise<number> {
  const files = await findSealedSessionFiles(dir);
  let moved = 0;
  for (const file of files) {
    try {
      await resealTranscript(file, transferToken, deviceSignature);
      moved++;
    } catch (err) {
      if (dirname(file) === dir) throw err;
      log.warn(`a subagent's transcript could not be re-sealed and is left out of the fork: ${err instanceof Error ? err.message : String(err)}`);
      await rm(file, { force: true });
    }
  }
  return moved;
}
