/**
 * What a previewed HTML file may load. Designs and reports are written as one self-contained file,
 * so a preview gets its own inline code, embedded images, Google's fonts and mermaid (for its
 * diagrams), and nothing else. The shared page has the same policy (backend routes/design-shares.ts).
 */
const PREVIEW_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net/npm/mermaid@11/ https://cdn.jsdelivr.net/npm/mermaid@10/ https://cdn.jsdelivr.net/npm/mermaid/",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  "font-src data: https://fonts.gstatic.com",
  "img-src data: blob:",
  "media-src data: blob:",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/** `html` as a page blob, with PREVIEW_POLICY ahead of everything in it. */
export function previewBlob(html: string): Blob {
  return new Blob([`<!doctype html><meta http-equiv="Content-Security-Policy" content="${PREVIEW_POLICY}">${html}`], { type: "text/html;charset=utf-8" });
}

const escapeAttribute = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** How long a tab has to load its blob before the URL is revoked. */
const TAB_URL_MS = 60_000;

function openBlobs(top: Blob, ...urls: string[]): void {
  const url = URL.createObjectURL(top);
  window.open(url, "_blank", "noopener,noreferrer");
  window.setTimeout(() => [url, ...urls].forEach((u) => URL.revokeObjectURL(u)), TAB_URL_MS);
}

/**
 * Opens an HTML file in a new tab: a page of ours that shows it in a sandboxed frame without an
 * origin. The file keeps to this page's policy as well as its own, so both have PREVIEW_POLICY.
 */
export function openHtmlInNewTab(html: string, title: string): void {
  const fileUrl = URL.createObjectURL(previewBlob(html));
  const page = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${PREVIEW_POLICY}; frame-src blob:">
<title>${escapeAttribute(title)}</title>
<style>html,body,iframe{width:100%;height:100%;margin:0;border:0}body{overflow:hidden;background:#fff}</style></head>
<body><iframe title="${escapeAttribute(title)}" sandbox="allow-scripts allow-forms allow-modals" referrerpolicy="no-referrer" src="${escapeAttribute(fileUrl)}"></iframe></body></html>`;
  openBlobs(new Blob([page], { type: "text/html" }), fileUrl);
}

/** Types a browser shows without running anything in them. */
const SHOWN_AS_IS = /^(?:image\/(?:png|jpe?g|gif|webp|avif|bmp)|application\/pdf|audio\/[\w.+-]+|video\/[\w.+-]+)$/;
const SHOWN_AS_TEXT = /^(?:text\/|application\/(?:json|javascript|xml)$|.*\+(?:xml|json)$)/;

/** Opens a file in a new tab: HTML and SVG framed (openHtmlInNewTab), other markup and code as plain text. Anything unknown is downloaded. */
export async function openFileInNewTab(file: Blob, name: string): Promise<void> {
  const type = file.type.split(";")[0]!.trim().toLowerCase();
  if (type === "text/html") return openHtmlInNewTab(await file.text(), name);
  if (type === "image/svg+xml") {
    return openHtmlInNewTab(`<img alt="" style="max-width:100%" src="data:image/svg+xml,${encodeURIComponent(await file.text())}">`, name);
  }
  if (SHOWN_AS_IS.test(type)) return openBlobs(new Blob([file], { type }));
  if (SHOWN_AS_TEXT.test(type)) return openBlobs(new Blob([file], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([file], { type: "application/octet-stream" }));
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), TAB_URL_MS);
}
