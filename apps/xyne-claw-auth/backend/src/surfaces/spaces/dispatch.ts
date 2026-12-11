/**
 *
 * Human explanation of this file :
 *
 * The one door a Spaces run goes through.
 *
 * dispatchSpacesRun  -> start a run, get a sessionId back
 * prepareSpacesRun   -> the same, but stop at the prepared run so the caller
 *                       can open the SSE stream itself
 *
 * The checks themselves are NOT here. They live in lib/run-boundary.ts, because
 * the credential-bearing v2 endpoint needs the same ones and a second copy would
 * be two things that must agree forever. This file is what stays
 * surface-specific: the Spaces names its callers use, and the Spaces-shaped
 * input they pass. Everything it does is delegate.
 *
 * See lib/run-boundary.ts for what the door checks and why the value checks on
 * eventType and triggerSource are not merely field-name checks.
 *
 */

import {
  prepareBoundedRun,
  startBoundedRun,
  type BoundedPrepareResult,
  type BoundedRunInput,
  type BoundedRunResult,
} from "../../lib/run-boundary.js";

export { GATED_BODY_FIELDS } from "../../lib/run-boundary.js";
/**
 * The Spaces surface's name for the door's answer without a dispatch, for the
 * chat surfaces that own their own SSE transport. Same checks, same order.
 */
export { authorizeBoundedRun as authorizeSpacesRun, type BoundedAuthorization as SpacesAuthorization } from "../../lib/run-boundary.js";
export type { RunSubject } from "../../lib/run-boundary.js";

/** The Spaces surface's name for a bounded run-start. Identical shape. */
export type SpacesDispatchInput = BoundedRunInput;
export type SpacesDispatchResult = BoundedRunResult;
export type SpacesPrepareResult = BoundedPrepareResult;

export async function dispatchSpacesRun(input: SpacesDispatchInput): Promise<SpacesDispatchResult> {
  return startBoundedRun(input);
}

export async function prepareSpacesRun(input: SpacesDispatchInput): Promise<SpacesPrepareResult> {
  return prepareBoundedRun(input);
}
