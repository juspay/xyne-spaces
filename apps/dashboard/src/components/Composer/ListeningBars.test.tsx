import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ListeningBars } from './ListeningBars';

describe('ListeningBars', () => {
  it('draws five staggered bars with Tailwind classes only', () => {
    const html = renderToStaticMarkup(<ListeningBars />);
    expect(html.match(/voice-wave-bar/g)).toHaveLength(5);
    expect(html).not.toContain('style=');
    for (const delay of ['0ms', '120ms', '60ms', '180ms', '90ms']) {
      expect(html).toContain(`[animation-delay:${delay}]`);
    }
    expect(html).toContain('Listening…');
  });
});
