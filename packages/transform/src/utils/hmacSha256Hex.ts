import { base64ToBytes } from './mailMime.js';

/**
 * HMAC-SHA256 of a message under a key, as lowercase hex (compose template `hmacSha256Hex`): a
 * webhook's signature, computed where its signing secret can be read.
 */
export async function hmacSha256Hex(key: string, messageBase64: string): Promise<string> {
  const message = base64ToBytes(messageBase64);
  const imported = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', imported, message));
  return Array.from(signature, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
