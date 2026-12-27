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

/** `html` with PREVIEW_POLICY, and no referrer for what it loads, ahead of everything in it. */
const withPolicy = (html: string): string =>
  `<!doctype html><meta http-equiv="Content-Security-Policy" content="${PREVIEW_POLICY}"><meta name="referrer" content="no-referrer">${html}`;

/**
 * The page that shows a previewed file, in a frame (public/preview.html). It is served sandboxed and
 * without a script policy, so every other Claw page can keep a strict one.
 */
export const PREVIEW_PAGE = `${import.meta.env.BASE_URL}preview.html`;

/** Generated scripts execute in an opaque origin and cannot access Claw's cookies or DOM. Never add allow-same-origin. */
export const PREVIEW_SANDBOX = "allow-scripts allow-forms allow-modals";

/**
 * Sends `html` to the preview page in `frame()`, which is framed in `page`, each time it asks: at
 * first, and when the file reloads itself. Returns a function that ends this.
 */
export function sendToPreview(page: Window, frame: () => Window | null | undefined, html: string): () => void {
  const onMessage = (event: MessageEvent): void => {
    if (!event.source || event.source !== frame() || event.data?.type !== "xyne-preview-ready") return;
    event.ports[0]?.postMessage(withPolicy(html));
  };
  page.addEventListener("message", onMessage);
  return () => page.removeEventListener("message", onMessage);
}

/** How long a tab has to load its blob before the URL is revoked. */
const TAB_URL_MS = 60_000;

function openBlob(blob: Blob): void {
  const url = URL.createObjectURL(blob);
  window.open(url, "_blank", "noopener,noreferrer");
  window.setTimeout(() => URL.revokeObjectURL(url), TAB_URL_MS);
}

/**
 * Opens an HTML file in a new tab: an empty page of ours, under this page's policy, that frames the
 * preview page. The file is never the tab's own page.
 */
export function openHtmlInNewTab(html: string, title: string): void {
  const tab = window.open("", "_blank");
  if (!tab) return;
  tab.opener = null;
  tab.document.title = title;
  const viewport = tab.document.createElement("meta");
  viewport.name = "viewport";
  viewport.content = "width=device-width, initial-scale=1";
  tab.document.head.append(viewport);
  const frame = tab.document.createElement("iframe");
  frame.title = title;
  frame.setAttribute("sandbox", PREVIEW_SANDBOX);
  frame.referrerPolicy = "no-referrer";
  frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0;background:#fff";
  frame.src = PREVIEW_PAGE;
  sendToPreview(tab, () => frame.contentWindow, html);
  tab.document.body.append(frame);
}

/** Types a browser shows without running anything in them. */
const SHOWN_AS_IS = /^(?:image\/(?:png|jpe?g|gif|webp|avif|bmp)|application\/pdf|audio\/[\w.+-]+|video\/[\w.+-]+)$/;
const SHOWN_AS_TEXT = /^(?:text\/|application\/(?:json|javascript|xml)$|.*\+(?:xml|json)$)/;

/** Opens a file in a new tab: HTML and SVG on the preview page, other markup and code as plain text. Anything unknown is downloaded. */
export async function openFileInNewTab(file: Blob, name: string): Promise<void> {
  const type = file.type.split(";")[0]!.trim().toLowerCase();
  if (type === "text/html") return openHtmlInNewTab(await file.text(), name);
  if (type === "image/svg+xml") {
    return openHtmlInNewTab(`<img alt="" style="max-width:100%" src="data:image/svg+xml,${encodeURIComponent(await file.text())}">`, name);
  }
  if (SHOWN_AS_IS.test(type)) return openBlob(new Blob([file], { type }));
  if (SHOWN_AS_TEXT.test(type)) return openBlob(new Blob([file], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([file], { type: "application/octet-stream" }));
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), TAB_URL_MS);
}
