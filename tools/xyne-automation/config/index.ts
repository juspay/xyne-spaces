import * as dotenv from 'dotenv';

dotenv.config({ quiet: true });

export type Environment = 'local' | 'local-test' | 'test' | 'sbx' | 'prod';
export type BrowserType = 'chromium' | 'chrome' | 'firefox' | 'webkit';

export interface ServiceConfig {
  baseUrl: string;
}

export interface DeskConfig {
  mockDlEmail: string;
  mockSharedMailbox: string;
  // The Desk mock server (mock-server/): the fake Gmail API the backend sends Desk mail to.
  mockServerUrl: string;
}

export interface Config {
  backend: ServiceConfig;
  dashboard: ServiceConfig;
  timeout: number;
  retries: number;
  headless: boolean;
  browser: BrowserType;
  enableBrowserConsoleLogs: boolean;
  parallel: number;
  // Record a .webm per browser session into <run artifact dir>/videos.
  recordVideo: boolean;
  // Milliseconds to pause after each Gauge step, to follow a headed run step by step.
  stepDelay: number;
  testProgressFile?: string;
  desk: DeskConfig;
}

export function getEnvironment(): Environment {
  const env = process.env.TEST_ENV;
  const validEnvs: Environment[] = ['local', 'local-test', 'test', 'sbx', 'prod'];

  if (!env) {
    throw new Error(
      'TEST_ENV environment variable is required. Valid values: local, local-test, test, sbx, prod'
    );
  }

  if (!validEnvs.includes(env as Environment)) {
    throw new Error(`Invalid TEST_ENV "${env}". Valid values: ${validEnvs.join(', ')}`);
  }

  return env as Environment;
}

function getBackendUrl(env: Environment): string {
  if (process.env.BACKEND_URL) {
    return process.env.BACKEND_URL;
  }

  switch (env) {
    case 'local':
    case 'local-test':
    case 'test':
      return 'http://localhost:3001';
    case 'sbx':
      return 'https://sbx-api.xyne.com';
    case 'prod':
      return 'https://api.xyne.com';
  }
}

function getDashboardUrl(env: Environment): string {
  if (process.env.DASHBOARD_URL) {
    return process.env.DASHBOARD_URL;
  }

  switch (env) {
    case 'local':
    case 'local-test':
    case 'test':
      return 'http://localhost:5173';
    case 'sbx':
      return 'https://sbx-dashboard.xyne.com';
    case 'prod':
      return 'https://dashboard.xyne.com';
  }
}

function getHeadless(env: Environment): boolean {
  if (process.env.HEADLESS !== undefined) {
    return process.env.HEADLESS === 'true';
  }

  switch (env) {
    case 'local':
      return false;
    case 'local-test':
    case 'test':
    case 'sbx':
    case 'prod':
      return true;
  }
}

function getTimeout(): number {
  const defaultTimeout = 30000;

  if (!process.env.TIMEOUT) {
    return defaultTimeout;
  }

  const parsed = parseInt(process.env.TIMEOUT, 10);
  return Number.isNaN(parsed) || parsed <= 0 ? defaultTimeout : parsed;
}

function getRetries(): number {
  const defaultRetries = 3;

  if (!process.env.RETRIES) {
    return defaultRetries;
  }

  const parsed = parseInt(process.env.RETRIES, 10);
  return Number.isNaN(parsed) || parsed < 0 ? defaultRetries : parsed;
}

function getBrowser(): BrowserType {
  const browser = process.env.BROWSER as BrowserType;
  const validBrowsers: BrowserType[] = ['chromium', 'chrome', 'firefox', 'webkit'];

  return validBrowsers.includes(browser) ? browser : 'chrome';
}

function getEnableBrowserConsoleLogs(env: Environment): boolean {
  if (process.env.ENABLE_BROWSER_CONSOLE_LOGS !== undefined) {
    return process.env.ENABLE_BROWSER_CONSOLE_LOGS === 'true';
  }

  return env === 'test' || env === 'local-test';
}

function getParallel(env: Environment): number {
  if (process.env.PARALLEL !== undefined) {
    const parsed = parseInt(process.env.PARALLEL, 10);
    return Number.isNaN(parsed) || parsed < 1 ? 1 : parsed;
  }

  switch (env) {
    case 'local':
    case 'local-test':
      return 5;
    case 'test':
      return 1; // Jenkins runs serially — single Gauge worker
    default:
      return 1;
  }
}

function getRecordVideo(): boolean {
  return process.env.RECORD_VIDEO === 'true';
}

function getStepDelay(): number {
  if (!process.env.STEP_DELAY) {
    return 0;
  }

  const parsed = parseInt(process.env.STEP_DELAY, 10);
  return Number.isNaN(parsed) || parsed < 0 ? 0 : parsed;
}

// Mock Desk addresses must share the backend's DESK_MOCK_DEFAULT_EMAIL_DOMAIN.
function getDeskConfig(): DeskConfig {
  return {
    mockDlEmail: process.env.DESK_MOCK_DL_EMAIL || 'support-dl@desk-mock.xyne.test',
    mockSharedMailbox: process.env.DESK_MOCK_SHARED_MAILBOX || 'support@desk-mock.xyne.test',
    mockServerUrl: (process.env.DESK_MOCK_SERVER_URL || 'http://desk-mock-server:4010').replace(
      /\/+$/,
      ''
    ),
  };
}

function getConfigForEnv(env: Environment): Config {
  return {
    backend: {
      baseUrl: getBackendUrl(env),
    },
    dashboard: {
      baseUrl: getDashboardUrl(env),
    },
    timeout: getTimeout(),
    retries: getRetries(),
    headless: getHeadless(env),
    browser: getBrowser(),
    enableBrowserConsoleLogs: getEnableBrowserConsoleLogs(env),
    parallel: getParallel(env),
    recordVideo: getRecordVideo(),
    stepDelay: getStepDelay(),
    testProgressFile: process.env.XYNE_TEST_PROGRESS_FILE || undefined,
    desk: getDeskConfig(),
  };
}

export const environment = getEnvironment();
export const config = getConfigForEnv(environment);
