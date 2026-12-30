const WEB_PROTOCOLS = new Set(['http:', 'https:']);
const SCRIPT_PROTOCOLS = new Set(['javascript:', 'data:', 'vbscript:', 'file:']);
const RELATIVE_BASE = 'https://app.invalid/';

const protocolOf = (url: string): string | null => {
  try {
    return new URL(url, RELATIVE_BASE).protocol;
  } catch {
    return null;
  }
};

export const isWebUrl = (url: string | null | undefined): url is string => {
  if (!url) return false;
  try {
    return WEB_PROTOCOLS.has(new URL(url).protocol);
  } catch {
    return false;
  }
};

export const isScriptUrl = (url: string): boolean => {
  const protocol = protocolOf(url);
  return protocol === null || SCRIPT_PROTOCOLS.has(protocol);
};
