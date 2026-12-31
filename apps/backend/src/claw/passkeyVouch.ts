/**
 * Spaces' vouch for a user's first Claw passkey (xyne-claw-encryption plane/devices.rs).
 *
 * The data plane keeps the user's passkeys and accepts the first one only on Spaces' word,
 * never claw-auth's: a token Spaces signs for the signed-in person, naming the person, their
 * email, the new passkey and the data plane's register challenge. claw-auth only carries it. The
 * data plane then emails that address a code before it saves the passkey.
 *
 * Claims: iss "xyne-spaces", aud "xyne-claw-data-plane", typ "claw-passkey-vouch+jwt",
 * prp "claw-first-passkey", chal <challenge>, pk <the passkey: SHA-256 hex of its attestation
 * object>, email <the person's>, sub <Spaces user id>, om <org member id: the
 * person>, ids <that person's Spaces user ids in this workspace>, cids <the Claw user ids
 * bound to that person (bindClawUser)>, auth_time <sign-in>, iat, exp (iat + 5 min), jti.
 * Claw's user id must be in `ids` (older users, whose Claw id is their Spaces id) or `cids`.
 *
 * Claw user ids are claw-auth's own (`claw-user-<uuid>`), so Spaces learns them once:
 * claw-auth binds the id on the person's own live session before their first passkey,
 * signed as claw-auth. A binding is never moved to another person.
 */

import { randomUUID } from 'crypto';
import { z } from 'zod';
import { db } from '@/database/client';
import { AuthSessionStatus } from '@/auth/core/sessions/authSessionService';
import { DATA_PLANE_AUDIENCE, SPACES_ISSUER, signSpacesJwt } from '../auth/core/s2s/es256';

const VOUCH_TYP = 'claw-passkey-vouch+jwt';
const LIFETIME_SECONDS = 300;

export const VouchBody = z.object({
  challenge: z.base64url().min(16).max(128),
  passkey: z.string().regex(/^[0-9a-f]{64}$/),
});
export const BindBody = z.object({ clawUserId: z.string().min(1).max(128).regex(/^[\w-]+$/) });

type SignedInUser = { id: string; memberId: string; sid?: string };

export type VouchResult =
  | { ok: true; spacesVouch: string }
  | { ok: false; status: number; error: 'sign-in-again' | 'not-configured' };

export type BindResult = { ok: true } | { ok: false; status: number; error: 'sign-in-again' | 'bound-to-another-person' };

/** The user's session `sid`, while it is active: of any age, since the emailed code follows. */
async function activeSession(user: SignedInUser): Promise<{ createdAt: Date; orgId: string } | null> {
  const session = user.sid
    ? await db.authSession.findFirst({
        where: { id: user.sid, orgMemberId: user.memberId, status: AuthSessionStatus.ACTIVE, refreshTokenExpiry: { gt: new Date() } },
        select: { createdAt: true, orgId: true },
      })
    : null;
  return session ?? null;
}

/**
 * Bind Claw user `clawUserId` to the signed-in person, once. Already bound to this person: fine.
 * Bound to someone else: refused, never moved.
 */
export async function bindClawUser(user: SignedInUser, clawUserId: string): Promise<BindResult> {
  const session = await activeSession(user);
  if (!session) return { ok: false, status: 403, error: 'sign-in-again' };
  // Runs as the signed-in person: the binding ACL shows only their own bindings and lets them
  // bind only to themselves, so an id bound to someone else reads as missing and its insert
  // hits the unique key.
  const mine = await db.clawUserBinding.findUnique({ where: { clawUserId }, select: { orgMemberId: true } });
  if (mine) return { ok: true };
  try {
    await db.clawUserBinding.create({ data: { clawUserId, orgMemberId: user.memberId, orgId: session.orgId, spacesUserId: user.id } });
    return { ok: true };
  } catch (err) {
    if ((err as { code?: string }).code !== 'P2002') throw err;
    // Two binds at once by this person, or the id is someone else's.
    const now = await db.clawUserBinding.findUnique({ where: { clawUserId }, select: { orgMemberId: true } });
    return now ? { ok: true } : { ok: false, status: 409, error: 'bound-to-another-person' };
  }
}

/** The vouch for `passkey`, made for `challenge`, for the user signed in with session `sid`. */
export async function mintPasskeyVouch(user: SignedInUser, { challenge, passkey }: z.infer<typeof VouchBody>): Promise<VouchResult> {
  const session = await activeSession(user);
  if (!session) {
    return { ok: false, status: 403, error: 'sign-in-again' };
  }
  // As the signed-in person: their org membership (its email is the one they sign in with), their
  // user row in this workspace, and the Claw ids bound to them.
  const [member, people, bound] = await Promise.all([
    db.orgMember.findUnique({ where: { memberId: user.memberId }, select: { email: true } }),
    db.user.findMany({ where: { orgMemberId: user.memberId, status: 'ACTIVE' }, select: { id: true } }),
    db.clawUserBinding.findMany({ where: { orgMemberId: user.memberId }, select: { clawUserId: true } }),
  ]);
  const now = Math.floor(Date.now() / 1000);
  // this is construction of payload
  // that browser can send to the claw
  // data plane will check this and register the first key
  const spacesVouch = signSpacesJwt(
    {
      iss: SPACES_ISSUER,
      aud: DATA_PLANE_AUDIENCE,
      sub: user.id,
      om: user.memberId,
      ids: people.map((p) => p.id),
      cids: bound.map((b) => b.clawUserId),
      prp: 'claw-first-passkey',
      chal: challenge,
      pk: passkey,
      email: member?.email,
      auth_time: Math.floor(session.createdAt.getTime() / 1000),
      iat: now,
      exp: now + LIFETIME_SECONDS,
      jti: randomUUID(),
    },
    VOUCH_TYP
  );
  return spacesVouch ? { ok: true, spacesVouch } : { ok: false, status: 503, error: 'not-configured' };
}
