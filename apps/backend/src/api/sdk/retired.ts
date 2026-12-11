/**
 * Retired API versions: their operation endpoints answer 503 `unavailable`.
 *
 * v1 (@xyne/spaces-sdk 0.1.x) and v2 (0.2.x) predate transit encryption: they cannot decrypt
 * responses or encrypt the fields a manifest rule names, so they are switched off rather
 * than left half-working. The endpoints are typed routes with no login (`api.sdkRetired`,
 * sdk.controller.ts), mounted whether or not the SDK API is enabled, so an old client gets this
 * answer with any session or none, and the body is plain JSON (no session, so nothing encrypts
 * it).
 */

import { ContractError } from '@/framework/api';
import { ERROR_CATALOG, REQUEST_ID_HEADER, type ApiErrorBody } from './errors';

export const RETIRED_SDK_VERSIONS = ['v1', 'v2'] as const;
export type RetiredSdkVersion = (typeof RETIRED_SDK_VERSIONS)[number];

/** The refusal of a call to a retired version, in the SDK's error envelope, with the request's correlation id. */
export function retiredVersionRefusal(version: RetiredSdkVersion, requestId: string): ContractError {
  const body: ApiErrorBody = {
    error: {
      code: 'unavailable',
      reason: 'api_version_retired',
      message: `API ${version} is no longer available. Upgrade @xyne/spaces-sdk to 0.3.0 or later (API v3).`,
      request_id: requestId,
      retryable: ERROR_CATALOG.unavailable.retryable,
    },
  };
  return new ContractError(503, body as unknown as ConstructorParameters<typeof ContractError>[1], undefined, {
    [REQUEST_ID_HEADER]: requestId,
  });
}
