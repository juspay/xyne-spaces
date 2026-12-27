/**
 * Authentication for calls claw-auth makes to the xyne-claw runtime. No shared
 * key: each call carries a one-shot service assertion signed with claw-auth's
 * own key (lib/service-assertion.ts). claw-auth starts and controls its own runs
 * with plain calls (lib/run-control.ts), not over HTTP.
 */

import { serviceAuthHeaders, serviceSigningConfigured } from "./service-assertion.js";

/** True when claw-auth can sign service assertions (CLAW_SERVICE_PRIVATE_KEY set). */
export function serviceCallsConfigured(): boolean {
  return serviceSigningConfigured();
}

/** Headers for claw-auth → xyne-claw runtime, signing `body` (exactly as it is sent) if given. Throws when claw-auth can't sign. */
export function runtimeAuthHeaders(method: string, url: string, body?: string): Record<string, string> {
  return serviceAuthHeaders("xyne-claw", method, url, body);
}
