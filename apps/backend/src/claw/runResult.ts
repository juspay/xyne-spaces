/**
 * A run Spaces starts for a waiting step, and the answer that comes back for it.
 *
 * - Out: Spaces' note for the run names the step (`res`, claw/events.ts mintOwnRunToken): the
 *   callback's path, its one-time run id, and whether the step wants JSON. Claw's data plane seals
 *   the run's answer for that step only.
 * - Back: the data plane signs what it sealed (checked in api/internal/clawService.ts). Header `x-claw-result-ticket: <JWT>`, typ
 *   "claw-run-result+jwt", claims { iss "xyne-claw-data-plane", aud "xyne-spaces-api", ws, path,
 *   run, bh, iat, exp (+5 min), jti }: `bh` is the SHA-256 (hex) of the body's exact bytes.
 */
/** The callbacks that take an encrypted answer. The data plane has the same list (plane/spaces_result.rs ROUTES). */
const RESULT_PATH = /^\/api\/internal\/(?:workflows-v2\/claw-callback\/[^/]+|automations\/claw-callback\/[^/]+\/[^/]+|email\/autodraft-callback\/[^/]+\/[^/]+)$/;

/** The step a run answers, as its note names it. */
export interface ResultTarget {
  path: string;
  run: string;
  json: boolean;
}

/** The step behind `callbackUrl`; undefined for a callback that takes no encrypted answer. */
export function resultTargetOf(callbackUrl: string | undefined): ResultTarget | undefined {
  if (!callbackUrl || !URL.canParse(callbackUrl)) return undefined;
  const { pathname, searchParams } = new URL(callbackUrl);
  const run = searchParams.get('runId');
  return run && RESULT_PATH.test(pathname) ? { path: pathname, run, json: searchParams.get('output') === 'json' } : undefined;
}
