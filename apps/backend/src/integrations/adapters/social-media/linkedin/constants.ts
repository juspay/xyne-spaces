import { config } from '@/config/env';

export const LINKEDIN_AUTHORIZE_URL = 'https://www.linkedin.com/oauth/v2/authorization';
export const LINKEDIN_TOKEN_URL = 'https://www.linkedin.com/oauth/v2/accessToken';
export const LINKEDIN_API_ORIGIN = 'https://api.linkedin.com';
export const LINKEDIN_REQUEST_TIMEOUT_MS = 15_000;
export const LINKEDIN_PAGE_SIZE = 50;

/** Refresh this long before expiry so a call in flight never carries a just-expired token. */
export const LINKEDIN_TOKEN_REFRESH_SKEW_MS = 5 * 60 * 1000;

/** organizationalEntityNotifications keeps 60 days of history. */
export const LINKEDIN_NOTIFICATION_RETENTION_MS = 60 * 24 * 60 * 60 * 1000;
export const LINKEDIN_SYNC_OVERLAP_MS = 15 * 60 * 1000;
/** The Development tier allows ~100 calls per member per day, so a page is polled at most this often. */
export const LINKEDIN_POLL_INTERVAL_MS = config.LINKEDIN_POLL_INTERVAL_MINUTES * 60 * 1000;

export const LINKEDIN_MAX_COMMENT_LENGTH = 1250;
export const LINKEDIN_UNKNOWN_AUTHOR = 'LinkedIn member';

export const LINKEDIN_PAGE_FIELD = 'LinkedIn Page';
export const LINKEDIN_POST_LINK_FIELD = 'LinkedIn Post Link';
