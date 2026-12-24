import { describe, expect, it } from 'vitest';
import { isScriptUrl, isWebUrl } from './safeUrl';

describe('isWebUrl', () => {
  it('accepts http and https addresses', () => {
    expect(isWebUrl('https://example.com')).toBe(true);
    expect(isWebUrl('http://localhost:5173/a')).toBe(true);
  });

  it('refuses anything else', () => {
    for (const url of [
      'javascript:alert(1)',
      'data:text/html,x',
      'file:///etc/passwd',
      'mailto:a@b.c',
      '/relative/path',
      '',
      null,
      undefined,
    ]) {
      expect(isWebUrl(url)).toBe(false);
    }
  });
});

describe('isScriptUrl', () => {
  it('flags addresses that run code or open local files', () => {
    for (const url of [
      'javascript:alert(1)',
      ' JavaScript:alert(1)',
      'java\tscript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
    ]) {
      expect(isScriptUrl(url)).toBe(true);
    }
  });

  it('lets web, mail and in-app addresses through', () => {
    for (const url of ['https://example.com', 'mailto:a@b.c', 'tel:+100', '/settings', '#top']) {
      expect(isScriptUrl(url)).toBe(false);
    }
  });
});
