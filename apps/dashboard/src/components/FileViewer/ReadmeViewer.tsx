import React, { useEffect, useState, useMemo, useRef, useCallback, memo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import rehypeRaw from 'rehype-raw';
import { MermaidBlock } from '../Markdown/MermaidBlock';
import { AnswerImage, answerImageSchema } from '../Markdown/AnswerImage';
import rehypeSanitize from 'rehype-sanitize';
import rehypeSlug from 'rehype-slug';
import type { Components } from 'react-markdown';
import { BaseViewerProps } from './utils';
import { TableOfContents } from '../Canvas/TableOfContents';
import type { TocHeading } from '../Canvas/TableOfContents';
import { BrainLink, useIsBrainCollection } from './BrainLink';
import { brainHeader, brainLinkTarget, linkifyBrainMarkdown } from './brainMarkdown';

// Sanitize schema for file-provided markdown. Starts from rehype-sanitize's
// safe defaults (scripts / event handlers stripped; img `src` and anchor
// `href` restricted to http(s)/mailto) and additionally preserves the
// `checked` attribute so GFM task-list checkboxes still render their state.
const markdownSanitizeSchema = {
  ...answerImageSchema,
  attributes: {
    ...answerImageSchema.attributes,
    input: [...(answerImageSchema.attributes?.['input'] ?? []), 'checked'],
  },
};

// Loading spinner
const LoadingSpinner: React.FC = () => (
  <div className='absolute inset-0 flex items-center justify-center bg-background/90 z-10'>
    <div className='text-center'>
      <div className='animate-spin rounded-full h-12 w-12 border-b-2 border-border mx-auto mb-4'></div>
      <p className='text-muted-foreground'>Loading document...</p>
    </div>
  </div>
);

// Error box
const ErrorDisplay: React.FC<{ error: string }> = ({ error }) => (
  <div className='absolute inset-0 flex items-center justify-center bg-background z-10'>
    <div className='bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4 max-w-md'>
      <p className='text-red-800 dark:text-red-200 font-semibold'>Error loading document</p>
      <p className='text-red-600 dark:text-red-300 text-sm mt-1'>{error}</p>
    </div>
  </div>
);

interface ReadmeViewerProps extends BaseViewerProps {
  /** The caller knows the file is not a Brain's. Without it, outside the KB, nothing from outside is loaded. */
  notBrain?: boolean;
}

export const ReadmeViewer: React.FC<ReadmeViewerProps> = memo(({ source, notBrain }) => {
  // ----- State (always runs) -----
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [markdownContent, setMarkdownContent] = useState<string>('');
  const [tocHeadings, setTocHeadings] = useState<TocHeading[]>([]);
  const contentRef = useRef<HTMLDivElement>(null);

  // A Brain wiki page (its KB collection is a Brain): its details are shown as a header, and
  // footnote source ids and [[slug]] links open their files. Any other markdown renders exactly as written.
  const brainCollection = useIsBrainCollection(notBrain);
  const isBrain = brainCollection === true;
  // Until it is known not to be one, a file may be a Brain's: nothing from outside is loaded for it.
  const noOutside = brainCollection !== false;
  const renderedMarkdown = useMemo(
    () => (isBrain ? linkifyBrainMarkdown(brainHeader(markdownContent)) : markdownContent),
    [isBrain, markdownContent],
  );

  // ----- Stable key (always runs) -----
  const sourceKey = useMemo(() => {
    if (source instanceof File) {
      return `file-${source.name}-${source.size}-${source.lastModified}`;
    }
    return 'invalid-source';
  }, [source]);

  // ----- Document Loader (always runs) -----
  useEffect(() => {
    let mounted = true;

    const loadDocument = async (): Promise<void> => {
      try {
        setLoading(true);
        setError(null);

        // If source is a string → unsupported manually
        if (typeof source === 'string') {
          throw new Error('Document content is not supported');
        }

        if (!source) {
          throw new Error('No document source provided');
        }

        if (source.size === 0) {
          throw new Error('File is empty');
        }

        const content = await source.text();

        if (!content || content.length === 0) {
          throw new Error('Document content is empty');
        }

        if (mounted) setMarkdownContent(content);
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Failed to load document';
        if (mounted) setError(msg);
      } finally {
        if (mounted) setLoading(false);
      }
    };

    void loadDocument();

    return (): void => {
      mounted = false;
    };
  }, [sourceKey, source]);

  // ----- Table of contents (always runs) -----
  // Read headings back from the rendered DOM rather than re-parsing the
  // markdown: rehype-slug already assigned each h1-h3 a real `id` (surfaced
  // to us via the id prop wired into the heading components below), so this
  // guarantees the TOC always matches exactly what's actually scrollable —
  // no separate parser to drift out of sync with rehype-sanitize's
  // clobber-prefixing or slug de-duplication. Mirrors Canvas's TOC, which
  // reads live BlockNote blocks instead of a parallel source of truth.
  useEffect(() => {
    if (loading || error || !markdownContent) {
      setTocHeadings([]);
      return;
    }
    const container = contentRef.current;
    if (!container) return;
    const headings = Array.from(container.querySelectorAll<HTMLHeadingElement>('h1, h2, h3'))
      .map(el => ({
        id: el.id,
        text: el.textContent?.trim() ?? '',
        level: Number(el.tagName.charAt(1)),
      }))
      .filter(h => h.id && h.text);
    setTocHeadings(headings);
  }, [loading, error, markdownContent]);

  const handleHeadingClick = useCallback((id: string) => {
    contentRef.current?.querySelector(`#${CSS.escape(id)}`)?.scrollIntoView({
      behavior: 'smooth',
      block: 'center',
    });
  }, []);

  // ----- Markdown components (always runs) -----
  // NOTE: Colors here use CSS-variable design tokens (text-foreground,
  // text-muted-foreground, border-border, bg-muted). These flip with the
  // active `data-theme`. We deliberately do NOT use Tailwind `dark:` variants
  // for text color: this app themes via `data-theme` + CSS variables and does
  // not consistently drive Tailwind's `.dark` class, so `dark:` text colors
  // can diverge from the surface background and become invisible. Every text
  // node must carry an explicit token color so nothing relies on inherited
  // ambient color.
  const markdownComponents: Components = useMemo(
    () => ({
      h1: ({ id, children }) => (
        <h1
          id={id}
          className='text-4xl font-bold text-foreground mb-6 pb-2 border-b border-border scroll-mt-10'
        >
          {children}
        </h1>
      ),
      h2: ({ id, children }) => (
        <h2
          id={id}
          className='text-3xl font-semibold text-foreground mb-5 mt-8 pb-2 border-b border-border scroll-mt-10'
        >
          {children}
        </h2>
      ),
      h3: ({ id, children }) => (
        <h3 id={id} className='text-2xl font-semibold text-foreground mb-4 mt-6 scroll-mt-10'>
          {children}
        </h3>
      ),
      h4: ({ id, children }) => (
        <h4 id={id} className='text-xl font-semibold text-foreground mb-3 mt-5'>
          {children}
        </h4>
      ),
      h5: ({ id, children }) => (
        <h5 id={id} className='text-lg font-semibold text-foreground mb-2 mt-4'>
          {children}
        </h5>
      ),
      h6: ({ id, children }) => (
        <h6 id={id} className='text-base font-semibold text-muted-foreground mb-2 mt-4'>
          {children}
        </h6>
      ),
      p: ({ children }) => <p className='text-foreground leading-relaxed mb-4'>{children}</p>,
      a: ({ id, href, children }) => {
        const brainTarget = isBrain ? brainLinkTarget(href) : null;
        if (brainTarget) return <BrainLink target={brainTarget}>{children}</BrainLink>;
        // Brain pages are written by an agent from other people's words: a link out shows where it goes. A link
        // within the page (a footnote's number, and back) stays one.
        if (noOutside && href?.startsWith('#')) {
          return (
            <a
              id={id}
              href={href}
              className='text-action-primary cursor-pointer'
              onClick={event => {
                // rehype-sanitize prefixes every id once more, and leaves the links to them as they were.
                event.preventDefault();
                handleHeadingClick(`user-content-${href.slice(1)}`);
              }}
              data-track-category='FileViewer'
              data-track-name='open-brain-footnote'
            >
              {children}
            </a>
          );
        }
        if (noOutside) {
          return (
            <span>
              {children} ({href})
            </span>
          );
        }
        return (
          <a
            href={href}
            className='text-action-primary underline'
            target='_blank'
            rel='noopener noreferrer'
          >
            {children}
          </a>
        );
      },
      ul: ({ children }) => (
        <ul className='list-disc pl-6 mb-4 space-y-1 text-foreground'>{children}</ul>
      ),
      ol: ({ children }) => (
        <ol className='list-decimal pl-6 mb-4 space-y-1 text-foreground'>{children}</ol>
      ),
      li: ({ id, children }) => (
        <li id={id} className='text-foreground leading-relaxed'>
          {children}
        </li>
      ),
      strong: ({ children }) => (
        <strong className='font-semibold text-foreground'>{children}</strong>
      ),
      em: ({ children }) => <em className='italic text-foreground'>{children}</em>,
      del: ({ children }) => <del className='line-through text-muted-foreground'>{children}</del>,
      blockquote: ({ children }) => (
        <blockquote className='border-l-4 border-border pl-4 italic text-muted-foreground my-4'>
          {children}
        </blockquote>
      ),
      hr: () => <hr className='border-border my-6' />,
      // In a Brain never loaded: its address could carry the page's text to another host.
      img: ({ src, alt }) =>
        noOutside ? (
          <span>[image: {alt}]</span>
        ) : (
          <AnswerImage src={src} alt={alt} className='max-w-full h-auto rounded my-4' />
        ),
      table: ({ children }) => (
        <div className='overflow-x-auto mb-4'>
          <table className='w-full border-collapse text-foreground'>{children}</table>
        </div>
      ),
      thead: ({ children }) => <thead className='bg-muted'>{children}</thead>,
      th: ({ children }) => (
        <th className='border border-border px-3 py-2 text-left font-semibold text-foreground'>
          {children}
        </th>
      ),
      td: ({ children }) => (
        <td className='border border-border px-3 py-2 text-foreground align-top'>{children}</td>
      ),
      pre: ({ children }) => {
        const child: unknown = Array.isArray(children) ? children[0] : children;
        const childClass =
          child && typeof child === 'object' && 'props' in child
            ? String((child as { props?: { className?: string } }).props?.className ?? '')
            : '';
        if (childClass.includes('language-mermaid')) return <>{children}</>;
        return (
          <pre className='bg-muted border border-border rounded-lg p-4 mb-4 overflow-x-auto'>
            {children}
          </pre>
        );
      },
      code: ({ children, className, ...props }): React.ReactElement => {
        if (className?.includes('language-mermaid')) {
          const chart = Array.isArray(children)
            ? children.join('')
            : typeof children === 'string'
              ? children.replace(/\n$/, '')
              : '';
          return <MermaidBlock chart={chart} messageId='readme-viewer' />;
        }
        const isInline = !className?.includes('language-');
        if (isInline) {
          return (
            <code
              className='bg-muted text-red-600 dark:text-red-400 px-1.5 py-0.5 rounded text-sm font-mono'
              {...props}
            >
              {children}
            </code>
          );
        }
        return (
          <code className={`${className || ''} text-sm`} {...props}>
            {children}
          </code>
        );
      },
    }),
    [isBrain, noOutside, handleHeadingClick],
  );

  // ----- Rendering (safe conditional) -----
  // `text-foreground` on the root guarantees a theme-correct base color for any
  // element the component map does not explicitly cover.
  //
  // The root is a BOUNDED, non-scrolling box (`h-full`, no overflow of its
  // own) — it's the containing block the TOC is positioned against. Scrolling
  // happens one level down, on `contentRef`. Nesting the TOC inside the
  // scrolling div (like the markdown content) would make it a normal-flow
  // sibling of the scrolled content, so its `top: 50%` would resolve against
  // the full document height and drift with scroll instead of staying pinned
  // to the viewport — mirrors Canvas's `containerRef` (non-scrolling) vs. its
  // inner `overflow-auto` editor pane in CollaborativeCanvasEditor.
  return (
    <div className='relative h-full bg-background text-foreground font-sans'>
      {loading && <LoadingSpinner />}
      {error && !loading && <ErrorDisplay error={error} />}

      {!loading && !error && markdownContent && (
        <>
          <TableOfContents headings={tocHeadings} onHeadingClick={handleHeadingClick} />
          <div className='h-full overflow-y-auto' ref={contentRef}>
            <div className='px-10 py-10 lg:px-20'>
              <div className='max-w-4xl mx-auto'>
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  rehypePlugins={[
                    // A Brain page's HTML stays text.
                    ...(noOutside ? [] : [rehypeRaw]),
                    rehypeSlug,
                    [rehypeSanitize, markdownSanitizeSchema],
                    rehypeHighlight,
                  ]}
                  components={markdownComponents}
                >
                  {renderedMarkdown}
                </ReactMarkdown>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
});

ReadmeViewer.displayName = 'ReadmeViewer';
export default ReadmeViewer;
