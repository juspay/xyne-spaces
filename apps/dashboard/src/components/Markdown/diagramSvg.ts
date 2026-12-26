import DOMPurify, { type Config } from 'dompurify';
import { v4 as uuidv4 } from 'uuid';

/** Elements that show a file from an address. */
const MEDIA_TAGS = ['img', 'image', 'picture', 'source', 'video', 'audio', 'input', 'feimage'];

/** Elements that animate another one, found by its id anywhere on the page. */
const ANIMATION_TAGS = ['animate', 'animatecolor', 'animatemotion', 'animatetransform', 'set'];

/** Controls, and what they open: a picture has none. */
const CONTROL_TAGS = ['button', 'dialog', 'form', 'select', 'textarea'];

/** CSS without addresses to load; embedded data and in-document references stay. */
export const withoutCssAddresses = (css: string): string =>
  css
    .replace(/[\\<]/g, '')
    .replace(/@import/gi, 'none')
    .replace(/image-set\(/gi, 'none(')
    .replace(/url\(\s*(?!["']?(?:data:|#))/gi, 'none(');

/** The id the app gives Mermaid to draw with; its SVG refers to it. */
const MERMAID_ID = /^mermaid-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;

/** The diagram tools' own animations and fonts. The app's libraries name line animations the same. */
const LINE_ANIMATION = /^(?:dash|dashdraw|edge-animation-frame)$/;
const BOARD_ANIMATION = /^d2Transition-[\w-]+$/;
const OWN_FONT = /^["']?d2-/;

/** Whether these are a tool's own keyframes: a line's may only move its dashes. */
const isOwnAnimation = ({ name, cssRules }: CSSKeyframesRule): boolean =>
  BOARD_ANIMATION.test(name) ||
  (LINE_ANIMATION.test(name) &&
    [...cssRules].every(frame =>
      [...(frame as CSSKeyframeRule).style].every(property => property === 'stroke-dashoffset'),
    ));

/**
 * CSS that styles the SVG with this id and nothing else on the page: a selector matches only inside
 * it. An animation, a font or a layer belongs to the whole page, so only the tools' own are kept.
 */
function onlyWithin(id: string, css: string): string {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  const within = `:where(#${id}, #${id} *)`;
  const keep = (rule: CSSRule): string => {
    if (rule instanceof CSSMediaRule) {
      return `@media ${rule.conditionText}{${[...rule.cssRules].map(keep).join('\n')}}`;
    }
    if (rule instanceof CSSStyleRule) {
      const written = rule.selectorText;
      // At the end of every selector in the list, where it says what the rule may match.
      rule.selectorText = written
        .split(',')
        .map(selector => selector.trim().replace(/(?:::[\w-]+)?$/, end => within + end))
        .join(', ');
      // A selector this can't be added to is left as it was; nested rules have selectors of their own.
      return rule.selectorText === written || rule.cssRules.length > 0 ? '' : rule.cssText;
    }
    const own =
      (rule instanceof CSSKeyframesRule && isOwnAnimation(rule)) ||
      (rule instanceof CSSFontFaceRule &&
        OWN_FONT.test(rule.style.getPropertyValue('font-family')));
    return own ? rule.cssText : '';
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
    FORBID_ATTR: ['background', 'popover', 'for'],
    ADD_ATTR: ['dominant-baseline'],
    HTML_INTEGRATION_POINTS: { foreignobject: true },
    ...options,
  };
  // A document of its own, so nothing loads while it is cleaned.
  const body = DOMPurify.sanitize(svg, { ...config, RETURN_DOM: true });
  const picture = body.firstElementChild;
  // Any other id could be that of something else on the page.
  if (picture && !MERMAID_ID.test(picture.id)) picture.id = `diagram-${uuidv4()}`;
  body.querySelectorAll('style').forEach(element => {
    element.textContent = onlyWithin(
      picture?.id ?? '',
      withoutCssAddresses(element.textContent ?? ''),
    );
  });
  body.querySelectorAll('*').forEach(element => {
    for (const { name, value } of [...element.attributes]) {
      if (/url|image-set|\\/i.test(value) && name !== 'href' && name !== 'xlink:href') {
        element.setAttribute(name, withoutCssAddresses(value));
      }
    }
  });
  // Last, so what is injected is what the sanitizer returned.
  return DOMPurify.sanitize(body.innerHTML, config);
}
