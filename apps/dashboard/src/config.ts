// Covers xyne-spaces:, xyne-spaces-dev:, xyne-spaces-sandbox:
const isElectronBundled = window.location.protocol.startsWith('xyne-spaces');

const hostname = window.location.hostname;
export const isLocalhost = hostname === 'localhost' || hostname === '127.0.0.1';
export const isSandboxLocal = hostname.endsWith('.localhost');
export const isTestEnv =
  import.meta.env.MODE === 'test' || hostname === 'dashboard' || isSandboxLocal;

export const isSandBox = hostname.includes('sandbox');
export const isProd = !isLocalhost && !isSandBox && !isSandboxLocal;

// Derive the deep link protocol for the running flavor based on hostname,
// matching the DEEP_LINK_PROTOCOL values in the electron config.
export const DEEP_LINK_PROTOCOL = isProd
  ? 'xyne-spaces'
  : isSandBox
    ? 'xyne-spaces-sandbox'
    : 'xyne-spaces-dev';

/** The guest call app (apps/dashboard-external) reuses dashboard code but has no session. */
export const isExternalApp = __APP_VERSION__ === 'external';

// Availability in the client is prod-agnostic now; the server's LOCAL_HARNESS_ENABLED
// flag is the real gate for whether runs actually route to a local device.
export const isLocalHarnessAvailable = (): boolean =>
  typeof window !== 'undefined' && !!window.electronAPI?.localHarness;

const protocol = isLocalhost || isTestEnv || isSandboxLocal ? 'http' : 'https';

// The bundled Electron UI has no serving host to derive its backend from, so the
// hosted origins are deployment config: set VITE_ELECTRON_BACKEND_URL and
// VITE_ELECTRON_ZERO_BACKEND_URL in each flavour's build. Unset, the bundle talks
// to the local dev stack.
const ELECTRON_BACKEND_URL =
  import.meta.env['VITE_ELECTRON_BACKEND_URL'] || 'http://localhost:3001';
const ELECTRON_BACKEND_ZERO_URL =
  import.meta.env['VITE_ELECTRON_ZERO_BACKEND_URL'] || 'http://localhost:4848';
const isDockerTestEnv = isTestEnv && !isSandboxLocal;
const backendPort = isLocalhost ? ':3001' : isDockerTestEnv ? ':5173' : '';

const useDevProxy = import.meta.env.DEV && import.meta.env['VITE_DEV_PROXY'] === 'true';

export const API_BASE_URL = useDevProxy
  ? '/api'
  : isElectronBundled
    ? `${ELECTRON_BACKEND_URL}/api`
    : `${protocol}://${hostname}${backendPort}/api`;

const zeroServerPort = isLocalhost ? ':4848' : isTestEnv ? ':4848' : '';
// Public base of app links. The public host is not always the serving host, so it is
// deployment config: set VITE_APPS_PUBLIC_BASE_URL. Unset, links use the serving host.
export const APPS_PUBLIC_BASE_URL =
  import.meta.env['VITE_APPS_PUBLIC_BASE_URL'] ||
  (isLocalhost
    ? 'http://localhost:3001/api/apps'
    : `${protocol}://${hostname}${backendPort}/api/apps`);

// A same-origin path to the zero-cache, for a host that proxies it (the test stack's
// /zero). Everything else derives from the serving host. VITE_ZERO_SERVER is
// deliberately not read here — it is used server-side (vite preview's /zero proxy,
// sandbox's traefik rule), and reading it client-side let a baked absolute URL pin
// every host to one origin.
const zeroPath = (import.meta.env['VITE_ZERO_PATH'] as string | undefined) || '';

export const VITE_ZERO_SERVER = zeroPath
  ? `${window.location.origin}${zeroPath}`
  : useDevProxy
    ? `${window.location.origin}/zero`
    : isElectronBundled
      ? `${ELECTRON_BACKEND_ZERO_URL}/zero`
      : `${protocol}://${hostname}${zeroServerPort}/zero`;

// OpenTelemetry
const otelHost = isDockerTestEnv ? 'otel-collector' : hostname;
const otelPort = isLocalhost || isDockerTestEnv ? ':4318' : '';
const otelPath = isLocalhost || isDockerTestEnv ? '/v1/metrics' : '/godel/v1/metrics';
export const OTEL_METRICS_ENDPOINT = isElectronBundled
  ? `${ELECTRON_BACKEND_URL}/godel/v1/metrics`
  : `${protocol}://${otelHost}${otelPort}${otelPath}`;
export const OTEL_SERVICE_NAME =
  (import.meta.env['VITE_OTEL_SERVICE_NAME'] as string) || 'xyne-spaces-frontend';
export const OTEL_EXPORT_INTERVAL_MS: number = parseInt(
  (import.meta.env['VITE_OTEL_EXPORT_INTERVAL_MS'] as string) || '60000',
  10,
);
export const ENABLE_OTEL_METRICS: boolean = import.meta.env['VITE_ENABLE_OTEL_METRICS'] !== 'false';
export const ENABLE_ACTIVITY_LOG: boolean = import.meta.env['VITE_ENABLE_ACTIVITY_LOG'] !== 'false';
export const ENABLE_REMOTE_LOGGING: boolean =
  import.meta.env['VITE_ENABLE_REMOTE_LOGGING'] !== 'false';

export const SEARCH_VERSION = import.meta.env['VITE_SEARCH_VERSION'] as string;

// Working hours configuration (in IST) - should match backend defaults
export const WORKING_HOUR_START: number = parseInt(
  (import.meta.env['VITE_WORKING_HOUR_START'] as string) || '11',
  10,
);
export const WORKING_HOUR_END: number = parseInt(
  (import.meta.env['VITE_WORKING_HOUR_END'] as string) || '19',
  10,
);

export const FLUSH_INTERVAL_IN_MS = 60000;
export const MAX_BATCH_SIZE = 10;
export const LOGGER_BASE_URL = isElectronBundled
  ? `${ELECTRON_BACKEND_URL}/godel/events`
  : `${protocol}://${hostname}/godel/events`;

export const MAX_RETRIES = 3;

// Feature flag: show manual GENERATE SUMMARY action button (Generate PRD, Generate Summary, Chat with Transcript)
// Auto-generation still runs regardless of this flag
export const ENABLE_SUMMARY_ACTION_BUTTON: boolean =
  import.meta.env['VITE_ENABLE_SUMMARY_ACTION_BUTTON'] === 'true';

// Workspace ID used to rewrite legacy in-app links that don't contain a workspace segment.
// Set VITE_DEFAULT_WORKSPACE_ID in .env.local to the default workspace ID.
export const DEFAULT_WORKSPACE_ID: string =
  (import.meta.env['VITE_DEFAULT_WORKSPACE_ID'] as string) ?? '';

// Slack app install page (user's own OAuth token for DM migration). Workspace-specific, so env-only;
// set VITE_SLACK_APP_INSTALL_URL in .env.local — the UI hides the link when unset.
export const SLACK_APP_INSTALL_URL: string =
  (import.meta.env['VITE_SLACK_APP_INSTALL_URL'] as string) || '';

// Contact addresses shown on the legal pages (Privacy Policy, Terms of Service).
// Deployment-specific, so env-only; the pages leave the contact line out when unset.
export const LEGAL_CONTACT_EMAIL: string =
  (import.meta.env['VITE_LEGAL_CONTACT_EMAIL'] as string) || '';
export const PRIVACY_CONTACT_EMAIL: string =
  (import.meta.env['VITE_PRIVACY_CONTACT_EMAIL'] as string) || '';
