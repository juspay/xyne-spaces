import { createLocalPreference } from './localPreference';

export const LIVE_APP_PREVIEWS_KEY = 'xyne:live-app-previews';

const livePreviews = createLocalPreference<boolean>(
  LIVE_APP_PREVIEWS_KEY,
  true,
  stored => stored !== 'false',
);

export const getLiveAppPreviews = livePreviews.get;
export const setLiveAppPreviews = livePreviews.set;
export const useLiveAppPreviews = livePreviews.use;
