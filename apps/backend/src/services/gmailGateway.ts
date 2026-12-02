import type { gmail_v1 } from 'googleapis';
import { config } from '@/config/env';
import { getEncryptionProvider } from '@/services/encryption';

/**
 * Transport for Gmail clients: each request leaves sealed through the egress proxy, and a GET's
 * answer comes back encrypted. Nothing is sent directly while the gateway is on.
 */
export const gmailGatewayAdapter: NonNullable<gmail_v1.Options['adapter']> = async (options, direct) => {
  const { deskGatewayEnabled, transitProxyEgressUrl, transitProxyEgressKeyVersion } = config.internal;
  if (!deskGatewayEnabled) return direct(options);
  const isGet = options.method === 'GET';
  const url = new URL(String(options.url));
  const proxyClient = { role: 'egress', version: transitProxyEgressKeyVersion } as const;

  const { sealed } = await getEncryptionProvider().sealEvent({
    proxyClient,
    body: options.body ?? '{}',
    target: {
      type: 'gmail',
      path: url.pathname + url.search,
      authorization: options.headers!.Authorization,
      method: isGet ? 'GET' : undefined,
    },
  });
  const response = await fetch(`${transitProxyEgressUrl}/deliver`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sealed }),
    redirect: 'manual',
    signal: AbortSignal.timeout(75_000), // above the 60 s the seal gives Gmail
  });
  if (!response.ok) throw new Error(`Egress proxy answered ${response.status}`);

  const answer = (await response.json()) as { status: number; body: string };
  const { status, body } = isGet ? await getEncryptionProvider().decryptRequest(answer, { proxyClient }) : answer;
  // Read as gaxios reads a JSON answer: parsed when it is JSON, else the text (an error's may not be).
  let data: any = body; // any, as JSON.parse's: the client's own type for its answer
  try {
    data = JSON.parse(body);
  } catch {
    // not JSON: kept as text
  }
  return { config: options, data, status, statusText: '', headers: {}, request: { responseURL: url.href } };
};
