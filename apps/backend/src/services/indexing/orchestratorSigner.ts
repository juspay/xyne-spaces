import { createRequestSigner, type RequestSigner } from '@xyne/orchestrator';
import { config } from '@/config/env';

function createSigner(): RequestSigner | null {
  const { orchestratorCaller: caller, orchestratorSigningKey: key } = config.vespa;
  if (!caller || !key) {
    return null;
  }
  try {
    return createRequestSigner(caller, key);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`ORCHESTRATOR_CALLER or ORCHESTRATOR_SIGNING_KEY is not valid: ${reason}`);
  }
}

/** Made when the process starts, so a bad name or key stops the start instead of failing every search. */
const signer = createSigner();

/**
 * This process's signer for its requests to the orchestrator (ORCHESTRATOR_CALLER, ORCHESTRATOR_SIGNING_KEY), or null
 * when it has no key and sends ORCHESTRATOR_TOKEN alone.
 */
export function orchestratorSigner(): RequestSigner | null {
  return signer;
}
