/**
 * Answers that come back through the egress gateway, which encrypts every string of an answer for
 * the backend's lane. For each kind, the backend lifts the encrypted values it needs out of the
 * answer as top-level fields and names the kind's manifest rule in transform-request
 * (`POST /internal/gateway-answers/<kind>`, every field encrypted): the encryption service turns
 * them into workspace-key ciphertext to store, plus the facts the backend asks for, so it never
 * holds the text. The rules live in the encryption service's apps manifest.
 */
export const GATEWAY_ANSWER_KINDS = [
  'google-calendar-event',
  'app-webhook-ack',
  'slack-api-result',
  'gmail-send-result',
  'outlook-draft',
  'outlook-upload-session',
  'outlook-error',
  'bot-stream-reply',
  'bot-json-reply',
  'llm-decision',
  'summary-template',
  'thread-types',
  'ticket-duplicate',
  'summary',
  'classifier-answers',
  'email-classification',
  'ticket-description-clean',
] as const;

export type GatewayAnswerKind = (typeof GATEWAY_ANSWER_KINDS)[number];

/** The manifest rule transform-request is named for an answer of `kind`. */
export function gatewayAnswerRule(kind: GatewayAnswerKind): { method: 'POST'; path: string } {
  return { method: 'POST', path: `/internal/gateway-answers/${kind}` };
}
