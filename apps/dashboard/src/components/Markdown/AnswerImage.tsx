import type { ImgHTMLAttributes, ReactElement } from 'react';
import { defaultSchema } from 'rehype-sanitize';
import { API_BASE_URL } from '../../config';
import { CLAW_API_BASE } from '../../services/claw/clawRequest';

/** The origins our own images are served from: this page, the API and Claw. */
function ownOrigins(): Set<string> {
  const origins = new Set<string>([window.location.origin]);
  for (const base of [API_BASE_URL, CLAW_API_BASE]) {
    try {
      origins.add(new URL(base, window.location.origin).origin);
    } catch {
      // A relative base is this page's origin, already in the set.
    }
  }
  return origins;
}

/**
 * Whether an image in rendered markdown may load by itself. Answers, messages and drafts can
 * carry text an agent copied from mail, PRs or web pages, and a remote image URL would send
 * whatever it encodes to that host the moment the message renders. Only our own origins load;
 * anything else is shown as a link the reader can choose to open.
 */
export function isOwnImageSrc(src: string | undefined): boolean {
  if (!src) return false;
  const trimmed = src.trim();
  if (/^data:image\//i.test(trimmed) || /^blob:/i.test(trimmed)) return true;
  try {
    const url = new URL(trimmed, window.location.href);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return ownOrigins().has(url.origin);
  } catch {
    return false;
  }
}

/** The host a remote image would have been fetched from, for its link text. */
function hostOf(src: string): string {
  try {
    return new URL(src).host;
  } catch {
    return src;
  }
}

/** Whether a source is a web address a link may open (not `javascript:` and the like). */
function isWebUrl(src: string): boolean {
  try {
    const { protocol } = new URL(src.trim());
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/** A remote image, not loaded: a link to it the reader can open (plain text if it isn't http(s)). */
export function RemoteImageLink({
  src,
  alt,
}: {
  src: string;
  alt?: string | undefined;
}): ReactElement {
  if (!isWebUrl(src)) {
    return (
      <span className='text-muted-foreground'>{alt ? `Image: ${alt}` : 'Image'} (not shown)</span>
    );
  }
  return (
    <a
      href={src}
      target='_blank'
      rel='noopener noreferrer nofollow'
      referrerPolicy='no-referrer'
      title='External images are not loaded automatically'
      className='text-muted-foreground underline'
    >
      {alt ? `Image: ${alt}` : 'Image'} ({hostOf(src)})
    </a>
  );
}

/**
 * rehype-sanitize's schema for markdown whose images are `AnswerImage`: no `<picture>`, whose sources name
 * images of their own that it never sees. The `<img>` inside one stays.
 */
export const answerImageSchema = {
  ...defaultSchema,
  tagNames: (defaultSchema.tagNames ?? []).filter(tag => tag !== 'picture' && tag !== 'source'),
};

/** react-markdown's `img`: our own images render, remote ones become a link. */
export function AnswerImage({
  node: _node,
  src,
  alt,
  // Raw HTML can name other images here, which the check above never sees.
  srcSet: _srcSet,
  sizes: _sizes,
  ...rest
}: ImgHTMLAttributes<HTMLImageElement> & { node?: unknown }): ReactElement {
  const source = typeof src === 'string' ? src : undefined;
  if (!isOwnImageSrc(source)) return <RemoteImageLink src={source ?? ''} alt={alt} />;
  return <img src={source} alt={alt ?? ''} loading='lazy' {...rest} />;
}
