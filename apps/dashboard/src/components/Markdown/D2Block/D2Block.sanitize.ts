import { sanitizeDiagramSvg } from '../diagramSvg';

/**
 * Only http(s) links, in-document fragments (`#id`) and scheme-less relative URLs
 * survive. Every other scheme — `javascript:`, `data:`, `vbscript:`, `mailto:`, … —
 * is rejected. DOMPurify strips whitespace/control characters from the value before
 * testing it, so obfuscations such as `java\tscript:` or leading spaces are covered.
 *
 * Per RFC 3986 a URI has a scheme iff a `:` appears before the first `/`, `?` or `#`,
 * so the second branch accepts only values with no colon in that leading segment.
 */
export const D2_SAFE_URI_REGEXP = /^(?:https?:|[^:/?#]*(?:[/?#]|$))/i;

/**
 * Sanitize a D2-compiled SVG before it is cached or injected via dangerouslySetInnerHTML.
 *
 * D2 source arrives from chat/markdown (any member, any app with chat:write, or agent
 * output), and the compiler copies `link:` values verbatim into `<a href>` in the SVG.
 * rehype-sanitize runs on the markdown AST before the SVG exists, so it cannot see these
 * anchors. Without this pass a `link: "javascript:..."` shape executes on click in the
 * dashboard origin (XYNE-65425).
 *
 * On top of sanitizeDiagramSvg this restricts link schemes to http(s).
 */
export const sanitizeD2Svg = (svg: string): string =>
  sanitizeDiagramSvg(svg, { ALLOWED_URI_REGEXP: D2_SAFE_URI_REGEXP });
