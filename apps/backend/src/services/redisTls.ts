import { readFileSync } from 'fs';
import { config } from '@/config/env';

type RedisTlsOptions = { rejectUnauthorized: boolean; ca?: string };

let options: RedisTlsOptions | undefined;

/**
 * The TLS options of every Redis connection. With REDIS_TLS_CA_FILE set, the server's certificate
 * is checked against that CA; without it the connection is encrypted and the certificate is not checked.
 */
export function redisTlsOptions(): RedisTlsOptions {
  if (!options) {
    const caFile = config.redis.tlsCaFile;
    options = caFile ? { ca: readFileSync(caFile, 'utf8'), rejectUnauthorized: true } : { rejectUnauthorized: false };
  }
  return options;
}
