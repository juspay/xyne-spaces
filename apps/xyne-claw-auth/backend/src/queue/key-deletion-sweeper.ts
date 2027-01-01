/** The keys of deleted conversations that couldn't go at once (lib/vault-shred.ts): tried again when due. */
import { runAs } from "../acl/principal.js";
import { servicePrincipal, userPrincipalIn } from "../acl/identity.js";
import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import { errMsg } from "../lib/errors.js";
import { FIRST_RETRY_MS, deleteNotedKey } from "../lib/vault-shred.js";
import { createLogger } from "../logger.js";

const log = createLogger("key-deletion-sweeper");
const BATCH = 50;

let timer: NodeJS.Timeout | undefined;
let sweeping = false;

/** The keys that are due, each as the person whose chat it was. */
export async function deleteDueKeys(): Promise<void> {
  if (sweeping || !CONFIG.clawEncryptionUrl) return;
  sweeping = true;
  try {
    const due = await runAs(servicePrincipal("scheduler"), () =>
      prisma.conversationKeyDeletion.findMany({ where: { nextTryAt: { lte: new Date() } }, orderBy: { nextTryAt: "asc" }, take: BATCH }));
    for (const note of due) {
      // Also for one who has left the org since: what they deleted stays deleted.
      await runAs(await userPrincipalIn(note.userId, note.orgId), () => deleteNotedKey(note));
    }
  } catch (err) {
    log.warn(`[key-deletion-sweeper] sweep failed: ${errMsg(err)}`);
  } finally {
    sweeping = false;
  }
}

export function initKeyDeletionSweeper(): void {
  timer ??= setInterval(() => void deleteDueKeys(), FIRST_RETRY_MS);
  timer.unref();
}

export function closeKeyDeletionSweeper(): void {
  clearInterval(timer);
  timer = undefined;
}
