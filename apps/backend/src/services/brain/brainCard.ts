/**
 * The person's brain card (brain-ingest-flow.md, step C): whenever their brain items change,
 * claw-auth is asked to post or update their one card in their DM with the Brain agent. The card
 * always shows one state: waiting (with **Build all**), building (progress per item), done,
 * partly failed (**Retry**), stopped (**Continue**) or up to date (brainCardStatus.ts gathers it;
 * claw-auth lib/brain-card.ts posts it as the agent and remembers the message).
 *
 * Every process that changes the inbox calls registerBrainCardListener() at startup (the API server
 * in index.ts, the file worker in worker.ts). Changes for one person within a moment are sent once,
 * with the status read when the send goes out. Off without ENABLE_BRAIN_INGEST or Claw; a failure
 * is logged, never thrown into the inbox change.
 */
import { config } from '@/config/env';
import { BOT_NOTE_HEADER, personBotNote } from '@/auth/core/tokens/claw/botNote';
import { serviceAuthHeaders } from '@/auth/core/s2s/signedCalls';
import { spacesCanSign } from '@/auth/core/s2s/serviceKeys';
import { logger } from '@/utils/logger';
import { brainCardStatus } from './brainCardStatus';
import { onInboxChanged } from './brainInbox';

/** How long changes for one person are gathered before the card is sent. */
const CARD_DEBOUNCE_MS = 2_000;
const CARD_TIMEOUT_MS = 20_000;

/** The claw-auth route that posts or updates the card (Spaces service assertion). */
export function brainCardUrl(): string {
  return `${config.xyneClaw.authUrl.replace(/\/+$/, '')}/claw/api/v1/internal/brain-card`;
}

function cardEnabled(): boolean {
  return config.vespa.brainIngestEnabled && config.xyneClaw.enabled && !!config.xyneClaw.authUrl && spacesCanSign();
}

/** Read the person's counts now and send them to claw-auth. Never throws. */
export async function sendBrainCard(ownerUserId: string, workspaceId: string): Promise<void> {
  if (!cardEnabled()) return;
  try {
    const countedAt = Date.now();
    const status = await brainCardStatus(ownerUserId, workspaceId);
    const url = brainCardUrl();
    // Spaces lets the Brain agent post only with its note; claw-auth keeps this one for the card's later redraws.
    const note = personBotNote({ id: ownerUserId, workspaceId });
    const body = JSON.stringify({ spacesUserId: ownerUserId, workspaceId, countedAt, ...status });
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...serviceAuthHeaders('xyne-claw-auth', 'POST', url, body), ...(note ? { [BOT_NOTE_HEADER]: note } : {}) },
      body,
      signal: AbortSignal.timeout(CARD_TIMEOUT_MS),
    });
    if (!res.ok) {
      const answer = (await res.text().catch(() => '')).slice(0, 300);
      logger.warn('[brain] brain card not posted', { ownerUserId, workspaceId, status: res.status, body: answer });
    }
  } catch (error) {
    logger.warn('[brain] brain card request failed', {
      ownerUserId,
      workspaceId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

const pending = new Map<string, ReturnType<typeof setTimeout>>();

/** Send the person's card once their changes settle (a backfill adds many items in a row). */
export function scheduleBrainCard(ownerUserId: string, workspaceId: string): void {
  if (!cardEnabled()) return;
  const key = `${workspaceId}:${ownerUserId}`;
  const prior = pending.get(key);
  if (prior) clearTimeout(prior);
  const timer = setTimeout(() => {
    pending.delete(key);
    void sendBrainCard(ownerUserId, workspaceId);
  }, CARD_DEBOUNCE_MS);
  timer.unref?.();
  pending.set(key, timer);
}

let registered = false;

/** Update the person's card whenever their inbox changes. Call once at startup; a repeat call does nothing. */
export function registerBrainCardListener(): void {
  if (registered) return;
  registered = true;
  onInboxChanged(async (ownerUserId, workspaceId) => scheduleBrainCard(ownerUserId, workspaceId));
}
