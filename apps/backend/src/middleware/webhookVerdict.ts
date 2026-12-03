/**
 * A webhook signature check's verdict: the parsed payload, or the refusal (its status and the
 * `{ error, message }` body) to answer with.
 */
export type WebhookVerdict =
  | { readonly ok: true; readonly payload: unknown }
  | { readonly ok: false; readonly status: number; readonly body: { error: string; message: string } };

/** A refusal verdict. */
export const refuseWebhook = (status: number, error: string, message: string): WebhookVerdict => ({
  ok: false,
  status,
  body: { error, message },
});
