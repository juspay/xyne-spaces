// The git gateway's public key: what a typed git org token is encrypted with, so that only the gateway can open it.
// It is part of this dashboard's build (VITE_GIT_ORG_TOKEN_PUBLIC_KEY), never an answer from claw-auth: whoever could
// swap it there could read the next token.
import {
  parseOrgTokenPublicKey,
  type OrgTokenPublicKey,
} from '../../../../../packages/xyne-claw-shared/src/sandbox-env/org-token-box';

/** null: this build has no key, or not a key of the right form. Then no token can be typed. */
export const GIT_ORG_TOKEN_KEY: OrgTokenPublicKey | null = parseOrgTokenPublicKey(
  import.meta.env.VITE_GIT_ORG_TOKEN_PUBLIC_KEY ?? '',
);
