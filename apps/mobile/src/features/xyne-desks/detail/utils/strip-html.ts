import { decodeEntitySet, isUnsafeToConvert, unsafeHtmlToText } from '@/src/utils/htmlText';

const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', '#39': "'", quot: '"' };

/** RN-safe HTML → plain text (no DOM). */
export function stripHtml(html: string): string {
  if (!html) return '';
  if (isUnsafeToConvert(html)) return unsafeHtmlToText(html);
  const withoutTags = html
    .replace(/<style\b[^<]*(?:<(?!\/style>)[^<]*)*<\/style>/gi, ' ')
    .replace(/<script\b[^<]*(?:<(?!\/script[\s>])[^<]*)*<\/script(?:\s[^>]*)?>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/div>/gi, '\n')
    // An email's `<!--<![endif]-->` is one tag with two `<`.
    .replace(/(?:<!--)?<[^<>]+>/g, ' ');
  return decodeEntitySet(withoutTags, ENTITIES)
    .replace(/&#(\d+);/g, (_, code: string) => {
      const n = Number(code);
      return Number.isFinite(n) ? String.fromCharCode(n) : '';
    })
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
