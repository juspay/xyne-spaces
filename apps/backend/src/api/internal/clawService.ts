import { SERVICE_ASSERTION_HEADER, verifyServiceAssertion } from '@/claw/serviceAuth';
import { ContractError, type CheckInput } from '@/framework/api';

/** claw-auth's signed service assertion (claw/serviceAuth.ts): the Claw routes take no shared key. A body it signed (`bh`) must be the one received. */
export async function clawService(input: CheckInput<unknown>): Promise<void> {
  await checkClaw(input, { received: input.rawBody ?? Buffer.alloc(0) });
}

/** The options of a route whose body names whom the call is for: claw-auth's assertion must have signed that body too (`bh`). */
export const clawSignedBody = {
  keepRawBody: { jsonLimit: '100kb', urlencodedLimit: '100kb' },
  checks: { clawService: (input: CheckInput<unknown>): Promise<void> => checkClaw(input, { body: input.rawBody ?? Buffer.alloc(0) }) },
};

async function checkClaw(input: CheckInput<unknown>, bytes: { body: Buffer } | { received: Buffer }): Promise<void> {
  const result = await verifyServiceAssertion(input.headers[SERVICE_ASSERTION_HEADER], input.route.method, input.route.path, ['xyne-claw-auth'], bytes);
  if (!result.ok) {
    throw new ContractError(result.status, { error: result.status === 503 ? 'Service unavailable' : 'Unauthorized' });
  }
}
