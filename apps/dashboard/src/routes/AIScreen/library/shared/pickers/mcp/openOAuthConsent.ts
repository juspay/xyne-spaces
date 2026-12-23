import { isElectronApp } from '@/utils/electronApp';
import { openLink } from '@/utils/openLink';

/** Go to a provider's consent page (https). */
export function openOAuthConsent(authUrl: string): void {
  if (!/^https:\/\//i.test(authUrl)) throw new Error("This connector's sign-in link isn't valid.");
  if (isElectronApp()) {
    openLink(authUrl, null, { force: 'external' });
    return;
  }
  window.location.href = authUrl;
}
