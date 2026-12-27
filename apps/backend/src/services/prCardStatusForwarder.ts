// Forwards git-host PR status changes to xyne-claw-auth so the PR card an agent
// posted in its Spaces thread follows the PR (shared by the GitHub and Bitbucket
// webhook services).

import { config } from '@/config/env';
import { sanitizeForLog } from '@/git-providers/github/apis';
import { serviceAuthHeaders } from '@/claw/serviceAuth';
import { workspaceQuery } from '@/claw/workspaceFacts';
import { logger } from '@/utils/logger';

/** The PR card statuses a webhook can drive (subset of PrStatus in xyne-claw-shared/flow/pr-flow.ts). */
export type PrCardStatus = 'created' | 'merged' | 'declined' | 'deleted';

export interface PrCardStatusEvent {
  /** The workspace the git webhook is for: only a card of its org is updated. */
  workspaceId: string;
  provider: 'github' | 'bitbucket';
  status: PrCardStatus;
  prUrl: string;
  number: number;
  /** "owner/repo" (github) or "PROJECT/repo" (bitbucket). */
  repo: string;
  /** Current PR title, so a renamed PR renames its card too. */
  title?: string;
  /** Current PR description (prCardDescription). */
  description?: string;
}

/** As many characters of a description as a card gets: a bot message's own limit. */
const MAX_CARD_DESCRIPTION = 10_000;

/** A PR's description as its card's event carries it, or none when it is empty. */
export function prCardDescription(text: string | null | undefined): { description?: string } {
  // A character cut in half at the end is left out.
  const description = text?.trim().slice(0, MAX_CARD_DESCRIPTION).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
  return description ? { description } : {};
}

/**
 * Fire-and-forget POST to claw-auth /webhook/pr-event, which updates the agent's
 * PR card in place — but only if an agent originally posted a card for this PR
 * (matched there via the durable AgentWidgetBinding keyed on the PR URL). Fully
 * decoupled from the ticket sync: it must NEVER block or fail the webhook
 * handler, so it swallows every error. A PR with no agent card ⇒ silent no-op on
 * the claw-auth side.
 */
export function forwardPrCardStatus(ev: PrCardStatusEvent, logPrefix: string): void {
  const base = config.xyneClaw?.webhookUrl;
  if (!base) return; // not wired in this env → skip silently

  const { workspaceId, ...event } = ev;
  const forward = async (): Promise<void> => {
    const url = `${base.replace(/\/+$/, '')}/pr-event?${await workspaceQuery(workspaceId)}`;
    let auth: Record<string, string>;
    try {
      auth = serviceAuthHeaders('xyne-claw-auth', 'POST', url);
    } catch {
      return; // Spaces can't sign in this env → skip silently, like an unwired URL
    }
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...auth },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      logger.warn(
        `${logPrefix} pr-card forward non-OK (HTTP ${res.status}) for PR ${sanitizeForLog(ev.prUrl)}`
      );
    }
  };
  void forward().catch((err) => {
    logger.warn(
      `${logPrefix} pr-card forward failed for PR ${sanitizeForLog(ev.prUrl)}: ${err instanceof Error ? err.message : String(err)}`
    );
  });
}
