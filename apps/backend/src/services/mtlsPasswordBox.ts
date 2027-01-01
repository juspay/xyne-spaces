import { createDecipheriv, createECDH, createPrivateKey, hkdfSync } from 'crypto';
import { config } from '@/config/env';

const INFO = 'mtls-password/v1';
const POINT_BYTES = 65;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** One entry per configured key, null when it is not a usable P-256 private key. */
function privateScalars(): (Buffer | null)[] {
  return config.mtlsService.passwordPrivateKey
    .replace(/\\n/g, '\n')
    .split(/(?<=-----END (?:EC )?PRIVATE KEY-----)/)
    .filter(pem => pem.trim())
    .map(pem => {
      try {
        const { crv, d } = createPrivateKey(pem).export({ format: 'jwk' });
        return crv === 'P-256' && d ? Buffer.from(d, 'base64url') : null;
      } catch {
        return null;
      }
    });
}

export function mtlsPasswordKeyReady(): boolean {
  const scalars = privateScalars();
  return scalars.length > 0 && !scalars.includes(null);
}

/**
 * The password that the mTLS enrollment page encrypted, or null when no configured key opens the box:
 * base64(ephemeral point ‖ iv ‖ ciphertext ‖ tag), as xyne-claw-shared browser/sealed-box.ts, AAD = `email`.
 */
export function openMtlsPassword(sealed: string, email: string): string | null {
  const box = Buffer.from(sealed, 'base64');
  const point = box.subarray(0, POINT_BYTES);
  for (const scalar of privateScalars()) {
    if (!scalar) continue;
    try {
      const own = createECDH('prime256v1');
      own.setPrivateKey(scalar);
      const salt = Buffer.concat([point, own.getPublicKey()]);
      const key = Buffer.from(hkdfSync('sha256', own.computeSecret(point), salt, INFO, 32));
      const iv = box.subarray(POINT_BYTES, POINT_BYTES + IV_BYTES);
      const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
      decipher.setAAD(Buffer.from(email)).setAuthTag(box.subarray(-TAG_BYTES));
      const text = box.subarray(POINT_BYTES + IV_BYTES, -TAG_BYTES);
      return Buffer.concat([decipher.update(text), decipher.final()]).toString('utf8');
    } catch {
      // Not made for this key: try the next one.
    }
  }
  return null;
}
