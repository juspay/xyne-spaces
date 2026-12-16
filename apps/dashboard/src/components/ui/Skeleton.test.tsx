import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Skeleton } from './Skeleton';

const classesOf = (html: string): string[] =>
  (html.match(/class="([^"]*)"/)?.[1] ?? '').split(/\s+/).filter(Boolean);

describe('dashboard Skeleton (drawn by @xyne/ui)', () => {
  it('draws the @xyne/ui placeholder and holds still under reduced motion', () => {
    const html = renderToStaticMarkup(<Skeleton className='h-4 w-1/2' />);
    expect(html).toContain('data-slot="skeleton"');
    expect(classesOf(html)).toEqual(
      expect.arrayContaining([
        'animate-pulse',
        'rounded-md',
        'bg-muted',
        'motion-reduce:animate-none',
        'h-4',
        'w-1/2',
      ]),
    );
  });

  it("lets a call site's radius replace rounded-md, as the old wrapper's CSS order did not", () => {
    const cls = classesOf(renderToStaticMarkup(<Skeleton className='size-8 rounded-full' />));
    expect(cls).toContain('rounded-full');
    expect(cls).not.toContain('rounded-md');
  });

  it('keeps a faint fill from the call site instead of bg-muted', () => {
    const cls = classesOf(renderToStaticMarkup(<Skeleton className='h-4 bg-muted/60' />));
    expect(cls).toContain('bg-muted/60');
    expect(cls).not.toContain('bg-muted');
  });

  it('works without a className and passes other props through', () => {
    const html = renderToStaticMarkup(<Skeleton aria-hidden='true' style={{ width: 120 }} />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('style="width:120px"');
    expect(html).not.toContain('undefined');
  });

  it('draws the search palette bar for tone="strong": a still gradient on a transparent fill', () => {
    const cls = classesOf(renderToStaticMarkup(<Skeleton tone='strong' className='h-3.5 w-16' />));
    expect(cls).toEqual(
      expect.arrayContaining(['search-skeleton-bar', 'bg-transparent', 'animate-none']),
    );
    expect(cls).not.toContain('animate-pulse');
    expect(cls).not.toContain('bg-muted');
  });

  it('does not put the tone on the DOM', () => {
    expect(renderToStaticMarkup(<Skeleton tone='strong' />)).not.toContain('tone=');
  });
});
