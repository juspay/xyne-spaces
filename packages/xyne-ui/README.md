# @xyne/ui

Xyne's design system: [shadcn](https://ui.shadcn.com) components on [Base UI](https://base-ui.com), styled only through theme tokens.

The package is a set of wrappers, like shadcn. A host app imports a component and builds on it; the host owns the token values, the package owns the token names.

## Layout

One folder per component. `<component>.tsx` holds the component, as shadcn generates it, and `index.tsx` only re-exports it (`export * from "./<component>"`). The folder holds nothing else except the component's tests (`<component>.test.tsx`). No helper files: variants, types and constants stay in `<component>.tsx`.

```
src/
├── components/   button/button.tsx + index.tsx, … one folder per component
├── hooks/        added when a component needs one
├── tokens/       contract.ts         token names components rely on
└── styles/       tokens.css          default token chunk for hosts
```

```ts
import { Button } from "@xyne/ui/components/button";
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
mkdir packages/xyne-ui/src/components/<component>
mkdir -p packages/xyne-ui/src/components/<component>
mv packages/xyne-ui/src/components/<component>.tsx packages/xyne-ui/src/components/<component>/<component>.tsx
printf 'export * from "./<component>"\n' > packages/xyne-ui/src/components/<component>/index.tsx
```

The CLI writes a flat `components/<component>.tsx`; move it into its folder as `<component>.tsx` and add the one-line `index.tsx`. Imports don't change: `@xyne/ui/components/<component>` resolves to the folder's `index.tsx`, which re-exports the component file. The CLI doesn't see folders, so when a component pulls in a dependency that already exists (`toggle-group` pulls `toggle`), it writes a second flat copy: delete it, or answer "n" to the overwrite prompt.

Components import `cn` (class-name merging) from shadcn's own [`cn`](https://github.com/shadcn-ui/cn) package, as shadcn 4.24's CLI writes them; the package has no `lib/utils.ts`. If the CLI creates one, delete it.

Keep the generated file as shadcn writes it, with one edit: any class that reads a token through `var(--…)` reads it through `--theme(--…)` instead (see below). The only other edits are Xyne variant and size decisions, listed under "Xyne variant edits" and "Xyne size edits" below. To take a shadcn update, re-run `add` (it writes a fresh flat file), move it over the folder's `<component>.tsx`, and re-apply these edits; each component's tests fail if one is lost.

### What belongs in the package, and what doesn't

- **In the package:** shadcn's components as generated (plus the `--theme()` edit and the variant edits below) and the default token set (`tokens.css`, `contract.ts`, `check-tokens`). Components read colors only through token names (`bg-primary`), so each host's own values apply.
- **In each host app:** anything specific to that app, built from the package's variants: a solid destructive look, an inverted or overlay look, sizing that differs from shadcn's (corners, padding, gaps), loading spinners, shapes like pill, analytics. A host does this in its own wrapper that adds classes on top of the package Button.

### Edit to generated files: `--theme()` instead of `var()`

shadcn writes a few classes that read a token directly, like `hover:bg-[color-mix(in_oklch,var(--secondary),…)]` and `rounded-[min(var(--radius-md),10px)]`. `var()` resolves in the browser, so it breaks in hosts whose tokens are bare numbers (`--secondary: 240 5% 96%`) or whose theme variables are declared with `@theme reference` and never reach the page; the dashboard has both. `--theme()` is replaced by Tailwind with the host's own theme value when it builds the host's CSS, so the same class works in every host and compiles to exactly shadcn's CSS in a standard shadcn setup.

Edited in `button/button.tsx`: the `secondary` hover (`--theme(--color-secondary)`, `--theme(--color-foreground)`) and the corners of `xs`, `sm`, `icon-xs` and `icon-sm` (`--theme(--radius-md)`).

### Edit to generated files: strict TypeScript

The package type-checks with the dashboard's strictness (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess` and the rest). If a generated file fails under it, fix the types only, for example with a `NonNullable<…>` cast, and never change the rendered output. No file needs this edit right now (the Sonner cast that introduced it left with Sonner).

### Edit to generated files: icon swap (pika instead of lucide)

shadcn's components import their glyphs from `lucide-react`. Xyne's icon set is pika (`@xyne/icons`), so the package depends on `@xyne/icons` (a workspace package) and never on lucide. After every `shadcn add`, replace the lucide imports with the pika icon below, keeping every `className` as generated. `components.json` keeps `iconLibrary: "lucide"`, because shadcn has no pika option. `src/icons.test.ts` fails if any file under `src/` imports `lucide-react`.

| shadcn (lucide) | Xyne (`@xyne/icons`) | Used in |
| --- | --- | --- |
| `CheckIcon` | `CheckTickSingle` | checkbox tick, select selected-item tick |
| `XIcon` | `MultipleCrossCancelDefault` | dialog close, toast close |
| `ChevronDownIcon`, `ChevronUpIcon` | `ChevronDown`, `ChevronUp` | select trigger and scroll arrows |
| `CircleCheckIcon` | `CheckTickCircle` | toast success |
| `InfoIcon` | `InformationCircle` | toast info |
| `TriangleAlertIcon` | `AlertTriangle` | toast warning |
| `OctagonXIcon` | `AlertCircle` | toast error |
| `Loader2Icon` | `Spinner` | toast loading (with `animate-spin`) |

All icons are the default `Stroke` variant, like lucide and like the dashboard's own toast icons.

### Xyne variant edits

A variant changes only when the team decides that Xyne's most used look should be the package's own. It still reads tokens only.

`button/button.tsx` (decided 20 Dec 2026):
- **Open fill only on popup triggers.** `outline` and `ghost` use `aria-expanded:[&[aria-haspopup]]:bg-muted` and `secondary` uses `aria-expanded:[&[aria-haspopup]]:bg-secondary`, where shadcn has plain `aria-expanded:`. Radix and Base UI popup triggers (menu, popover, select, combobox, dialog) all set `aria-haspopup`; a collapsible section header sets only `aria-expanded`, so it stays flat instead of staying filled while open. Found on the chat sidebar's Projects and Recents headers. The colours are unchanged.
- **`outline` and `ghost` set `text-foreground` at rest**, which shadcn leaves to the parent. A button then keeps its colour under a muted parent, as the dashboard's buttons did. A site class still overrides it.

### Xyne size edits

A size is added only when the team decides Xyne needs one shadcn's scale lacks. Existing sizes stay shadcn's.

`button/button.tsx`:
- **`xl`** is 40px tall: `h-10`, 16px side padding (12px on the icon's side, via `data-icon`), and an 8px gap. It continues shadcn's steps above `lg` (36px). It's for 40px buttons such as call controls and larger touch targets (74 buttons on live dashboard screens are 40px tall).
- **`icon-xl`** is its icon-only pair: a 40px square with a 20px icon.
- **`inline`** (decided 20 Dec 2026) is a button inside running text. It has no height or padding and takes the text size and weight of its context: `h-auto justify-start p-0 text-[length:inherit] font-[inherit]`, keeping the 6px gap.

## Rules for code built on top (host wrappers)

- Style with token utilities (`bg-primary`, `rounded-md`). When an arbitrary value needs a token, use `--theme(--color-primary)`, never `var(…)`: Tailwind inlines `--theme()` with the host's own value at build time, so it works whatever format the host stores tokens in.
- Prefer token colors over hex values or `hsl(var(--…))`.
- Keep app code (analytics, routing) in the host, never in the package.
