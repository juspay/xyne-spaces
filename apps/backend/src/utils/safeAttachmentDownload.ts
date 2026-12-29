/**
 * Where the headers go: an Express response (`res`), or a typed route's reply (`reply`, whose
 * headers are sent with its answer).
 */
export type HeaderTarget = { setHeader(name: string, value: string): unknown } | { header(name: string, value: string): unknown };

export function headerSetter(target: HeaderTarget): (name: string, value: string) => void {
  return 'setHeader' in target ? (name, value) => void target.setHeader(name, value) : (name, value) => void target.header(name, value);
}

// MIME types that are safe to render inline in the browser.
// Everything else (text/html, image/svg+xml, xhtml, …) is forced to download
// so attacker-supplied markup cannot execute as active content in our origin
// (stored XSS). Client-supplied Content-Type is never echoed for these.
const SAFE_INLINE_MIME_TYPES = new Set<string>([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'application/pdf',
  'text/plain',
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
  'audio/x-wav',
  'audio/webm',
  'audio/ogg',
]);

// Image types allowed to render inline from image-only endpoints (avatars,
// custom emojis). SVG is included but served with a script-blocking CSP below.
const INLINE_IMAGE_MIME_TYPES = new Set<string>([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'image/svg+xml',
]);

interface SafeDownloadOptions {
  mimetype?: string | null;
  filename?: string | null;
}

/**
 * Sets response headers for an image-only streaming endpoint (avatars, custom
 * emojis) that are rendered via <img>. SVG stays renderable but is served with
 * a sandbox CSP so it cannot execute scripts on direct navigation. Any type
 * outside the image allowlist is downgraded to an opaque download. nosniff is
 * always sent.
 */
export function setSafeInlineImageHeaders(
  target: HeaderTarget,
  contentType?: string | null,
): void {
  const res = { setHeader: headerSetter(target) };
  const normalized = (contentType || '').split(';')[0].trim().toLowerCase();
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (!INLINE_IMAGE_MIME_TYPES.has(normalized)) {
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', 'attachment');
    return;
  }

  if (normalized === 'image/svg+xml') {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    );
  }
  res.setHeader('Content-Type', normalized);
}

/**
 * `attachment` with any file name: a header holds only Latin-1, so `filename*` carries the name (RFC 6266) and
 * `filename`, for old clients, has `_` for every other character.
 */
export function attachmentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '\\$&');
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/**
 * Sets Content-Type / Content-Disposition on an attachment download response.
 *
 * Known-safe types (images, pdf, plain text, audio/video) keep their inline
 * disposition so existing previews keep working. Any other type is served as
 * an opaque `application/octet-stream` download. `X-Content-Type-Options:
 * nosniff` is always sent so the browser cannot re-interpret the body as HTML.
 */
export function setSafeDownloadHeaders(
  target: HeaderTarget,
  { mimetype, filename }: SafeDownloadOptions,
): void {
  const res = { setHeader: headerSetter(target) };
  const normalized = (mimetype || '').split(';')[0].trim().toLowerCase();
  const isSafeInline = SAFE_INLINE_MIME_TYPES.has(normalized);
  const encodedFilename = encodeURIComponent(filename || 'download');

  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (isSafeInline) {
    res.setHeader('Content-Type', normalized);
    res.setHeader('Content-Disposition', `inline; filename="${encodedFilename}"`);
  } else {
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${encodedFilename}"`);
  }
}
