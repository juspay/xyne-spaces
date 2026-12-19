export function siteIconUrl(hostname: string): string | undefined {
  return hostname.includes('.')
    ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostname)}&sz=128`
    : undefined;
}
