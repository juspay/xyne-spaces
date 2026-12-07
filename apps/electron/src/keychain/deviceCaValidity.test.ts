import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getAppPath: () => '', getPath: () => '', isPackaged: false } }));
vi.mock('electron-log/main', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../app/config', () => ({ config: { USER_DATA_SUFFIX: '' } }));
vi.mock('../keychain', () => ({ keychain: {} }));
vi.mock('../services/logger/Logger', () => ({ Logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), logError: vi.fn() } }));

const { isCurrentlyValid, isWithinValidity } = await import('./deviceCa');
const { selectClientCertificate } = await import('../services/mtls');

const dir = mkdtempSync(path.join(tmpdir(), 'device-cert-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// A self-signed EC certificate valid for `days` from now (openssl, as the app's own keychain code uses).
function certificate(days: number): string {
  const key = path.join(dir, `key-${days}.pem`);
  const cert = path.join(dir, `cert-${days}.pem`);
  execFileSync('openssl', ['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', key]);
  execFileSync('openssl', ['req', '-new', '-x509', '-key', key, '-subj', '/CN=device', '-days', String(days), '-out', cert]);
  return readFileSync(cert, 'utf8');
}

describe('isWithinValidity', () => {
  const from = new Date('2026-11-30T06:45:53Z');
  const to = new Date('2026-12-07T06:45:52Z');

  it('accepts a time inside the period', () => {
    expect(isWithinValidity(from, to, new Date('2026-12-01T00:00:00Z'))).toBe(true);
  });

  it('refuses a time at or after expiry, and before the start', () => {
    expect(isWithinValidity(from, to, to)).toBe(false);
    expect(isWithinValidity(from, to, new Date('2026-12-07T07:00:00Z'))).toBe(false);
    expect(isWithinValidity(from, to, new Date('2026-11-30T06:00:00Z'))).toBe(false);
  });
});

describe('isCurrentlyValid', () => {
  it('accepts a certificate valid now', () => {
    expect(isCurrentlyValid(certificate(7))).toBe(true);
  });

  it('refuses one that has expired', () => {
    const pem = certificate(1);
    expect(isCurrentlyValid(pem, new Date(Date.now() + 2 * 24 * 60 * 60 * 1000))).toBe(false);
  });

  it('refuses something that is not a certificate', () => {
    expect(isCurrentlyValid('not a certificate')).toBe(false);
  });
});

describe('selectClientCertificate', () => {
  const host = 'app.example.test';
  const allowed = new Set([host]);
  const ca = 'ca01.device.example';
  const now = new Date('2026-12-07T08:00:00Z');
  const seconds = (iso: string) => Date.parse(iso) / 1000;
  const cert = (start: string, expiry: string, issuer = ca) => ({
    issuer: { commonName: issuer },
    validStart: seconds(start),
    validExpiry: seconds(expiry),
  });

  it('skips an expired device certificate', () => {
    const expired = cert('2026-11-30T06:45:53Z', '2026-12-07T06:45:52Z');
    expect(selectClientCertificate(`https://${host}/`, allowed, [expired], ca, now)).toBeUndefined();
  });

  it('picks the newest valid one when an expired one is left behind', () => {
    const expired = cert('2026-11-30T06:45:53Z', '2026-12-07T06:45:52Z');
    const current = cert('2026-12-07T07:50:00Z', '2027-06-05T07:50:00Z');
    expect(selectClientCertificate(`https://${host}/`, allowed, [expired, current], ca, now)).toBe(current);
  });

  it('still ignores other issuers and other hosts', () => {
    const other = cert('2026-12-07T07:50:00Z', '2027-06-05T07:50:00Z', 'Some MDM CA');
    const current = cert('2026-12-07T07:50:00Z', '2027-06-05T07:50:00Z');
    expect(selectClientCertificate(`https://${host}/`, allowed, [other], ca, now)).toBeUndefined();
    expect(selectClientCertificate('https://elsewhere.test/', allowed, [current], ca, now)).toBeUndefined();
  });
});
