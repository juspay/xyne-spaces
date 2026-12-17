export type ClientManifestTransform = 'NONE' | 'MASTER_DEK';

/**
 * One field of a manifest rule: whether the client encrypts it and what the encryption
 * service turns the ciphertext into. The key a stored value is under is named by the
 * ciphertext itself (`ENC:v1|<keyId>|…`), so it is not part of the rule.
 */
export interface ClientManifestFieldRule {
  client: boolean;
  transform: ClientManifestTransform;
}

/**
 * A rule names its fields one of two ways. `plaintextFields` (Zero mutators): the fields sent as
 * plaintext; the client encrypts every other non-empty top-level string. `fields` (older
 * rules): each field's treatment; a field it does not name is sent as it is.
 *
 * `skipTransform` (REQUEST rules only; absent = false): the route does not go through the
 * encryption service, so the client sends the body as it is and encrypts nothing, whatever
 * `plaintextFields` / `fields` say. MUTATOR rules ignore it.
 */
export interface ClientManifestRule {
  type: 'REQUEST' | 'MUTATOR';
  value: string;
  revision: number;
  fields?: Record<string, ClientManifestFieldRule>;
  plaintextFields?: string[];
  skipTransform?: boolean;
}

export interface ClientEncryptionManifest {
  schemaKey: string;
  version: number;
  tag: string;
  rules: ClientManifestRule[];
}
