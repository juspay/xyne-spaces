/**
 * What DigitalTwinPipelineEvent.error may hold: one of the pipeline's own codes and sentences. Any
 * other message is kept in the event's sealed trace, and the column says only that the run failed.
 */
export const TWIN_EVENT_FAILED = "The run failed";
export const TWIN_SEALING_FAILED = "The proposed memories could not be encrypted";
export const personaFilesFailed = (n: number): string => `${n} persona file${n === 1 ? "" : "s"} failed to compile`;

/** The curator's codes (apps/xyne-claw/src/user-memory-curator.ts) and personaFilesFailed. */
const KNOWN = /^(?:bad-json|malformed-candidates|all-ungrounded|no-tool-call|no-api-key|llm-http-\d{3}|\d+ persona files? failed to compile)$/;

export const isTwinEventError = (v: unknown): boolean =>
  v === TWIN_EVENT_FAILED || v === TWIN_SEALING_FAILED || (typeof v === "string" && KNOWN.test(v));

/** `message` when it is one of them, else the general sentence: for a place with no sealed trace beside it. */
export const twinEventError = (message: string): string => (isTwinEventError(message) ? message : TWIN_EVENT_FAILED);
