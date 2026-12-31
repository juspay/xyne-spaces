// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  canvasBackgroundStyle,
  nextCanvasBackground,
  sandboxedPreviewPage,
} from '../designPreviewChrome';
import { framedHtml } from '../../../../../utils/framedHtml';

describe('canvas background', () => {
  it('cycles light → dark → checkerboard → light', () => {
    expect(nextCanvasBackground('light')).toBe('dark');
    expect(nextCanvasBackground('dark')).toBe('checkerboard');
    expect(nextCanvasBackground('checkerboard')).toBe('light');
  });

  it('gives each background its own style', () => {
    expect(canvasBackgroundStyle('light')).toEqual({});
    expect(canvasBackgroundStyle('dark')).toEqual({ backgroundColor: '#111214' });
    expect(canvasBackgroundStyle('checkerboard').backgroundImage).toContain('linear-gradient');
  });
});

describe('sandboxed new-tab page', () => {
  const design = '<h1 class="big">Hi & bye</h1><script>go()</script>';
  const page = sandboxedPreviewPage(design, 'Bean There');
  const parsed = new DOMParser().parseFromString(page, 'text/html');

  it('runs the design in a sandbox with no same-origin access', () => {
    expect(page).toContain('sandbox="allow-scripts allow-forms allow-modals"');
    expect(page).not.toContain('allow-same-origin');
    expect(page).not.toContain('allow-top-navigation');
  });

  it('holds the design in the frame itself, without an address', () => {
    const frame = parsed.querySelector('iframe');
    expect(frame?.hasAttribute('src')).toBe(false);
    expect(frame?.getAttribute('srcdoc')).toBe(framedHtml(design));
    expect(page).not.toMatch(/blob:[^;]/);
  });

  it('runs no script in the outer page, whatever the title and design hold', () => {
    const other = new DOMParser().parseFromString(
      sandboxedPreviewPage('"></iframe><script>x</script>', '</title><script>x</script>'),
      'text/html',
    );
    expect(parsed.querySelector('script')).toBeNull();
    expect(other.querySelector('script')).toBeNull();
    expect(other.title).toBe('</title><script>x</script>');
  });
});
