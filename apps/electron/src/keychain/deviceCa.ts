import { app } from 'electron';
import { X509Certificate } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { config } from '../app/config';

/**
 * The CA that issues this build's device client certificates, bundled under certs/.
 * The device identity is the keychain certificate, with its private key, that this CA
 * issued; its subject belongs to the enrollment server and is not used for lookup.
 */
export function deviceCaPath(): string {
    const name = config.USER_DATA_SUFFIX === '-sandbox' ? 'ca.sbx.cert' : 'ca.cert';
    return path.join(app.getAppPath(), 'certs', name);
}

let deviceCaName: string | null = null;

export function deviceCaCommonName(): string {
    if (deviceCaName === null) {
        const pem = fs.readFileSync(deviceCaPath(), 'utf8');
        deviceCaName = commonNameOf(new X509Certificate(pem).subject);
    }
    return deviceCaName;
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

// Whether `now` falls inside a validity period.
export function isWithinValidity(validFrom: Date, validTo: Date, now: Date = new Date()): boolean {
    return validFrom.getTime() <= now.getTime() && now.getTime() < validTo.getTime();
}

/**
 * Whether the certificate can be presented now. The gateway refuses an expired client
 * certificate in the handshake, so an expired device identity counts as no identity: the
 * app re-enrolls instead of failing on every launch.
 */
export function isCurrentlyValid(certificatePem: string, now: Date = new Date()): boolean {
    try {
        const cert = new X509Certificate(certificatePem);
        return isWithinValidity(new Date(cert.validFrom), new Date(cert.validTo), now);
    } catch {
        return false;
    }
}
