import type { Response } from "express";

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
}

export interface PageLink {
  href: string;
  label: string;
  /** Follow the link at once (a meta refresh, no script); the link stays as the fallback. */
  follow?: boolean;
}

/** A small page a browser shows on its way somewhere else. Plain, no script, nothing it could leak. */
export function htmlPage(res: Response, status: number, title: string, body: string, links: PageLink[] = []): void {
  const follow = links.find((l) => l.follow);
  res
    .status(status)
    .type("html")
    .set("Cache-Control", "no-store")
    .set("X-Content-Type-Options", "nosniff")
    .set("Referrer-Policy", "no-referrer")
    .send(
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
        (follow ? `<meta http-equiv="refresh" content="0;url=${escapeHtml(follow.href)}">` : "") +
        `<title>${escapeHtml(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:28rem;margin:18vh auto;padding:0 1.25rem;color:#111}` +
        `h1{font-size:1.3rem;margin:0 0 .5rem}p{color:#555;margin:0 0 .75rem}a{color:inherit}@media(prefers-color-scheme:dark){body{background:#111;color:#eee}p{color:#aaa}}</style></head>` +
        `<body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p>` +
        links.map((l) => `<p><a href="${escapeHtml(l.href)}">${escapeHtml(l.label)}</a></p>`).join("") +
        `</body></html>`,
    );
}
