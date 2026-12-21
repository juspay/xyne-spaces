/**
 * An app webhook must be an https URL with a host and no whitespace. The one TypeScript copy,
 * used by the backend (400 on write) and the dashboard (form validation). The database enforces
 * the same rule as a CHECK on apps.webhookUrl / installed_apps.webhookUrl (migration
 * 20261221120000_move_models_apps_to_non_zero_https_webhooks): keep that SQL in step with this.
 * `http://`, bare domains and other schemes are all refused.
 */
export function isHttpsWebhookUrl(url: string): boolean {
  if (typeof url !== 'string' || /\s/.test(url)) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname.length > 0 && /^https:\/\//i.test(url);
  } catch {
    return false;
  }
}
