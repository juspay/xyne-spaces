import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

import { GENERATED_CSS_PATH, generateCss } from '../../../src/design-system/generate';
import { allThemes, extendDefault, resolveTheme } from '../../../src/design-system/tokens/palettes';
import { SEMANTIC_ROLES, cssVar } from '../../../src/design-system/tokens/roles';
import { boxShadow, shadowVar } from '../../../src/design-system/tokens/shape';
import { FONTS, TEXT_STEPS, fontVar } from '../../../src/design-system/tokens/typography';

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

test('a theme built on the default inherits everything it does not name', () => {
  const palette = extendDefault(
    { light: 'light', dark: 'dark' },
    { light: { roles: { accent: '#2f7cf6' } }, dark: {} },
  );
  const { roles } = palette.light;
  const base = resolveTheme('default', 'light').roles;

  assert.equal(roles.accent, '#2f7cf6');
  assert.equal(roles.background, base.background);
  assert.equal(roles['info-soft'], base['info-soft']);
});

test('no font key takes over a Tailwind weight class', () => {
  // `--font-medium` would turn `font-medium` into Inter on every classic screen.
  const css = generateCss();

  for (const weight of ['thin', 'light', 'normal', 'medium', 'semibold', 'bold', 'black']) {
    assert.ok(!css.includes(`--font-${weight}:`), `--font-${weight} overrides font-${weight}`);
  }
});

test('every text step, radius and font is in the generated theme', () => {
  const css = generateCss();

  for (const [name, step] of Object.entries(TEXT_STEPS)) {
    assert.ok(css.includes(`--text-${name}: ${step.size}px;`), `text-${name} missing`);
  }
  for (const [weight, family] of Object.entries(FONTS)) {
    assert.ok(css.includes(`${fontVar(weight)}: '${family}';`), `font-spaces-${weight} missing`);
  }
  assert.ok(css.includes('--radius-field:'));
  assert.ok(css.includes(shadowVar('overlay')));
});

test('a shadow read back from CSS gets its units again, its colours untouched', () => {
  // useCSSVariable strips the px, and React Native drops a boxShadow without them.
  assert.equal(boxShadow('0 0.25 3 0 #00000026'), '0px 0.25px 3px 0px #00000026');
  assert.equal(
    boxShadow('0 0.33 1.5 0 rgba(255, 255, 255, 0.016)'),
    '0px 0.33px 1.5px 0px rgba(255, 255, 255, 0.016)',
  );
  assert.equal(boxShadow('0px -1px 2px 0px #000'), '0px -1px 2px 0px #000');
  assert.equal(boxShadow(undefined), '');
});
