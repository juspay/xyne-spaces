import { API_BASE_URL } from './config.js';
import { setTransitApiBaseUrl } from '@xyne/crypto';

// Shared code reaches @xyne/crypto through this module, so the browser
// transport has the API origin before any transit call runs.
setTransitApiBaseUrl(API_BASE_URL);

export * from '@xyne/crypto';
