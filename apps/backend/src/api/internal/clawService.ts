import { DATA_PLANE_ISSUER, dataPlanePublicKey, SPACES_API_AUDIENCE, bodyHash, verifyEs256 } from '@/claw/jwt';
import { SERVICE_ASSERTION_HEADER, verifyServiceAssertion } from '@/claw/serviceAuth';
import { ContractError, type CheckInput } from '@/framework/api';
import { logger } from '@/utils/logger';

/** claw-auth's signed service assertion (claw/serviceAuth.ts): the Claw routes take no shared key. */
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

/** The data plane's word for a run result it sealed (claw/runResult.ts). */
const RESULT_TICKET_HEADER = 'x-claw-result-ticket';
const RESULT_TICKET_TYP = 'claw-run-result+jwt';
const MAX_TICKET_SECONDS = 300;

/**
 * The access check of a callback that takes an encrypted answer: `find` names the waiting run, and
 * the data plane's ticket must be for this body, that run and its workspace. 403 otherwise.
 */
export const answeredBy = (find: (input: CheckInput<unknown>) => Promise<{ workspaceId: string }>) =>
  async (input: CheckInput<unknown>): Promise<{ workspaceId: string }> => {
    const run = await find(input);
    const ticket = verifyEs256(input.headers[RESULT_TICKET_HEADER], dataPlanePublicKey, {
      issuer: DATA_PLANE_ISSUER,
      audience: SPACES_API_AUDIENCE,
      typ: RESULT_TICKET_TYP,
      maxLifetimeSeconds: MAX_TICKET_SECONDS,
    });
    const { runId } = input.query as { runId?: string };
    const reason = typeof ticket === 'string' ? ticket
      : ticket.payload.ws !== run.workspaceId || ticket.payload.path !== input.route.path || ticket.payload.run !== runId ? 'another-step'
      : !input.rawBody || ticket.payload.bh !== bodyHash(input.rawBody) ? 'another-body'
      : undefined;
    if (reason) {
      logger.warn('[claw] a run result was refused', { reason, path: input.route.path });
      throw new ContractError(403, { success: false, error: 'result not signed for this step' });
    }
    return run;
  };

/** Its body's bytes are kept for the ticket's hash. */
export const signedResultBody = { keepRawBody: { jsonLimit: '10mb', urlencodedLimit: '100kb' } };
