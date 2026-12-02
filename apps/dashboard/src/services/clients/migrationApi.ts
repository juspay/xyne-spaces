import axios from 'axios';
import { API_BASE_URL } from '../../config';

// API_BASE_URL is expected to end with "/api"; append it when it doesn't, so a migration call
// never silently goes to the wrong address.
const apiBaseUrl = API_BASE_URL.endsWith('/api')
  ? API_BASE_URL
  : `${API_BASE_URL.replace(/\/$/, '')}/api`;

/**
 * The base URL of one migration area, e.g. `migrationApiUrl('jira')` or
 * `migrationApiUrl('whatsapp/bulk')`. Migration APIs are at /api/migration/* everywhere; in
 * production the ingress sends them to the migration server.
 */
export const migrationApiUrl = (area: string): string => `${apiBaseUrl}/migration/${area}`;

/** Gateway answers: the migration server is down, restarting or not reachable. */
const UNAVAILABLE_STATUSES = new Set([502, 503, 504]);

/**
 * True when a migration call failed because the migration server could not be reached: no
 * answer at all (a call the page cancelled aside), or a gateway error.
 */
export const isMigrationServiceUnavailable = (error: unknown): boolean => {
  if (!axios.isAxiosError(error) || axios.isCancel(error)) return false;
  return !error.response || UNAVAILABLE_STATUSES.has(error.response.status);
};

export const MIGRATION_SERVICE_UNAVAILABLE_MESSAGE =
  'The migration service is unavailable right now. Please try again in a few minutes.';

/** The message to show for a failed migration call. */
export const migrationErrorMessage = (error: unknown, fallback: string): string => {
  if (isMigrationServiceUnavailable(error)) return MIGRATION_SERVICE_UNAVAILABLE_MESSAGE;
  return error instanceof Error ? error.message : fallback;
};
