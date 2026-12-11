/**
 * Application configuration constants
 */

import { activeOrg } from '../org/active-org';
import { orgFirstPartyHosts, type OrgConfig } from '../org/org-config';

const packageJson = require('../../package.json');

// Deployment values are not hard-coded. Each is read from the environment (dev, CI) and
// otherwise from package.json, where electron-builder's `extraMetadata` (the build config, or
// `-c.extraMetadata.<NAME>=<value>` on the command line) bakes it into a packaged build.
// Unset, the value is empty.
const deploymentValue = (name: string): string => {
  const fromEnv = process.env[name];
  if (fromEnv) return fromEnv;
  const fromPackage: unknown = packageJson[name];
  return typeof fromPackage === 'string' ? fromPackage : '';
};

export interface AppConfig {
  BACKEND_URL: string;
  MTLS_BACKEND_URL: string;
  MTLS_FRONTEND_URL: string;
  MTLS_IDENTITY_LABEL: string;     // Keychain label and CSR placeholder; the server sets the certificate subject
  UNPROTECTED_URL: string;
  FRONTEND_URL: string;
  CLAW_AUTH_URL: string;
  DEEP_LINK_PROTOCOL: string;
  USER_DATA_SUFFIX: string;         // Appended to userData dir to isolate flavors
  APP_NAME: string;
  APP_CONFIG: string;
  APP_ID: string;
  window: {
    width: number;
    height: number;
    title: string;
  };
  enableMtls: boolean;
  sendLogs: boolean;
  enableOtelMetrics: boolean;
  preProdKey: string;
}

/** What a build flavor fixes; the service URLs come from the organization in use. */
type FlavorConfig = Omit<
  AppConfig,
  | 'BACKEND_URL'
  | 'MTLS_BACKEND_URL'
  | 'MTLS_FRONTEND_URL'
  | 'UNPROTECTED_URL'
  | 'FRONTEND_URL'
  | 'CLAW_AUTH_URL'
>;

const devFlavor: FlavorConfig = {
  MTLS_IDENTITY_LABEL: 'com.xyne.spaces.dev.mtls',
  DEEP_LINK_PROTOCOL: 'xyne-spaces-dev',
  USER_DATA_SUFFIX: '-dev',
  APP_NAME: 'Xyne Spaces DEV',
  APP_CONFIG: 'dev',
  APP_ID: "com.xyne.spaces.dev",
  window: {
    width: 1200,
    height: 800,
    title: 'Xyne Spaces',
  },
  enableMtls: false,
  sendLogs: false,
  enableOtelMetrics: true,
  preProdKey: 'preProdFeaturesEnabled'
};

const prodFlavor: FlavorConfig = {
  MTLS_IDENTITY_LABEL: 'com.xyne.spaces.mtls',
  DEEP_LINK_PROTOCOL: 'xyne-spaces',
  USER_DATA_SUFFIX: '',             // Empty — prod keeps original path, no migration needed
  APP_NAME: 'Xyne Spaces',
  APP_CONFIG: 'prod',
  APP_ID: "com.xyne.spaces",
  window: {
    width: 1200,
    height: 800,
    title: 'Xyne Spaces',
  },
  enableMtls: true,
  sendLogs: true,
  enableOtelMetrics: true,
  preProdKey: 'preProdFeaturesEnabled',
};

const isDevelopment = process.env.NODE_ENV === 'development';
const flavor: FlavorConfig = isDevelopment ? devFlavor : prodFlavor;

/** Base URL the signed organization directory and configs are published under. */
export const ORG_DIRECTORY_URL = deploymentValue('XYNE_ORG_DIRECTORY_URL').replace(/\/+$/, '');

/** Keys the published documents are verified with, as "id:base64-SPKI-DER", comma separated. */
export const ORG_CONFIG_PUBLIC_KEYS = deploymentValue('XYNE_ORG_CONFIG_PUBLIC_KEYS');

/**
 * The development build's own organization: the local stack. Used when no directory is
 * configured, so `pnpm dev` needs no published documents.
 */
export const DEV_ORG: OrgConfig | null =
  isDevelopment && !ORG_DIRECTORY_URL
    ? {
        id: 'dev',
        name: 'Local development',
        version: 0,
        backendUrl: 'http://localhost:3001',
        frontendUrl: 'http://localhost:5173',
        mtlsBackendUrl: 'http://localhost:3000',
        mtlsFrontendUrl: 'http://localhost:5174',
        unprotectedUrl: 'http://localhost:4001',
        clawAuthUrl: 'http://localhost:3003',
        firstPartyHosts: [],
        deviceCaPem: '',
      }
    : null;

// Local harness is allowed in ALL build targets (incl. prod). The authoritative
// enable/disable gate lives server-side (LOCAL_HARNESS_ENABLED in xyne-claw-auth);
// this client flag only controls whether we detect/offer a local CLI connection.
// Override to false at build time via FEATURE_LOCAL_HARNESS_DISABLED for an emergency kill.
export const ENABLE_LOCAL_HARNESS = process.env['FEATURE_LOCAL_HARNESS_DISABLED'] !== 'true';

const orgValue = (pick: (org: OrgConfig) => string): string => {
  const org = activeOrg();
  return org ? pick(org.config) : '';
};

/** The service URLs follow the organization in use and are empty until one is chosen. */
export const config: AppConfig = {
  ...flavor,
  get BACKEND_URL() {
    return orgValue((org) => org.backendUrl);
  },
  get MTLS_BACKEND_URL() {
    return orgValue((org) => org.mtlsBackendUrl);
  },
  get MTLS_FRONTEND_URL() {
    return orgValue((org) => org.mtlsFrontendUrl);
  },
  get UNPROTECTED_URL() {
    return orgValue((org) => org.unprotectedUrl);
  },
  get FRONTEND_URL() {
    return orgValue((org) => org.frontendUrl);
  },
  get CLAW_AUTH_URL() {
    return orgValue((org) => org.clawAuthUrl);
  },
  get MTLS_IDENTITY_LABEL() {
    const org = activeOrg();
    return !org || org.legacy
      ? flavor.MTLS_IDENTITY_LABEL
      : `${flavor.MTLS_IDENTITY_LABEL}.${org.config.id}`;
  },
};

/**
 * Hostnames treated as first party by the privileged renderer bridge (preload.ts), the cookie
 * sync and the frontend CSP: those of the organization in use. localhost is handled by each
 * caller separately.
 */
export function firstPartyHosts(): string[] {
  const org = activeOrg();
  return org ? orgFirstPartyHosts(org.config) : [];
}

// Mirrored in preload.ts, which cannot require this module.
export function isFirstPartyHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return firstPartyHosts().some((entry) =>
    entry.startsWith('.') ? host === entry.slice(1) || host.endsWith(entry) : host === entry,
  );
}
