export const PAGE_TILE_POLICY = [
  "default-src 'none'",
  'img-src data:',
  'font-src data:',
  "style-src 'unsafe-inline'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

const HIDE_SCROLLBARS = 'html{scrollbar-width:none}::-webkit-scrollbar{display:none}';

export function pageTileHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('meta[http-equiv="refresh" i]').forEach(meta => meta.remove());
  const policy = doc.createElement('meta');
  policy.setAttribute('http-equiv', 'Content-Security-Policy');
  policy.setAttribute('content', PAGE_TILE_POLICY);
  doc.head.prepend(policy);
  const style = doc.createElement('style');
  style.textContent = HIDE_SCROLLBARS;
  doc.head.append(style);
  const doctype = doc.doctype ? new XMLSerializer().serializeToString(doc.doctype) : '';
  return `${doctype}${doc.documentElement.outerHTML}`;
}
