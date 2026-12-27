/**
 * The Digital Twin's rows (proposed memories, pipeline events) hold markers: the data plane seals
 * their texts for the twin's owner, under one conversation id no chat has, and opens them only for
 * the owner's browser, with its device signature (POST /digital-twin/twin-memory/open).
 */
import { randomUUID } from "node:crypto";
import { TWIN_TEXTS_CONVERSATION } from "xyne-claw-shared/text-refs";
import { currentPrincipal, isPersonInOrg, type PersonInOrg } from "../acl/principal.js";
import { DataPlaneError, openForBrowser, sealHeld, sealHeldJson, type HeldOwner } from "./data-plane.js";
import { runEncryptionScopeToken } from "./encryption-scope-token.js";
import type { TransitKey } from "./transit.js";
import { resolveCanonicalUserIdOrSelf } from "./users-jit.js";

async function ownerOf(p: PersonInOrg): Promise<HeldOwner> {
  return { orgId: p.orgId, userId: await resolveCanonicalUserIdOrSelf(p.userId), conversationId: TWIN_TEXTS_CONVERSATION };
}

/** The acting person: a twin's row is only ever written as its owner. */
async function actingOwner(): Promise<HeldOwner> {
  const p = currentPrincipal();
  if (!isPersonInOrg(p)) throw new Error("twin-texts: no person in an org to seal for");
  return ownerOf(p);
}

export const sealTwinTexts = async (texts: string[]): Promise<string[]> => (texts.length ? sealHeld(await actingOwner(), texts, "held") : []);

export const sealTwinJson = async (value: unknown): Promise<{ sealedJson: string }> => sealHeldJson(await actingOwner(), value, "held");

/** `refs` of `p`'s own twin rows, sealed to their browser's `key`. */
export async function openTwinRefs(p: PersonInOrg, refs: string[], key: TransitKey, deviceSignature: string): Promise<Record<string, unknown>> {
  const token = runEncryptionScopeToken({ sessionId: `open-${randomUUID()}`, ...(await ownerOf(p)), ttlSeconds: 120 });
  if (!token) throw new DataPlaneError(503, "Encryption is not configured");
  return openForBrowser(token, refs, key, deviceSignature);
}
