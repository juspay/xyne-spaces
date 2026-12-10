// DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
export {};
// /**
//  * The error contract for /api/sdk, and the plumbing that produces it.
//  *
//  * `code` and the HTTP status are the contract. `message` is human-readable prose
//  * and MAY change between releases — the ~485 domain errors thrown inside the
//  * mutator catalog are free text, so clients must branch on `code`, never on
//  * message content.
//  *
//  * There is one code per status, and the mapping is total: every failure the API
//  * can produce lands on exactly one of them. Adding a code means adding a status.
//  * If two failures share a status, they share a code and differ in `message`.
//  */
//
// import { MutationACLError } from '@/zero/acl/core/types';
// import { MutationEncryptionError } from '@/zero/encryptedMutation';
// import { ZodError } from 'zod';
//
// export const ERROR_CODES = [
//   'validation_failed',
//   'unauthenticated',
//   'forbidden',
//   'not_found',
//   'not_connected',
//   'rate_limited',
//   'internal',
//   'unavailable',
// ] as const;
//
// export type ErrorCode = (typeof ERROR_CODES)[number];
//
// /** MutationEncryptionError codes that are the server's fault, not the request's. */
// const SERVER_ENCRYPTION_FAULTS = new Set(['ENC_NOT_PREPARED', 'ENC_DERIVED_MISSING', 'ENC_DERIVED_INVALID']);
//
// export interface ErrorDefinition {
//   readonly status: number;
//   /** Safe to replay the identical request? */
//   readonly retryable: boolean;
//   readonly description: string;
// }
//
// export const ERROR_CATALOG: Readonly<Record<ErrorCode, ErrorDefinition>> = {
//   validation_failed: {
//     status: 400,
//     retryable: false,
//     description:
//       'The request was rejected on its inputs: schema validation failed, or a business rule refused the operation. `message` says which, and is meant to be shown.',
//   },
//   unauthenticated: {
//     status: 401,
//     retryable: false,
//     description:
//       'The Spaces session is missing, invalid, or expired. Sign in again with Xyne SSO.',
//   },
//   forbidden: {
//     status: 403,
//     retryable: false,
//     description: 'The acting user is not permitted to perform this operation on this resource.',
//   },
//   not_found: {
//     status: 404,
//     retryable: false,
//     description:
//       'No such endpoint, catalog operation, or resource — or the resource is not visible to the acting user. Existence and visibility are deliberately indistinguishable.',
//   },
//   not_connected: {
//     status: 409,
//     retryable: false,
//     description:
//       'The connector exists but the acting user has no usable connection to it (personal or org). `details.connector` names it; connect it, then retry.',
//   },
//   rate_limited: {
//     status: 429,
//     retryable: true,
//     description:
//       'Too many requests of this kind from the acting user in a short window (today: starting a connector sign-in). Wait a minute, then retry.',
//   },
//   internal: {
//     status: 500,
//     retryable: true,
//     description:
//       'Anything else: an unexpected server error, an unconfigured dependency, or a downstream outage. The message is replaced with a generic string; the cause is logged against `request_id`.',
//   },
//   unavailable: {
//     status: 503,
//     retryable: false,
//     description:
//       'The API version or feature is not available: a retired API version (`reason: api_version_retired`, upgrade the SDK), or server-side encryption that is not configured for this operation (`reason: ENC_NOT_CONFIGURED`).',
//   },
// };
//
// export interface ErrorDetail {
//   readonly path?: string;
//   readonly issue: string;
// }
//
// /**
//  * Validation failures carry a list of issues; a few codes (connectors) carry a
//  * small structured object instead, e.g. `{ connector, tool, reason }`.
//  */
// export type ErrorDetails = readonly ErrorDetail[] | Readonly<Record<string, unknown>>;
//
// export interface ApiErrorBody {
//   readonly error: {
//     readonly code: ErrorCode;
//     readonly reason?: string;
//     readonly message: string;
//     readonly details?: ErrorDetails;
//     readonly request_id: string;
//     readonly retryable: boolean;
//   };
// }
//
// /** Correlation id, echoed on every response and carried in error envelopes. */
// export const REQUEST_ID_HEADER = 'X-Request-Id';
//
// export function isErrorCode(value: string): value is ErrorCode {
//   return (ERROR_CODES as readonly string[]).includes(value);
// }
//
// export class SdkApiError extends Error {
//   public readonly code: ErrorCode;
//   public readonly status: number;
//   public readonly retryable: boolean;
//   public readonly details?: ErrorDetails;
//   public readonly reason?: string;
//   /** Set when the underlying cause should be logged but never returned to the caller. */
//   public readonly cause?: unknown;
//
//   constructor(
//     code: ErrorCode,
//     message?: string,
//     opts: {
//       details?: ErrorDetails;
//       reason?: string;
//       cause?: unknown;
//     } = {},
//   ) {
//     const definition = ERROR_CATALOG[code];
//     super(message ?? definition.description);
//     this.name = 'SdkApiError';
//     this.code = code;
//     this.status = definition.status;
//     this.retryable = definition.retryable;
//     if (opts.details !== undefined) this.details = opts.details;
//     if (opts.reason !== undefined) this.reason = opts.reason;
//     if (opts.cause !== undefined) this.cause = opts.cause;
//     Error.captureStackTrace(this, SdkApiError);
//   }
//
//   static validation(error: ZodError, prefix?: string): SdkApiError {
//     const details: ErrorDetail[] = error.issues.map((issue) => ({
//       path: [prefix, ...issue.path.map(String)].filter(Boolean).join('.') || undefined,
//       issue: issue.message,
//     })) as ErrorDetail[];
//     return new SdkApiError('validation_failed', 'Request failed schema validation.', { details });
//   }
//
//   static notFound(resource: string): SdkApiError {
//     return new SdkApiError('not_found', `${resource} not found.`);
//   }
// }
//
// /**
//  * Translate anything thrown below the route layer into an SdkApiError.
//  *
//  * Ordering matters: ACL denials are a distinct 403 and must be checked before
//  * the generic Error catch-all, otherwise they would surface as 400s.
//  */
// export function toSdkApiError(err: unknown): SdkApiError {
//   if (err instanceof SdkApiError) return err;
//
//   if (err instanceof ZodError) return SdkApiError.validation(err);
//
//   if (err instanceof MutationACLError) {
//     return new SdkApiError('forbidden', err.message, { cause: err });
//   }
//
//   // Transit-encryption verdicts on a client-encrypted mutation. The service's code is the
//   // `reason`, so a client can tell a stale manifest (refetch it and resend) from a missing
//   // transit key (register again) without parsing the message. Faults on the server's side
//   // (a mutation left untransformed, missing or invalid derived facts, a 5xx from the service)
//   // are `internal`, not the client's to fix.
//   if (err instanceof MutationEncryptionError) {
//     const code: ErrorCode =
//       err.code === 'ENC_NOT_CONFIGURED'
//         ? 'unavailable'
//         : SERVER_ENCRYPTION_FAULTS.has(err.code) || (err.status ?? 0) >= 500
//           ? 'internal'
//           : 'validation_failed';
//     return new SdkApiError(code, err.message, { reason: err.code, cause: err });
//   }
//
//   // @rocicorp/zero's ApplicationError carries a structured `details` payload.
//   // It is currently used by exactly one mutator; new domain errors should adopt
//   // it so they can carry a specific code instead of the generic 400.
//   if (isApplicationError(err)) {
//     const code = extractCode(err.details);
//     return new SdkApiError(code ?? 'validation_failed', err.message, {
//       details: [{ issue: JSON.stringify(err.details) }],
//       cause: err,
//     });
//   }
//
//   if (err instanceof Error) {
//     return new SdkApiError('validation_failed', err.message, { cause: err });
//   }
//
//   return new SdkApiError('internal', 'Unexpected error.', { cause: err });
// }
//
// interface ApplicationErrorLike {
//   readonly name: string;
//   readonly message: string;
//   readonly details: unknown;
// }
//
// function isApplicationError(err: unknown): err is ApplicationErrorLike {
//   return (
//     err instanceof Error &&
//     err.name === 'ApplicationError' &&
//     'details' in err &&
//     (err as { details?: unknown }).details !== undefined
//   );
// }
//
// function extractCode(details: unknown): ErrorCode | undefined {
//   if (details && typeof details === 'object' && 'code' in details) {
//     const raw = (details as { code?: unknown }).code;
//     if (typeof raw === 'string' && isErrorCode(raw)) return raw;
//   }
//   return undefined;
// }
