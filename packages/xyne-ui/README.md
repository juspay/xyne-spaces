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

`source.css` also defines two Tailwind variants from shadcn's `tailwind.css`, `data-horizontal` and `data-vertical`, which base-nova components (Tabs) use for orientation. `shadcn init` would normally add them; the package brings them so hosts don't need `shadcn/tailwind.css`. shadcn's other custom variants are left out on purpose: names like `data-active` and `data-disabled` already mean something in hosts (29 classes in the dashboard), so each is added only when a component needs it.

A host that already defines these names in its own format (the dashboard's `--color-primary: hsl(var(--primary))`) skips step 3 and only imports `source.css` and runs the check.

## Adding a component

`components.json` sets style `base-nova` on Base UI. From the repo root:

```bash
pnpm dlx shadcn@4.24.1 add <component> -c packages/xyne-ui
```

Keep the generated file as shadcn writes it, with one edit: any class that reads a token through `var(--…)` reads it through `--theme(--…)` instead (see below). To take a shadcn update, re-run with `--overwrite` and re-apply that edit; the Button's tests fail if a `var(--…)` class comes back.

### What belongs in the package, and what doesn't

- **In the package:** shadcn's components as generated (plus the `--theme()` edit below), `cn`, and the default token set (`tokens.css`, `contract.ts`, `check-tokens`). Components read colors only through token names (`bg-primary`), so each host's own values apply.
- **In each host app:** anything specific to that app, built from the package's variants: a solid destructive look, an inverted or overlay look, sizing that differs from shadcn's (corners, padding, gaps), loading spinners, shapes like pill, analytics. A host does this in its own wrapper that adds classes on top of the package Button.

### Edit to generated files: `--theme()` instead of `var()`

shadcn writes a few classes that read a token directly, like `hover:bg-[color-mix(in_oklch,var(--secondary),…)]` and `rounded-[min(var(--radius-md),10px)]`. `var()` resolves in the browser, so it breaks in hosts whose tokens are bare numbers (`--secondary: 240 5% 96%`) or whose theme variables are declared with `@theme reference` and never reach the page; the dashboard has both. `--theme()` is replaced by Tailwind with the host's own theme value when it builds the host's CSS, so the same class works in every host and compiles to exactly shadcn's CSS in a standard shadcn setup.

Edited in `button.tsx`: the `secondary` hover (`--theme(--color-secondary)`, `--theme(--color-foreground)`) and the corners of `xs`, `sm`, `icon-xs` and `icon-sm` (`--theme(--radius-md)`).

## Rules for code built on top (host wrappers)

- Style with token utilities (`bg-primary`, `rounded-md`). When an arbitrary value needs a token, use `--theme(--color-primary)`, never `var(…)`: Tailwind inlines `--theme()` with the host's own value at build time, so it works whatever format the host stores tokens in.
- Prefer token colors over hex values or `hsl(var(--…))`.
- Keep app code (analytics, routing) in the host, never in the package.
