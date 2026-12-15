/**
 * Which resources may use an outbound credential: one check per resource type.
 *
 * The encryption service knows no resource type. Before it opens a credential's login it asks
 * the backend (`POST /internal/outbound/verify`) whether this request, for this resource, may use
 * it. After the one-time request id matches, the check for `resource.type` decides, from the
 * backend's own data: never on the caller's word alone. A type with no check is refused, so a
 * new resource type cannot use credentials until its check is added here.
 *
 * Adding a resource type: one entry below, e.g.
 *   WORKFLOW_EXECUTION: verifyWorkflowStep, // the run is RUNNING, in this workspace, and its step
 *                                           // `resource.part` is configured with credential `name`
 */
import type { OutboundResource } from '@/services/encryption/types';

/** What a check is given: the request as the encryption service was asked for it. */
export interface OutboundResourceQuestion {
  /** The credential's name. */
  name: string;
  credentialId: string;
  orgId: string;
  workspaceId: string;
  purpose: string;
  method: string;
  path: string;
  /** The caller's Istio identity. */
  caller: string;
  resource: OutboundResource;
}

/** Whether `question.resource` may use the credential. Must check the resource in the backend's own data. */
export type OutboundResourceVerifier = (question: OutboundResourceQuestion) => Promise<boolean>;

/** The checks, by resource type. None yet: the first caller adds its type with its check. */
export const outboundResourceVerifiers: Readonly<Record<string, OutboundResourceVerifier>> = {};

/** The check for `question.resource.type`; `false` when there is none. */
export async function verifyOutboundResource(
  question: OutboundResourceQuestion,
  verifiers: Readonly<Record<string, OutboundResourceVerifier>> = outboundResourceVerifiers,
): Promise<boolean> {
  const verify = Object.prototype.hasOwnProperty.call(verifiers, question.resource.type) ? verifiers[question.resource.type] : undefined;
  if (!verify) return false;
  return (await verify(question)) === true;
}
