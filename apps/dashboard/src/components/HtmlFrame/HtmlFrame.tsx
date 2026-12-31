import { forwardRef, useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import { framedHtml } from '../../utils/framedHtml';
import { inlineAuthenticatedImages } from '../../utils/inlineAuthenticatedImages';

interface HtmlFrameProps extends Pick<
  ComponentProps<'iframe'>,
  'className' | 'style' | 'onLoad' | 'scrolling' | 'tabIndex' | 'aria-hidden'
> {
  /** The page, with any script of the caller's own already in it; null while there is none. */
  html: string | null;
  title: string;
  scripts?: boolean;
  popups?: boolean;
  /**
   * Bring images on the app's own, signed-in addresses inline: a sandboxed page sends no cookies,
   * so they would fail. The page's scripts can read an image once it is inline.
   */
  inlineImages?: boolean;
  /** Shown while no page is ready. */
  fallback?: ReactNode;
}

/**
 * Puts an untrusted HTML file in a sandboxed frame. Callers choose scripts and popups, never
 * the sandbox itself: `allow-same-origin` would let the page reach the app and its session, and
 * `allow-popups-to-escape-sandbox` would let it open itself unsandboxed.
 */
export const HtmlFrame = forwardRef<HTMLIFrameElement, HtmlFrameProps>(function HtmlFrame(
  {
    html,
    title,
    scripts = true,
    popups = false,
    inlineImages = false,
    fallback = null,
    ...frameProps
  },
  ref,
) {
  const [page, setPage] = useState<string | null>(null);

  useEffect(() => {
    if (html === null) {
      setPage(null);
      return undefined;
    }
    let stale = false;
    const prepared = inlineImages
      ? inlineAuthenticatedImages(html).then(
          inlined => inlined.html,
          () => html,
        )
      : Promise.resolve(html);
    void prepared.then(ready => {
      if (!stale) setPage(framedHtml(ready, { scripts }));
    });
    return (): void => {
      stale = true;
    };
  }, [html, scripts, inlineImages]);

  if (html === null || page === null) return fallback;

  return (
    <iframe
      {...frameProps}
      ref={ref}
      title={title}
      sandbox={scripts ? `allow-scripts${popups ? ' allow-popups' : ''}` : ''}
      referrerPolicy='no-referrer'
      srcDoc={page}
    />
  );
});
