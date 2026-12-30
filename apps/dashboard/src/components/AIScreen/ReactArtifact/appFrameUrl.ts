export const SANDPACK_BUNDLER_VERSION = '2.19.8';

const LABEL_BYTES = 16;

export const appFrameKey = ({
  savedAppId,
  attachmentId,
}: {
  savedAppId?: string | undefined;
  attachmentId: string;
}): string => (savedAppId ? `app:${savedAppId}` : `attachment:${attachmentId}`);

export async function appFrameUrl(key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  const label = [...new Uint8Array(digest).slice(0, LABEL_BYTES)]
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
  const version = SANDPACK_BUNDLER_VERSION.replace(/\./g, '-');
  return `https://${version}-${label}-sandpack.codesandbox.io/`;
}
