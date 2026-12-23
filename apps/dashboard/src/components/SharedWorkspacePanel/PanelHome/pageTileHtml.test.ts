// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { PAGE_TILE_POLICY, pageTileHtml } from './pageTileHtml';

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

describe('pageTileHtml', () => {
  it('puts the network rule first, before the page code', () => {
    const doc = parse(
      pageTileHtml(
        '<!DOCTYPE html><html><head><script>fetch("https://x.test")</script><base href="https://x.test/"></head><body><p>Hi</p></body></html>',
      ),
    );
    const first = doc.head.firstElementChild;
    expect(first?.tagName).toBe('META');
    expect(first?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
    expect(first?.getAttribute('content')).toBe(PAGE_TILE_POLICY);
    expect(doc.querySelector('p')?.textContent).toBe('Hi');
  });

  it('allows only inline styles and data: images and fonts', () => {
    const rules = PAGE_TILE_POLICY.split('; ');
    expect(rules).toEqual([
      "default-src 'none'",
      'img-src data:',
      'font-src data:',
      "style-src 'unsafe-inline'",
      "form-action 'none'",
      "base-uri 'none'",
    ]);
    expect(PAGE_TILE_POLICY).not.toMatch(/script-src|unsafe-eval|\*|blob:|https?:/);
  });

  it('removes auto-redirects wherever they are and in any case', () => {
    const doc = parse(
      pageTileHtml(
        '<html><head><meta http-equiv="refresh" content="0;url=https://x.test"></head><body><meta HTTP-EQUIV="Refresh" content="1;url=https://y.test"><p>Hi</p></body></html>',
      ),
    );
    expect(doc.querySelectorAll('meta[http-equiv="refresh" i]')).toHaveLength(0);
    expect(doc.querySelector('p')?.textContent).toBe('Hi');
  });

  it('adds the rule to a page with no head or html tags', () => {
    const doc = parse(pageTileHtml('<script>navigator.sendBeacon("https://x.test")</script>'));
    expect(doc.head.firstElementChild?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
    expect(doc.head.querySelector('script')).not.toBeNull();
  });

  it('keeps the page doctype, or none', () => {
    const legacy =
      '<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN" "http://www.w3.org/TR/html4/loose.dtd"><p>x</p>';
    expect(pageTileHtml(legacy)).toMatch(/^<!DOCTYPE html PUBLIC "-\/\/W3C\/\/DTD HTML 4\.01/);
    expect(pageTileHtml('<!doctype html><p>x</p>')).toMatch(/^<!DOCTYPE html><html>/);
    expect(pageTileHtml('<p>x</p>')).toMatch(/^<html>/);
  });

  it('hides scrollbars in the tile', () => {
    const doc = parse(pageTileHtml('<p>x</p>'));
    expect(doc.head.querySelector('style')?.textContent).toContain('scrollbar-width:none');
  });
});
