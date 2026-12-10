// DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
export {};
// /**
//  * Retired API versions: v1 (@xyne/spaces-sdk 0.1.x) and v2 (0.2.x).
//  *
//  * They predate transit encryption: they cannot decrypt responses or encrypt the fields a
//  * manifest rule names, so they were switched off rather than left half-working, answering
//  * 503 `unavailable` with the upgrade message below. No HTTP route serves /api/sdk any more;
//  * the versions and their error are kept here for whatever serves the SDK next.
//  */
//
// import { SdkApiError } from './errors';
//
// export const RETIRED_SDK_VERSIONS = ['v1', 'v2'] as const;
//
// export type RetiredSdkVersion = (typeof RETIRED_SDK_VERSIONS)[number];
//
// /** The `unavailable` error a request to a retired version answers with. */
// export function retiredSdkVersionError(version: RetiredSdkVersion): SdkApiError {
//   return new SdkApiError(
//     'unavailable',
//     `API ${version} is no longer available. Upgrade @xyne/spaces-sdk to 0.3.0 or later (API v3).`,
//     { reason: 'api_version_retired' },
//   );
// }
