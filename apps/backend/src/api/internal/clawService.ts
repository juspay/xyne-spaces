import { SERVICE_ASSERTION_HEADER, verifyServiceAssertion } from '@/auth/core/s2s/serviceAssertion';
import { ContractError, type CheckInput } from '@/framework/api';

/** claw-auth's signed service assertion (auth/core/s2s/serviceAssertion.ts): the Claw routes take no shared key. */
export async function clawService(input: CheckInput<unknown>): Promise<void> {
  await checkClaw(input);
}

/** The options of a route whose body names whom the call is for: claw-auth's assertion must have signed that body too (`bh`). */
export const clawSignedBody = {
  keepRawBody: { jsonLimit: '100kb', urlencodedLimit: '100kb' },
  checks: { clawService: (input: CheckInput<unknown>): Promise<void> => checkClaw(input, input.rawBody ?? Buffer.alloc(0)) },
};

async function checkClaw(input: CheckInput<unknown>, body?: Buffer): Promise<void> {
  const result = await verifyServiceAssertion(input.headers[SERVICE_ASSERTION_HEADER], input.route.method, input.route.path, ['xyne-claw-auth'], body && { body });
  if (!result.ok) {
    throw new ContractError(result.status, { error: result.status === 503 ? 'Service unavailable' : 'Unauthorized' });
  }
}
