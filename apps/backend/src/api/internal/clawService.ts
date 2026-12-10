import { SERVICE_ASSERTION_HEADER, verifyServiceAssertion } from '@/claw/serviceAuth';
import { ContractError, type CheckInput } from '@/framework/api';

/** claw-auth's signed service assertion (claw/serviceAuth.ts): the Claw routes take no shared key. */
export async function clawService(input: CheckInput<unknown>): Promise<void> {
  const result = await verifyServiceAssertion(input.headers[SERVICE_ASSERTION_HEADER], input.route.method, input.route.path, ['xyne-claw-auth']);
  if (!result.ok) {
    throw new ContractError(result.status, { error: result.status === 503 ? 'Service unavailable' : 'Unauthorized' });
  }
}
