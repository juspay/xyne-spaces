// A web page's link preview (Open Graph, Twitter cards, meta tags), read from its HTML. Moved here
// from the backend's linkPreviewService: the page comes back sealed through the egress gateway, so
// compose (linkPreview) reads it; with client encryption off it runs in the backend, the same code.
import { parse } from 'node-html-parser';
import type { LinkPreviewData } from './linkPreviewParser.js';

type Root = ReturnType<typeof parse>;

/** The page's host without `www.`, or the URL itself when it does not parse. */
export function linkPreviewDomainName(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** Resolves a relative URL against the page's URL. */
function resolveUrl(relativeUrl: string, baseUrl: string): string {
  try {
    if (relativeUrl.startsWith('http://') || relativeUrl.startsWith('https://')) return relativeUrl;
    return new URL(relativeUrl, new URL(baseUrl)).toString();
  } catch {
    return relativeUrl;
  }
}

const meta = (root: Root, selector: string) => root.querySelector(selector)?.getAttribute('content');

/** Title from Open Graph, Twitter, or the <title> tag; else the domain. */
function extractTitle(root: Root, url: string): string {
  const ogTitle = meta(root, 'meta[property="og:title"]');
  if (ogTitle) return ogTitle;
  const twitterTitle = meta(root, 'meta[name="twitter:title"]');
  if (twitterTitle) return twitterTitle;
  const titleTag = root.querySelector('title')?.rawText;
  if (titleTag) return titleTag.trim();
  return linkPreviewDomainName(url);
}

/** Description from Open Graph, Twitter, or the meta description. */
function extractDescription(root: Root): string | undefined {
  return (
    meta(root, 'meta[property="og:description"]') ||
    meta(root, 'meta[name="twitter:description"]') ||
    meta(root, 'meta[name="description"]') ||
    undefined
  );
}

/** Site name from Open Graph; else the domain. */
function extractSiteName(root: Root, url: string): string {
  return meta(root, 'meta[property="og:site_name"]') || linkPreviewDomainName(url);
}

/** Preview image from Open Graph or Twitter cards, else the page's first image. */
function extractImage(root: Root, url: string): string | undefined {
  for (const selector of [
    'meta[property="og:image"]',
    'meta[property="og:image:secure_url"]',
    'meta[name="twitter:image"]',
    'meta[name="twitter:image:src"]',
  ]) {
    const image = meta(root, selector);
    if (image && image.trim()) return resolveUrl(image.trim(), url);
  }
  const imgSrc = root.querySelector('img[src]')?.getAttribute('src');
  if (imgSrc && imgSrc.trim()) return resolveUrl(imgSrc.trim(), url);
  return undefined;
}

/** Favicon from the icon links, else `/favicon.ico`. */
function extractFavicon(root: Root, url: string): string | undefined {
  for (const selector of ['link[rel="icon"]', 'link[rel="shortcut icon"]', 'link[rel="apple-touch-icon"]']) {
    const favicon = root.querySelector(selector)?.getAttribute('href');
    if (favicon) return resolveUrl(favicon, url);
  }
  try {
    const parsedUrl = new URL(url);
    return `${parsedUrl.protocol}//${parsedUrl.host}/favicon.ico`;
  } catch {
    return undefined;
  }
}

/** The link preview of the page at `url` whose HTML is `html`. */
export function linkPreviewFromHtml(html: string, url: string): LinkPreviewData {
  const root = parse(html);
  return {
    url,
    title: extractTitle(root, url),
    description: extractDescription(root),
    siteName: extractSiteName(root, url),
    image: extractImage(root, url),
    favicon: extractFavicon(root, url),
  };
}
