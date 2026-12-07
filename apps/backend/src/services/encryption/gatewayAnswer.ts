/**
 * An answer from the egress gateway, which encrypts every string of it for the backend's lane: the
 * backend never opens it. As call AI does with its reply (services/callAi/gatewayLlm.ts), the
 * values the caller needs are lifted out of the answer as they came (whole encrypted strings) and
 * sent to transform-request under the answer's manifest rule (GATEWAY_ANSWER_KINDS): the
 * encryption service turns each into workspace-key ciphertext, to store or compose from, and
 * derives the facts the caller asks for (an id, a link, an error code, an AI reply read as the
 * backend read it).
 */
import { UnreadableString, derive, gatewayAnswerRule, type ExtractorName, type GatewayAnswerKind } from '@xyne/shared';
import { config } from '@/config/env';
import { getEncryptionProvider } from '@/services/encryption';
import { logger } from '@/utils/logger';
import { deriveFactsFor } from '@/zero/unreadableTransaction';

/** Workspace-DEK ciphertext; never transit ciphertext (`tk-`) or plaintext. */
const DEK_CIPHERTEXT = /^ENC:v\d+\|(?!tk-)[^|]+\|/;

/** The answer's values the caller needs, opened: each as workspace-key ciphertext, and its facts. */
export interface OpenedGatewayAnswer {
  /** Per field lifted: the value as workspace-key ciphertext. */
  sealed: Record<string, UnreadableString>;
  /**
   * The same values as the ciphertext strings, for a field an API answer carries as a whole value:
   * the answer step (framework/answerEncryption.ts) re-encrypts it for the caller (CEK), whose
   * client opens it. Never text.
   */
  stored: Record<string, string>;
  /** Per field lifted: the facts asked for (absent when none were). */
  facts: Record<string, Record<string, unknown>>;
}

/** The lifted value of a field: a non-empty string, else nothing (absent, or not text in the answer). */
function liftedText(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * Opens the values `fields` lifted from an answer of `kind` that came through the egress gateway.
 * `derive` names the facts wanted per field. A field that is not a non-empty string is skipped.
 * Throws when the encryption service fails or returns anything but workspace-key ciphertext;
 * nothing it throws holds answer text.
 */
export async function openGatewayAnswer(
  kind: GatewayAnswerKind,
  fields: Record<string, unknown>,
  derive: Record<string, readonly ExtractorName[]>,
  options: { workspaceId: string; operation: string },
): Promise<OpenedGatewayAnswer> {
  const body: Record<string, string> = {};
  for (const [field, value] of Object.entries(fields)) {
    const text = liftedText(value);
    if (text !== undefined) body[field] = text;
  }
  if (Object.keys(body).length === 0) return { sealed: {}, stored: {}, facts: {} };

  const contractDerived: Record<string, string[]> = {};
  for (const [field, names] of Object.entries(derive)) {
    if (field in body && names.length > 0) contractDerived[field] = [...names];
  }

  const rule = gatewayAnswerRule(kind);
  // A variable, not a literal: the public and private TransformRequestInput differ in `environment`.
  const input = {
    proxyClient: { role: 'egress', version: config.internal.transitProxyEgressKeyVersion } as const,
    method: rule.method,
    path: rule.path,
    body,
    ...(Object.keys(contractDerived).length > 0 ? { contractDerived } : {}),
    environment: config.env === 'production' ? 'production' : 'development',
    entityId: options.workspaceId,
    entityType: 'WORKSPACE',
  };
  let transformed: { body: unknown; derived?: { fields?: Record<string, Record<string, unknown>> } };
  try {
    transformed = await getEncryptionProvider().transformRequest(input);
  } catch (error) {
    logger.error('[gatewayAnswer] transform-request failed', {
      kind,
      operation: options.operation,
      error: error instanceof Error ? error.message : String(error),
    });
    throw new Error(`Opening the ${kind} answer of ${options.operation} failed`);
  }

  const stored = (transformed.body ?? {}) as Record<string, unknown>;
  const sealed: Record<string, UnreadableString> = {};
  const storedValues: Record<string, string> = {};
  for (const field of Object.keys(body)) {
    const value = stored[field];
    if (typeof value !== 'string' || !DEK_CIPHERTEXT.test(value)) {
      logger.error('[gatewayAnswer] answer value did not come back as workspace-key ciphertext', {
        kind,
        operation: options.operation,
        field,
        hint: `is the apps manifest rule ${rule.method} ${rule.path} active?`,
      });
      throw new Error(`Opening the ${kind} answer of ${options.operation} failed`);
    }
    sealed[field] = UnreadableString.make(value);
    storedValues[field] = value;
  }
  return { sealed, stored: storedValues, facts: transformed.derived?.fields ?? {} };
}

/**
 * Facts of one value the caller holds as workspace-key ciphertext (a value composed from an
 * answer), as tx.read derives them: from the encryption service, never the text. `name` is for
 * errors and metrics.
 */
export async function factsOfSealed(
  name: string,
  value: UnreadableString,
  facts: readonly ExtractorName[],
  workspaceId: string,
): Promise<Record<string, unknown>> {
  const spec = { value: Object.fromEntries(facts.map((fact) => [fact, derive[fact]])) };
  const [row] = await deriveFactsFor(name, ['value'], [{ value }], spec, workspaceId);
  return (row?.value ?? {}) as Record<string, unknown>;
}
