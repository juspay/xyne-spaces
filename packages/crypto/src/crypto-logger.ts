/** The logging calls the crypto package makes. Any logger with these methods fits. */
export interface CryptoLogger {
  debug(event: CryptoLogEvent, extraFields?: Record<string, unknown>): void;
  info(event: CryptoLogEvent, extraFields?: Record<string, unknown>): void;
  warn(event: CryptoLogEvent, extraFields?: Record<string, unknown>): void;
  error(event: CryptoLogEvent, extraFields?: Record<string, unknown>): void;
}

/** Event names this package logs under. */
export const CryptoEvent = {
  ENCRYPTION_FIELD_ENCRYPT: 'encryption_field_encrypt',
  ENCRYPTION_FIELD_DECRYPT: 'encryption_field_decrypt',
  ENCRYPTION_MUTATION_ENCRYPT: 'encryption_mutation_encrypt',
  ENCRYPTION_WS_MESSAGE_DECRYPT: 'encryption_ws_message_decrypt',
  ENCRYPTION_CACHE_HIT: 'encryption_cache_hit',
  ENCRYPTION_CACHE_MISS: 'encryption_cache_miss',
} as const;

export type CryptoLogEvent = (typeof CryptoEvent)[keyof typeof CryptoEvent];

const noopLogger: CryptoLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

/**
 * Module-level logger for the crypto package.
 * Defaults to a no-op logger; call setCryptoLogger() at app boot to enable real logging.
 * (e.g. call it in EncryptionProvider with the instrumentation logger)
 */
let _logger: CryptoLogger = noopLogger;

export function setCryptoLogger(l: CryptoLogger): void {
  _logger = l;
}

export function getCryptoLogger(): CryptoLogger {
  return _logger;
}
