import type { gmail_v1 } from 'googleapis';
import { config } from '@/config/env';
import { getEncryptionProvider } from '@/services/encryption';
import { isEgressGatewayOn } from '@/services/encryption/egress';

/**
 * Transport for a desk mailbox's Google clients (set on its OAuth client, so Gmail, People and token
 * calls): each request leaves sealed through the egress proxy, and a GET's or a token's answer comes
 * back encrypted. Always through the gateway when there is one (TRANSIT_PROXY_EGRESS_URL), as every
 * call out (sendExternal); direct only where no gateway is deployed.
 */
export const gmailGatewayAdapter: NonNullable<gmail_v1.Options['adapter']> = async (options, direct) => {
  if (!isEgressGatewayOn()) return direct(options);
  const { transitProxyEgressUrl, transitProxyEgressKeyVersion } = config.internal;
  const isGet = options.method === 'GET';
  const url = new URL(String(options.url));
  const proxyClient = { role: 'egress', version: transitProxyEgressKeyVersion } as const;

  const { sealed } = await getEncryptionProvider().sealEvent({
    proxyClient,
    // Sent as JSON, which Google's token endpoint takes too.
    body: options.headers!['Content-Type'] === 'application/x-www-form-urlencoded' ? JSON.stringify(Object.fromEntries(new URLSearchParams(options.body))) : options.body ?? '{}',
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
  const { status, body } = isGet || url.pathname === '/token' ? await getEncryptionProvider().decryptRequest(answer, { proxyClient }) : answer;
  // Read as gaxios reads a JSON answer: parsed when it is JSON, else the text (an error's may not be).
  let data: any = body; // any, as JSON.parse's: the client's own type for its answer
  try {
    data = JSON.parse(body);
  } catch {
    // not JSON text, or a token's answer (already parsed): kept as is
  }
  return { config: options, data, status, statusText: '', headers: {}, request: { responseURL: url.href } };
};
