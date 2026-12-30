export const PAGE_TILE_POLICY = [
  "default-src 'none'",
  'img-src data:',
  'font-src data:',
  "style-src 'unsafe-inline'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

const HIDE_SCROLLBARS = 'html{scrollbar-width:none}::-webkit-scrollbar{display:none}';

function withPagePolicy(html: string, extraStyle: string | null): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc
    .querySelectorAll(
      'meta[http-equiv="refresh" i], link[rel~="dns-prefetch" i], link[rel~="preconnect" i]',
    )
    .forEach(element => element.remove());
  const policy = doc.createElement('meta');
  policy.setAttribute('http-equiv', 'Content-Security-Policy');
  policy.setAttribute('content', PAGE_TILE_POLICY);
  doc.head.prepend(policy);
  if (extraStyle) {
    const style = doc.createElement('style');
    style.textContent = extraStyle;
    doc.head.append(style);
  }
  const doctype = doc.doctype ? new XMLSerializer().serializeToString(doc.doctype) : '';
  return `${doctype}${doc.documentElement.outerHTML}`;
}

export function pageTileHtml(html: string): string {
  return withPagePolicy(html, HIDE_SCROLLBARS);
}

export function lockedPageHtml(html: string): string {
  return withPagePolicy(html, null);
}
