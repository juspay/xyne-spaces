import { decrypt } from '@/services/encryptionService';
import type { ZernioCredentials } from './types';

export function parseZernioCredentials(encrypted: string | null | undefined): ZernioCredentials | null {
  if (!encrypted) return null;
  try {
    const parsed = JSON.parse(decrypt(encrypted)) as Partial<ZernioCredentials>;
    return parsed.provider === 'zernio' && parsed.accountId ? (parsed as ZernioCredentials) : null;
  } catch {
    return null;
  }
}
