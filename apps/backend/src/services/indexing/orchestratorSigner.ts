import { createRequestSigner, type RequestSigner } from '@xyne/orchestrator';
import { config } from '@/config/env';

let signer: RequestSigner | null | undefined;

/**
 * This process's signer for its requests to the orchestrator (ORCHESTRATOR_CALLER, ORCHESTRATOR_SIGNING_KEY), or null
 * when it has no key and sends ORCHESTRATOR_TOKEN alone.
 */
export function orchestratorSigner(): RequestSigner | null {
  if (signer === undefined) {
    const { orchestratorCaller: caller, orchestratorSigningKey: key } = config.vespa;
    signer = caller && key ? createRequestSigner(caller, key) : null;
  }
  return signer;
}
