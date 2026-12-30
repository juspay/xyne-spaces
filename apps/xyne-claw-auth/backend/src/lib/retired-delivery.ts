/**
 * Places Claw no longer answers in. Rows, queue entries and run contexts saved for one may still
 * turn up: they are refused, never answered somewhere else.
 */

/** Whether `context` (a run's, or a queued message's) answers in a phone chat. */
export const answersInRetiredChat = (context: object | null | undefined): boolean =>
  Boolean(context && "channelDelivery" in context);

/** Whether a scheduled job's `replyMode` is the phone chat it was set up from. */
export const isRetiredReplyMode = (replyMode: string): boolean => replyMode === "whatsapp";
