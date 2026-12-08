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

## Adding a component

`components.json` sets style `base-nova` on Base UI. From the repo root:

```bash
pnpm dlx shadcn@4.24.1 add <component> -c packages/xyne-ui
```

Then apply Xyne's changes in place and mark each with a `// xyne:` comment. To take a shadcn update, re-run with `--overwrite` and use `git diff` to re-apply the marked edits.

### Rules for package components

- Style only with token utilities (`bg-primary`) or `var(--color-*)`. Never a raw `var(--primary)`: hosts store token values in different formats, and only the `--color-*` names are guaranteed to be a color.
- No hex colors, `hsl(var(--…))` or `dark:` variants. Each theme gets its look from its token values.
- No app code, analytics or routing. Those belong in host wrappers.
