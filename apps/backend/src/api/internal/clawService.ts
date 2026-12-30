import { SERVICE_ASSERTION_HEADER, verifyServiceAssertion } from '@/claw/serviceAuth';
import { ContractError, type CheckInput } from '@/framework/api';
import { authSessionService } from '@/services/authSessionService';
import { CLAW_USER_TOKEN_HEADER, clawUserTokenClaims, type ClawUserClaims } from '@/services/clawUserToken';

/** claw-auth's signed service assertion (claw/serviceAuth.ts): the Claw routes take no shared key. */
export async function clawService(input: CheckInput<unknown>): Promise<void> {
  await checkClaw(input);
}

/** The options of a route whose body names whom the call is for: claw-auth's assertion must have signed that body too (`bh`). */
export const clawSignedBody = {
  keepRawBody: { jsonLimit: '100kb', urlencodedLimit: '100kb' },
  checks: { clawService: (input: CheckInput<unknown>): Promise<void> => checkClaw(input, input.rawBody ?? Buffer.alloc(0)) },
};

/** clawSignedBody for a route that acts for a person: `access.clawUser` is who the Claw user token (CLAW_USER_TOKEN_HEADER) names. */
export const clawForUser = {
  ...clawSignedBody,
  checks: { ...clawSignedBody.checks, clawUser },
};

/** The person of the call's Claw user token, minted here for their run or click, while the login it came from is active. */
async function clawUser(input: CheckInput<unknown>): Promise<ClawUserClaims> {
  const token = input.headers[CLAW_USER_TOKEN_HEADER];
  const claims = typeof token === 'string' ? clawUserTokenClaims(token) : undefined;
  if (!claims || (claims.sid && !(await authSessionService.findActiveAsOwner(claims.sid, claims)))) {
    throw new ContractError(401, { error: 'Unauthorized' });
  }
  return claims;
}

async function checkClaw(input: CheckInput<unknown>, body?: Buffer): Promise<void> {
  const result = await verifyServiceAssertion(input.headers[SERVICE_ASSERTION_HEADER], input.route.method, input.route.path, ['xyne-claw-auth'], body && { body });
  if (!result.ok) {
    throw new ContractError(result.status, { error: result.status === 503 ? 'Service unavailable' : 'Unauthorized' });
  }
}
