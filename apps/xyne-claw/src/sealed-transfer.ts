/**
 * Moving a sealed session to another owner (a conversation forked into another thread,
 * or into another user's private copy).
 *
 * Sealed transcripts open only for the org / user / agent / conversation they were sealed
 * for, so a plain copy of the session dir would be unreadable to the target. With a
 * transfer token claw-auth signed for exactly this source and target, every sealed chunk in
 * the copy is re-sealed by xyne-claw-encryption; the plaintext never reaches this process.
 * Paths are kept: transcript entries stay `transcript/<id>/…`. Saved tool results aren't
 * here: the data plane keeps them by name and copies them, with the references, when
 * claw-auth asks (refs/copy `files`).
 */

import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { chunkPath, resealChunks } from "./encryption-client.js";
import { readSealedLines, recordPath, SEALED_SESSION_EXT, writeSealedLines } from "./sealed-session.js";

const MAX_WALK_ENTRIES = 20_000;

/** Every sealed transcript under a session dir, at any depth (subagents too). */
export async function findSealedSessionFiles(dir: string): Promise<string[]> {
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
async function resealTranscript(path: string, transferToken: string): Promise<void> {
  const lines = await readSealedLines(path);
  const entries = lines.map((l) => ({ path: recordPath(l.meta.i), chunks: l.sealed.split(" ").filter(Boolean) }));
  const moved = await resealChunks(
    transferToken,
    entries.flatMap((e) => e.chunks.map((ciphertext, i) => ({ path: chunkPath(e.path, i, e.chunks.length), ciphertext }))),
  );
  let at = 0;
  await writeSealedLines(path, lines.map((l, i) => ({ meta: l.meta, sealed: moved.slice(at, (at += entries[i]!.chunks.length)).join(" ") })));
}

/** Re-seal every sealed transcript under `dir` (a copy of another owner's session) for the target owner. */
export async function resealSessionDir(dir: string, transferToken: string): Promise<number> {
  const files = await findSealedSessionFiles(dir);
  for (const file of files) await resealTranscript(file, transferToken);
  return files.length;
}
