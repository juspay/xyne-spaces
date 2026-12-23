/**
 * GET /encryption-rules (`sdkApi.encryptionRules`, sdk.controller.ts): which SDK operations run a Zero mutator with a client-encryption
 * rule, and what the client needs to know to follow that rule.
 *
 * The rules themselves (which fields the client encrypts) are the client manifest, which the
 * encryption service serves encrypted for the caller's transit key (`GET
 * /api/encryption-manifest`), so the backend relaying it can neither read nor change them.
 * Those rules are keyed by Zero mutator name, which an SDK caller never sees; this route
 * supplies the missing link, operation id → mutator name, from the version's own resolver.
 * The client looks the mutator's rule up in its decrypted manifest.
 *
 * It also names the operation's mention fields (`MENTION_FIELDS`): the server expands mention
 * shorthand in those before the mutator runs, but cannot once they are ciphertext, so a
 * client encrypting one expands it first.
 *
 * Only operations whose mutator has an unreadable arg are listed: every mutator has a rule, but
 * the client encrypts nothing for one whose args are all plaintext. Its contract decides, and
 * the encryption service refuses a rule that disagrees with it.
 *
 * `routes` does the same for every other request: each SDK address, the name of the manifest rule
 * its request follows (the product route's, for a product route the SDK also serves) and that
 * rule's route, by which the client finds the rule in its decrypted manifest. The backend runs the
 * same rule (framework/api.ts requestRuleGate), so a request encrypted by it is never refused.
 */

import { isMutatorName, mutatorContracts } from '@xyne/spec';
import { config } from '@/config/env';
import { sdkRequestRules, type SdkRequestRule } from './direct';
import { MENTION_FIELDS } from './catalog/parser';
import type { OperationTarget } from './catalog/types';

export interface EncryptionRuleOp {
  /** The Zero mutator the operation runs: the `value` of its `MUTATOR` rule in the manifest. */
  readonly mutator: string;
  /** Arguments whose mention shorthand the client expands before encrypting them. */
  readonly mentionFields: readonly string[];
}

export interface EncryptionRulesResponse {
  /** Every operation whose mutator has an arg the client encrypts, by operation id. */
  readonly ops: Readonly<Record<string, EncryptionRuleOp>>;
  /** Every SDK address (`POST /tickets`, relative to /api/sdk/v3) and the manifest rule its request follows. */
  readonly routes: Readonly<Record<string, SdkRequestRule>>;
}

/** The answer of GET /encryption-rules for a version's operation ids and resolver. */
export function encryptionRules(
  operationIds: () => readonly string[],
  resolve: (op: string) => OperationTarget | undefined,
): EncryptionRulesResponse {
  const ops: Record<string, EncryptionRuleOp> = {};
  for (const op of config.enc.enableDbEncryption ? operationIds() : []) {
    const target = resolve(op);
    if (target?.kind !== 'mutator' || !isMutatorName(target.name)) continue;
    if (mutatorContracts[target.name].unreadableFields.length === 0) continue;
    const mentionFields = Object.prototype.hasOwnProperty.call(MENTION_FIELDS, op) ? MENTION_FIELDS[op] : [];
    ops[op] = { mutator: target.name, mentionFields };
  }
  return { ops, routes: config.enc.enableDbEncryption ? sdkRequestRules() : {} };
}
