import DOMPurify, { type Config } from 'dompurify';
import { v4 as uuidv4 } from 'uuid';

/** Elements that show a file from an address. */
const MEDIA_TAGS = ['img', 'image', 'picture', 'source', 'video', 'audio', 'input', 'feimage'];

/** Elements that animate another one, found by its id anywhere on the page. */
const ANIMATION_TAGS = ['animate', 'animatecolor', 'animatemotion', 'animatetransform', 'set'];

/** Controls, and what they open: a picture has none. */
const CONTROL_TAGS = ['button', 'dialog', 'form', 'select', 'textarea'];

/** CSS without addresses to load or areas that drag the window; embedded data and in-document references stay. */
export const withoutCssAddresses = (css: string): string =>
  css
    .replace(/[\\<]/g, '')
    .replace(/@import/gi, 'none')
    .replace(/app-region/gi, 'none')
    .replace(/image-set\(/gi, 'none(')
    .replace(/url\(\s*(?!["']?(?:data:|#))/gi, 'none(');

/** The data attributes Mermaid's styles look at; the app looks up its own elements by others. */
const STYLED_DATA = ['data-look', 'data-color-id'];

/** What a picture is to a screen reader; the app looks up its dialogs and menus by other roles. */
const PICTURE_ROLE = /^(?:img|graphics-document document)$/;

/** The id the app gives Mermaid to draw with; its SVG refers to it. */
const MERMAID_ID = /^mermaid-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;

/** The diagram tools' own animations and fonts. The app's libraries name line animations the same. */
const LINE_ANIMATION = /^(?:dash|dashdraw|edge-animation-frame)$/;
const D2_ANIMATION = /^(?:d2Transition-[\w-]+|shapeappear)$/;
const OWN_FONT = /^["']?d2-/;
/** D2's names for its animations and fonts, where a style uses them. */
const D2_NAMES = /(?<![\w#-])(?:d2Transition-|shapeappear(?![\w-])|d2-)/g;

/** Whether these are a tool's own keyframes: a line's may only move its dashes. */
const isOwnAnimation = ({ name, cssRules }: CSSKeyframesRule): boolean =>
  D2_ANIMATION.test(name) ||
  (LINE_ANIMATION.test(name) &&
    [...cssRules].every(frame =>
      [...(frame as CSSKeyframeRule).style].every(property => property === 'stroke-dashoffset'),
    ));

/** Puts the picture's id before the ids inside it, and in what refers to them. */
function withOwnIds(
  body: Element,
  picture: Element,
): (css: string, before: '#' | 'url(#') => string {
  const inner = new Set<string>();
  body.querySelectorAll('[id]').forEach(element => {
    if (element.id.startsWith(picture.id)) return;
    inner.add(element.id);
    element.id = `${picture.id}-${element.id}`;
  });
  const own = (id: string): string => (inner.has(id) ? `${picture.id}-${id}` : id);
  const inUrls = (text: string): string =>
    text.replace(
      /url\(\s*(["']?)#([^"')]+)/gi,
      (_, quote: string, id: string) => `url(${quote}#${own(id)}`,
    );
  body.querySelectorAll('*').forEach(element => {
    for (const { name, value } of [...element.attributes]) {
      if (/^(?:xlink:)?href$/.test(name) && value.startsWith('#')) {
        element.setAttribute(name, `#${own(value.slice(1))}`);
      } else if (/^aria-(?:labelledby|describedby)$/.test(name)) {
        element.setAttribute(name, value.split(/\s+/).map(own).join(' '));
      } else if (/url\(/i.test(value)) {
        element.setAttribute(name, inUrls(value));
      }
    }
  });
  return (css, before) =>
    before === '#' ? css.replace(/#([\w-]+)/g, (_, id: string) => `#${own(id)}`) : inUrls(css);
}

/**
 * CSS that styles the SVG with this id and nothing else on the page: a selector matches only inside
 * it. An animation, a font or a layer belongs to the whole page, so only the tools' own are kept,
 * and D2's get the picture's id before their names.
 */
function onlyWithin(id: string, css: string, ownIds: ReturnType<typeof withOwnIds>): string {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(ownIds(css, 'url(#'));
  const within = `:where(#${id}, #${id} *)`;
  const ownNames = (style: string): string => style.replace(D2_NAMES, `${id}-$&`);
  const keep = (rule: CSSRule): string => {
    if (rule instanceof CSSMediaRule) {
      return `@media ${rule.conditionText}{${[...rule.cssRules].map(keep).join('\n')}}`;
    }
    if (rule instanceof CSSStyleRule) {
      // No tool uses `:has()`, which is slow to match in a large picture.
      if (/:has\(/i.test(rule.selectorText)) return '';
      const written = rule.selectorText;
      // At the end of every selector in the list, where it says what the rule may match.
      rule.selectorText = ownIds(written, '#')
        .split(',')
        .map(selector => selector.trim().replace(/(?:::[\w-]+)?$/, end => within + end))
        .join(', ');
      // A selector this can't be added to is left as it was; nested rules have selectors of their own.
      if (rule.selectorText === written || rule.cssRules.length > 0) return '';
      return `${rule.selectorText}{${ownNames(rule.style.cssText)}}`;
    }
    if (rule instanceof CSSKeyframesRule && isOwnAnimation(rule)) {
      const frames = [...rule.cssRules].map(frame => frame.cssText).join('');
      return `@keyframes ${ownNames(rule.name)}{${frames}}`;
    }
    if (rule instanceof CSSFontFaceRule) {
      const family = rule.style.getPropertyValue('font-family');
      if (!OWN_FONT.test(family)) return '';
      return `@font-face{${ownNames(`font-family:${family}`)};src:${rule.style.getPropertyValue('src')}}`;
    }
    return '';
  };
  return [...sheet.cssRules].map(keep).join('\n');
}

/**
 * A drawn diagram's SVG, safe to inject: no scripts or handlers, nothing in it loads, and its CSS
 * styles only the diagram. Inject it into an element with `contain: content`, so nothing in it is
 * placed over the rest of the page.
 * `foreignObject` stays an HTML integration point so labels written in HTML render.
 */
export function sanitizeDiagramSvg(svg: string, options: Config = {}): string {
  const config: Config = {
    ADD_TAGS: ['foreignobject'],
    FORBID_TAGS: [...MEDIA_TAGS, ...ANIMATION_TAGS, ...CONTROL_TAGS],
    FORBID_ATTR: ['background', 'popover', 'for', 'aria-modal'],
    ALLOW_DATA_ATTR: false,
    ADD_ATTR: ['dominant-baseline', ...STYLED_DATA],
    HTML_INTEGRATION_POINTS: { foreignobject: true },
    ...options,
  };
  // A document of its own, so nothing loads while it is cleaned.
  const body = DOMPurify.sanitize(svg, { ...config, RETURN_DOM: true });
  const picture = body.firstElementChild;
  if (!picture) return '';
  // Any other id could be that of something else on the page.
  if (!MERMAID_ID.test(picture.id)) picture.id = `diagram-${uuidv4()}`;
  const ownIds = withOwnIds(body, picture);
  body.querySelectorAll('style').forEach(element => {
    const css = withoutCssAddresses(element.textContent ?? '');
    element.textContent = onlyWithin(picture.id, css, ownIds);
  });
  body.querySelectorAll('*').forEach(element => {
    for (const { name, value } of [...element.attributes]) {
      if (name === 'role' && !PICTURE_ROLE.test(value)) element.removeAttribute(name);
      if (name === 'href' || name === 'xlink:href') continue;
      const named = /^(?:style|font-family)$/.test(name)
        ? value.replace(D2_NAMES, `${picture.id}-$&`)
        : value;
      const cleaned = /url|image-set|app-region|\\/i.test(named)
        ? withoutCssAddresses(named)
        : named;
      if (cleaned !== value) element.setAttribute(name, cleaned);
    }
  });
  // Last, so what is injected is what the sanitizer returned.
  return DOMPurify.sanitize(body.innerHTML, config);
}
