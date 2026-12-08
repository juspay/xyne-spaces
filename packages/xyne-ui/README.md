# @xyne/ui

Xyne's design system: [shadcn](https://ui.shadcn.com) components on [Base UI](https://base-ui.com), styled only through theme tokens.

The package is a set of wrappers, like shadcn. A host app imports a component and builds on it; the host owns the token values, the package owns the token names.

## Layout

The same layout as shadcn's monorepo `packages/ui`: one file per component, where the CLI puts it.

```
src/
├── components/   button.tsx, …       one file per component
├── lib/utils.ts  cn()
├── hooks/        added when a component needs one
├── tokens/       contract.ts         token names components rely on
└── styles/       tokens.css          default token chunk for hosts
```

```ts
import { Button } from "@xyne/ui/components/button";
import { cn } from "@xyne/ui/lib/utils";
```

## Using it in a host app

1. Depend on it: `"@xyne/ui": "workspace:*"`.
2. In the host's global CSS, let Tailwind see package classes:
   ```css
   @import "tailwindcss";
   @import "@xyne/ui/source.css";
   ```
3. Paste [`src/styles/tokens.css`](src/styles/tokens.css) below those imports. It holds Xyne's three themes (`:root` / `[data-theme="classic"]`, `summer_breeze`, `midnight`) and the Tailwind mapping. Edit any value; the file is now the host's.
4. Check the names in CI. Values and formats are up to the host, but every name in [`contract.ts`](src/tokens/contract.ts) must exist in every theme:
   ```bash
   node packages/xyne-ui/scripts/check-tokens.mjs path/to/global.css
   ```

The dashboard is the exception to step 3: its `global.css` already defines these names in its own format (`--color-primary: hsl(var(--primary))`), so it only imports `source.css` and runs the check (`pnpm --filter xyne-spaces-dashboard check:tokens`).

## Adding a component

`components.json` sets style `base-nova` on Base UI. From the repo root:

```bash
pnpm dlx shadcn@4.24.1 add <component> -c packages/xyne-ui
```

Then apply Xyne's changes in place and mark each with a `// xyne:` comment. To take a shadcn update, re-run with `--overwrite` and use `git diff` to re-apply the marked edits.

### Rules for package components

- Style only with token utilities (`bg-primary`, `rounded-lg`). When an arbitrary value needs a token, use `--theme(--color-primary)`, never `var(…)`: Tailwind inlines `--theme()` with the host's own value at build time. A `var(--primary)` breaks hosts that store bare numbers (`--primary: 0 97% 71%`), and a `var(--color-primary)` breaks hosts whose mapping is `@theme reference`, where that variable never exists at runtime. The dashboard is both.
- No hex colors, `hsl(var(--…))` or `dark:` variants. Each theme gets its look from its token values.
- No app code, analytics or routing. Those belong in host wrappers.
