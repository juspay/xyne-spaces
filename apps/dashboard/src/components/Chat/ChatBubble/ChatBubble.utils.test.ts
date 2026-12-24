// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { isTouchOutsideLongPress } from './ChatBubble.utils';

const SVG_NS = 'http://www.w3.org/2000/svg';

const mount = (): { bubble: HTMLElement; portal: HTMLElement } => {
  const bubble = document.createElement('div');
  const portal = document.createElement('div');
  document.body.append(bubble, portal);
  return { bubble, portal };
};

afterEach(() => {
  document.body.innerHTML = '';
});

describe('isTouchOutsideLongPress', () => {
  it('lets a touch on the bubble itself start the long-press', () => {
    const { bubble } = mount();
    const text = document.createElement('span');
    bubble.append(text);
    expect(isTouchOutsideLongPress(text, bubble)).toBe(false);
  });

  it('skips a touch on an HTML element in a portal outside the bubble', () => {
    const { bubble, portal } = mount();
    const button = document.createElement('button');
    portal.append(button);
    expect(isTouchOutsideLongPress(button, bubble)).toBe(true);
  });

  it('skips a touch on an <svg> / <rect> (chart bar) in a portal outside the bubble', () => {
    const { bubble, portal } = mount();
    const svg = document.createElementNS(SVG_NS, 'svg');
    const rect = document.createElementNS(SVG_NS, 'rect');
    svg.append(rect);
    portal.append(svg);
    expect(isTouchOutsideLongPress(svg, bubble)).toBe(true);
    expect(isTouchOutsideLongPress(rect, bubble)).toBe(true);
  });

  it('lets a touch on an SVG icon inside the bubble start the long-press', () => {
    const { bubble } = mount();
    const svg = document.createElementNS(SVG_NS, 'svg');
    bubble.append(svg);
    expect(isTouchOutsideLongPress(svg, bubble)).toBe(false);
  });

  it('skips anything inside a data-prevent-drawer element, even within the bubble', () => {
    const { bubble } = mount();
    const wrap = document.createElement('div');
    wrap.setAttribute('data-prevent-drawer', 'true');
    const rect = document.createElementNS(SVG_NS, 'rect');
    wrap.append(rect);
    bubble.append(wrap);
    expect(isTouchOutsideLongPress(rect, bubble)).toBe(true);
  });

  it('does not skip a non-element target', () => {
    const { bubble } = mount();
    expect(isTouchOutsideLongPress(null, bubble)).toBe(false);
    expect(isTouchOutsideLongPress(document, bubble)).toBe(false);
  });
});
