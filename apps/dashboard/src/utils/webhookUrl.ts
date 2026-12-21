/**
 * An app webhook must be an https URL with a host and no whitespace. Same rule as the backend's
 * isHttpsWebhookUrl and the CHECK on apps.webhookUrl / installed_apps.webhookUrl: keep the three
 * in step. `http://`, bare domains and other schemes are refused.
 */
export function isHttpsWebhookUrl(url: string): boolean {
  if (/\s/.test(url)) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname.length > 0 && /^https:\/\//i.test(url);
  } catch {
    return false;
  }
}
