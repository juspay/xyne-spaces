import { X509Certificate } from 'crypto';
import { activeOrg } from '../org/active-org';

/**
 * The CA that issues the organization's device client certificates, from its config.
 * The device identity is the keychain certificate, with its private key, that this CA
 * issued; its subject belongs to the enrollment server and is not used for lookup.
 */
export function deviceCaPem(): string {
    return activeOrg()?.config.deviceCaPem ?? '';
}

let probedCaName: string | null = null;

/**
 * Runs a keychain query against the named CA instead of the organization's: how the app
 * looks for an identity issued for an organization it is not working in.
 */
export async function withDeviceCaName<T>(commonName: string, run: () => Promise<T>): Promise<T> {
    probedCaName = commonName;
    try {
        return await run();
    } finally {
        probedCaName = null;
    }
}

export function deviceCaCommonName(): string {
    if (probedCaName !== null) return probedCaName;
    const pem = deviceCaPem();
    if (!pem) throw new Error('The organization has no device CA');
    return commonNameOf(new X509Certificate(pem).subject);
}

// X509Certificate.subject and .issuer are newline-separated "KEY=value" lines.
export function commonNameOf(distinguishedName: string): string {
    const line = distinguishedName.split('\n').find((part) => part.startsWith('CN='));
    return line ? line.slice('CN='.length) : '';
}

export function isIssuedByDeviceCa(certificatePem: string): boolean {
    try {
        return commonNameOf(new X509Certificate(certificatePem).issuer) === deviceCaCommonName();
    } catch {
        return false;
    }
}
