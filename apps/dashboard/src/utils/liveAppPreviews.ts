import { createLocalPreference } from './localPreference';

export const LIVE_APP_PREVIEWS_KEY = 'xyne:live-app-previews';

const livePreviews = createLocalPreference<boolean>(
  LIVE_APP_PREVIEWS_KEY,
  false,
  stored => stored === 'true',
);

export const getLiveAppPreviews = livePreviews.get;
export const setLiveAppPreviews = livePreviews.set;
export const useLiveAppPreviews = livePreviews.use;
