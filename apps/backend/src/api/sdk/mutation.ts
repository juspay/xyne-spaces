// DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
export {};
// /**
//  * Writes for /api/sdk.
//  *
//  * Execution belongs to `runCatalogMutation` in `zero/server.ts`, which is the
//  * same code path the app's own mutate fallback takes — one transaction, one ACL
//  * wrapper, one drain of Vespa and side-effect jobs.
//  *
//  * What is decided here is what a failure looks like to a client. The fallback
//  * resolves to `{ success: false }` with HTTP 200, which an HTTP caller has no
//  * reason to inspect; this throws a typed error so the status code carries the
//  * outcome.
//  */
//
// import type { AuthData } from '@/zero/mutators';
// import type { MutationEncryptionContext } from '@/zero/encryptedMutation';
// import { CatalogQueryError, runCatalogMutation } from '@/zero/server';
// import { SdkApiError, toSdkApiError } from './errors';
//
// /**
//  * Run one catalog mutator as the authenticated caller. `enc` is the caller's transit identity
//  * (mutationEncryptionContext): a mutator with a manifest rule is sent to the encryption
//  * service with it, exactly as a Zero push is.
//  */
// export async function callMutator(
//   name: string,
//   args: unknown,
//   authData: AuthData,
//   enc?: MutationEncryptionContext,
// ): Promise<void> {
//   try {
//     await runCatalogMutation(name, args, authData, enc);
//   } catch (err) {
//     if (err instanceof CatalogQueryError && err.phase === 'unknown') {
//       throw new SdkApiError('not_found', err.message, { cause: err.cause });
//     }
//     throw toSdkApiError(err);
//   }
// }
