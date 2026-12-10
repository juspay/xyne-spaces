import { createPublicKey, verify, X509Certificate, type KeyObject } from 'crypto';

/** One organization's deployment: where its services are and which CA issues its device certificates. */
export interface OrgConfig {
  id: string;
  name: string;
  /** Rises with every published change; an older config never replaces a newer one. */
  version: number;
  backendUrl: string;
  frontendUrl: string;
  mtlsBackendUrl: string;
  mtlsFrontendUrl: string;
  /** Non-mTLS endpoint reserved for pre-enrollment logs and metrics. */
  unprotectedUrl: string;
  clawAuthUrl: string;
  /** Empty means the hosts of the URLs above. An entry starting with "." matches the domain and its subdomains. */
  firstPartyHosts: string[];
  deviceCaPem: string;
}

export interface OrgDirectoryEntry {
  id: string;
  name: string;
  /** Common name of the CA that issues the org's device certificates. */
  deviceCaCommonName?: string;
}

export interface OrgDirectory {
  version: number;
  orgs: OrgDirectoryEntry[];
}

/** A published document: the payload is base64 of its JSON bytes, signed with ECDSA P-256 / SHA-256. */
export interface SignedEnvelope {
  keyId: string;
  payload: string;
  signature: string;
}

const ORG_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

export function isOrgId(value: unknown): value is string {
  return typeof value === 'string' && ORG_ID.test(value);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Keys as "id:base64-SPKI-DER", comma separated. */
export function parsePublicKeys(raw: string): Map<string, KeyObject> {
  const keys = new Map<string, KeyObject>();
  for (const entry of raw.split(',')) {
    const separator = entry.indexOf(':');
    if (separator <= 0) continue;
    const id = entry.slice(0, separator).trim();
    const der = Buffer.from(entry.slice(separator + 1).trim(), 'base64');
    if (!id || der.length === 0) continue;
    keys.set(id, createPublicKey({ key: der, format: 'der', type: 'spki' }));
  }
  return keys;
}

export function isSignedEnvelope(value: unknown): value is SignedEnvelope {
  return (
    isRecord(value) &&
    typeof value.keyId === 'string' &&
    typeof value.payload === 'string' &&
    typeof value.signature === 'string'
  );
}

/** The envelope's payload bytes, once its signature checks out against a known key. */
export function verifyEnvelope(envelope: unknown, keys: ReadonlyMap<string, KeyObject>): Buffer {
  if (!isSignedEnvelope(envelope)) throw new Error('Not a signed document');
  const key = keys.get(envelope.keyId);
  if (!key) throw new Error(`Signed with an unknown key: ${envelope.keyId}`);
  const payload = Buffer.from(envelope.payload, 'base64');
  const signature = Buffer.from(envelope.signature, 'base64');
  if (payload.length === 0 || !verify('sha256', payload, key, signature)) {
    throw new Error('Signature does not match');
  }
  return payload;
}

function parseJsonRecord(payload: Buffer): Record<string, unknown> {
  const parsed: unknown = JSON.parse(payload.toString('utf8'));
  if (!isRecord(parsed)) throw new Error('Document is not an object');
  return parsed;
}

function requireVersion(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('version must be a non-negative integer');
  }
  return value;
}

function requireString(record: Record<string, unknown>, field: string): string {
  const value = record[field];
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${field} is missing`);
  return value.trim();
}

/** An https origin, or http on localhost; returned without a trailing slash. */
function requireServiceUrl(record: Record<string, unknown>, field: string): string {
  const url = new URL(requireString(record, field));
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error(`${field} must be an https URL`);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(`${field} must be a plain URL`);
  }
  return url.toString().replace(/\/+$/, '');
}

function parseFirstPartyHosts(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('firstPartyHosts must be a list');
  return value.map((host) => {
    if (typeof host !== 'string' || !/^\.?[a-z0-9.-]+$/i.test(host.trim())) {
      throw new Error('firstPartyHosts holds an invalid host');
    }
    return host.trim().toLowerCase();
  });
}

export function parseOrgConfig(payload: Buffer, expectedId: string): OrgConfig {
  const record = parseJsonRecord(payload);
  if (!isOrgId(record.id)) throw new Error('id is invalid');
  // A validly signed config for one org must not be served under another's name.
  if (record.id !== expectedId) throw new Error(`Config is for ${record.id}, not ${expectedId}`);
  const deviceCaPem = requireString(record, 'deviceCaPem');
  new X509Certificate(deviceCaPem);
  return {
    id: record.id,
    name: requireString(record, 'name'),
    version: requireVersion(record.version),
    backendUrl: requireServiceUrl(record, 'backendUrl'),
    frontendUrl: requireServiceUrl(record, 'frontendUrl'),
    mtlsBackendUrl: requireServiceUrl(record, 'mtlsBackendUrl'),
    mtlsFrontendUrl: requireServiceUrl(record, 'mtlsFrontendUrl'),
    unprotectedUrl: requireServiceUrl(record, 'unprotectedUrl'),
    clawAuthUrl: requireServiceUrl(record, 'clawAuthUrl'),
    firstPartyHosts: parseFirstPartyHosts(record.firstPartyHosts),
    deviceCaPem,
  };
}

export function parseOrgDirectory(payload: Buffer): OrgDirectory {
  const record = parseJsonRecord(payload);
  if (!Array.isArray(record.orgs)) throw new Error('orgs must be a list');
  const seen = new Set<string>();
  const orgs = record.orgs.map((entry: unknown): OrgDirectoryEntry => {
    if (!isRecord(entry) || !isOrgId(entry.id)) throw new Error('Directory holds an invalid org');
    if (seen.has(entry.id)) throw new Error(`Directory lists ${entry.id} twice`);
    seen.add(entry.id);
    const caName = entry.deviceCaCommonName;
    return {
      id: entry.id,
      name: requireString(entry, 'name'),
      ...(typeof caName === 'string' && caName ? { deviceCaCommonName: caName } : {}),
    };
  });
  return { version: requireVersion(record.version), orgs };
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
};

/** Hostnames treated as first party for an org: its own list, or else the hosts of its URLs. */
export function orgFirstPartyHosts(org: OrgConfig): string[] {
  if (org.firstPartyHosts.length > 0) return org.firstPartyHosts;
  return Array.from(
    new Set(
      [
        org.backendUrl,
        org.mtlsBackendUrl,
        org.mtlsFrontendUrl,
        org.unprotectedUrl,
        org.frontendUrl,
        org.clawAuthUrl,
      ]
        .map(hostOf)
        .filter((host) => host && host !== 'localhost' && host !== '127.0.0.1'),
    ),
  );
}

/** Whether one of the org's own frontends is served from the hostname. */
export function orgServesHost(org: OrgConfig, hostname: string): boolean {
  const target = hostname.trim().toLowerCase();
  return target !== '' && [org.frontendUrl, org.mtlsFrontendUrl].some((url) => hostOf(url) === target);
}
