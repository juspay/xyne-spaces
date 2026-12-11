import { logger } from '@/utils/logger';
import { config as appConfig } from '@/config/env';
import { internalFetch } from '@/utils/outboundHttp';

const CONFIG_SERVER_BASE = (
  appConfig.vespa.configServerUrl
).replace(/\/+$/, '');

const SCHEMA_BASE_URL = `${CONFIG_SERVER_BASE}/application/v2/tenant/default/application/default/environment/default/region/default/instance/default/content/schemas`;

if (!appConfig.vespa.configServerUrl) {
  logger.warn('[schemaHandler] VESPA_CONFIG_SERVER_URL is not set — falling back to http://127.0.0.1:19071');
}

/**
 * The raw .sd schema definition: `ok` with the schema text, or the status and plain-text message
 * to answer. Shared by the typed route (GET /api/vespaSearch/schema) and the SDK dispatcher.
 */
export async function fetchVespaSchema(schemaName: string): Promise<{ ok: boolean; status: number; text: string }> {
  const url = `${SCHEMA_BASE_URL}/${schemaName}.sd`;

  try {
    const response = await internalFetch(CONFIG_SERVER_BASE, url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      logger.error('[schemaHandler] Vespa config server returned error', { schemaName, status: response.status, text });
      return { ok: false, status: response.status, text: `Failed to fetch schema "${schemaName}"` };
    }
    const content = await response.text();
    return { ok: true, status: 200, text: content };
  } catch (error) {
    logger.error('[schemaHandler] Failed to reach Vespa config server', { schemaName, url, error });
    return { ok: false, status: 503, text: 'Vespa config server unavailable' };
  }
}

// DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
// /** For the SDK dispatcher (api/sdk/direct.ts); the product route is typed (vespaSchema). */
// export const schemaHandler = async (req: Request, res: Response): Promise<void> => {
//   const schemaName = req.query['schema'] as string;
//   const result = await fetchVespaSchema(schemaName);
//   if (result.ok) {
//     res.type('text/plain').send(result.text);
//     return;
//   }
//   res.status(result.status).send(result.text);
// };
