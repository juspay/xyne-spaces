import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ComposerProviderRow } from './ComposerProviderRow';

const options = [
  { value: '__agent_default__', label: 'Agent default' },
  { value: 'claude', label: 'Claude' },
];

describe('ComposerProviderRow', () => {
  it('lists every provider and marks the picked one', () => {
    const html = renderToStaticMarkup(
      <ComposerProviderRow provider={{ options, selected: 'claude', onSelect: () => {} }} />,
    );
    expect(html).toContain('Agent default');
    expect(html).toContain('Claude');
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-checked="true"[^>]*>Claude</);
  });

  it('locks the choices and shows progress while saving', () => {
    const html = renderToStaticMarkup(
      <ComposerProviderRow
        provider={{ options, selected: 'claude', onSelect: () => {}, saving: true }}
      />,
    );
    expect(html.match(/disabled=""/g)).toHaveLength(2);
    expect(html).toContain('aria-label="Saving"');
  });
});
