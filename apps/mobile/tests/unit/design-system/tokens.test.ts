import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

import { GENERATED_CSS_PATH, generateCss } from '../../../src/design-system/generate';
import { mix, parseColor } from '../../../src/design-system/tokens/color';
import {
  allThemes,
  extendDefault,
  resolveRoles,
  resolveTheme,
} from '../../../src/design-system/tokens/palettes';
import { SEMANTIC_ROLES, cssVar } from '../../../src/design-system/tokens/roles';
import { shadowVar } from '../../../src/design-system/tokens/shape';
import { FONTS, TEXT_STEPS } from '../../../src/design-system/tokens/typography';

const APP_ROOT = resolve(import.meta.dirname, '..', '..', '..');

test('the committed CSS matches the tokens it was generated from', () => {
  assert.equal(
    readFileSync(resolve(APP_ROOT, GENERATED_CSS_PATH), 'utf8'),
    generateCss(),
    'generated/ is stale — run `pnpm run theme:generate` and commit the result',
  );
});

test('every theme defines every role', () => {
  for (const theme of allThemes()) {
    for (const role of SEMANTIC_ROLES) {
      assert.ok(
        typeof theme.roles[role] === 'string' && theme.roles[role].length > 0,
        `theme '${theme.id}' (${theme.mode}) is missing '${role}'`,
      );
    }
  }
});

/**
 * Uniwind builds the `@theme` block that registers Tailwind utilities from the
 * *first* theme only. A role missing there generates no utility class at all,
 * and does so silently — no warning, no build failure, just a class that never
 * matches. `light` is first, so it has to carry the union.
 */
test('the light variant declares every role any variant declares', () => {
  const css = generateCss();
  const blocks = new Map<string, string>();

  for (const match of css.matchAll(/@variant (\w+) \{([^}]*)\}/g)) {
    blocks.set(match[1] ?? '', match[2] ?? '');
  }

  const light = blocks.get('light');
  assert.ok(light !== undefined, 'generated CSS has no `light` variant');

  for (const [variant, block] of blocks) {
    for (const role of SEMANTIC_ROLES) {
      if (!block.includes(cssVar(role))) continue;

      assert.ok(
        light.includes(cssVar(role)),
        `'${cssVar(role)}' is in '${variant}' but not 'light', so it generates no utility class`,
      );
    }
  }
});

test('an unknown stored theme id falls back instead of throwing', () => {
  // A preference outlives the build that wrote it: someone who picks a palette
  // and then installs an older build must still be able to launch.
  const theme = resolveTheme('nope' as never, 'dark');

  assert.equal(theme.variant, 'dark');
  assert.equal(theme.mode, 'dark');
});

test('mixing in oklab matches the ends and keeps alpha', () => {
  assert.equal(mix('#ff0000', 1, '#0000ff'), '#ff0000');
  assert.equal(mix('#ff0000', 0, '#0000ff'), '#0000ff');
  assert.equal(mix('#f0716a', 0.15, 'transparent'), 'rgba(240, 113, 106, 0.15)');
  assert.equal(parseColor('rgba(0, 0, 0, 0.06)').a, 0.06);
});

test('state colours get their derived roles unless a theme pins them', () => {
  const light = resolveTheme('default', 'light').roles;

  assert.equal(light.focus, light.accent);
  assert.match(light['danger-soft'], /^rgba\(/, 'soft is the colour, see-through');
  assert.notEqual(light['accent-pressed'], light.accent);
  // Set by design, not mixed.
  assert.equal(light['info-soft-foreground'], '#1a73e8');
});

test('a theme built on the default inherits everything it does not name', () => {
  const palette = extendDefault(
    { light: 'light', dark: 'dark' },
    { light: { base: { accent: '#2f7cf6' } }, dark: {} },
  );
  const roles = resolveRoles(palette.light);
  const base = resolveTheme('default', 'light').roles;

  assert.equal(roles.accent, '#2f7cf6');
  assert.equal(roles.background, base.background);
  assert.notEqual(roles['accent-soft'], base['accent-soft'], 'derived roles follow the new accent');
});

test('every text step, radius and font is in the generated theme', () => {
  const css = generateCss();

  for (const [name, step] of Object.entries(TEXT_STEPS)) {
    assert.ok(css.includes(`--text-${name}: ${step.size}px;`), `text-${name} missing`);
  }
  for (const [weight, family] of Object.entries(FONTS)) {
    assert.ok(css.includes(`--font-${weight}: '${family}';`), `font-${weight} missing`);
  }
  assert.ok(css.includes('--radius-field:'));
  assert.ok(css.includes(shadowVar('overlay')));
});
