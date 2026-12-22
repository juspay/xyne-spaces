/**
 * Work done for one person outside a request (a queue job, a cron, a webhook a service signed)
 * runs as that person (acl/principal.ts). Inside a request already acting as them, it just runs.
 * Under a service principal it switches to the person: only pass an identity that service
 * verified or signed (a job's owner, a Spaces-signed event), never one a caller typed. Inside a
 * request acting as any other person or run it refuses.
 *
 * One exception, asOwnerOnApproval: a run that stays its owner's, started by another member's
 * approval of the owner's card.
 */
import { currentPrincipal, isSelf, runAs } from "../acl/principal.js";
import { userPrincipal } from "../acl/identity.js";
import type { BrowserRun } from "./transit.js";

/** Acting as this person was refused; the message says why, for the surface to show. */
export class ActAsRefused extends Error {
  constructor(message: string) {
    super(`act-as: ${message}`);
    this.name = "ActAsRefused";
  }
}

/**
 * With no principal at all it switches to the person only for a caller that says it runs outside
 * any request (`background`: a queue job, a cron, a socket listener). A request always has its
 * gate's principal, so no principal there means the context was lost: refused, never "anyone".
 */
export async function asPerson<T>(userId: string, orgId: string | undefined, fn: () => Promise<T>, opts: { background?: boolean } = {}): Promise<T> {
  const p = currentPrincipal();
  if (isSelf(p, userId)) return fn();
  if (p && p.kind !== "service") throw new ActAsRefused(`a ${p.kind} principal may not act as another person`);
  if (!p && !opts.background) throw new ActAsRefused("no principal: only background work acts as a person without one");
  return runAs(await userPrincipal(userId, orgId), fn);
}

/**
 * A run of `ownerId`'s that another person's approval starts: a card the owner's run posted (an
 * automation's write card, which anyone in its org may approve, routes/flow-action.ts, after the
 * owner's card signature checks). The run is still the owner's, so it acts as the owner, but only
 * with the approver's signed click on that card (`approval`), which the data plane checks against
 * the run at start, and only within the approver's own org. Else ActAsRefused.
 */
export async function asOwnerOnApproval<T>(ownerId: string, approval: BrowserRun | undefined, fn: () => Promise<T>): Promise<T> {
  const p = currentPrincipal();
  if (isSelf(p, ownerId)) return fn();
  const signed = approval?.signed;
  if (!approval?.deviceSignature || !signed || !("message" in signed) || !signed.card) {
    throw new ActAsRefused("an approval needs the approver's signed click on the card");
  }
  if (p?.kind !== "user" || !p.orgId) throw new ActAsRefused("only a signed-in person approves a card for its owner");
  const owner = await userPrincipal(ownerId, undefined);
  if (owner.kind !== "user" || owner.orgId !== p.orgId) throw new ActAsRefused("the card's owner is not in the approver's org");
  return runAs(owner, fn);
}
