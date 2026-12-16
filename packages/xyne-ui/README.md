# @xyne/ui

Xyne's design system: [shadcn](https://ui.shadcn.com) components on [Base UI](https://base-ui.com), styled only through theme tokens.

The package is a set of wrappers, like shadcn. A host app imports a component and builds on it; the host owns the token values, the package owns the token names.

## Layout

One folder per component. `index.tsx` holds the component, as shadcn generates it; the folder holds nothing else except the component's tests (`index.test.tsx`). No helper files: variants, types and constants stay in `index.tsx`.

```
src/
├── components/   button/index.tsx, … one folder per component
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
mv packages/xyne-ui/src/components/<component>.tsx packages/xyne-ui/src/components/<component>/index.tsx
```

The CLI writes a flat `components/<component>.tsx`; move it into its folder as `index.tsx`. Imports don't change: `@xyne/ui/components/<component>` resolves to the folder's `index.tsx`. The CLI doesn't see folders, so when a component pulls in a dependency that already exists (`toggle-group` pulls `toggle`), it writes a second flat copy: delete it, or answer "n" to the overwrite prompt.

Components import `cn` (class-name merging) from shadcn's own [`cn`](https://github.com/shadcn-ui/cn) package, as shadcn 4.24's CLI writes them; the package has no `lib/utils.ts`. If the CLI creates one, delete it.

Keep the generated file as shadcn writes it, with one edit: any class that reads a token through `var(--…)` reads it through `--theme(--…)` instead (see below). The only other edits are Xyne variant and size decisions, listed under "Xyne variant edits" and "Xyne size edits" below. To take a shadcn update, re-run `add` (it writes a fresh flat file), move it over the folder's `index.tsx`, and re-apply these edits; each component's tests fail if one is lost.

### What belongs in the package, and what doesn't

- **In the package:** shadcn's components as generated (plus the `--theme()` edit and the variant edits below) and the default token set (`tokens.css`, `contract.ts`, `check-tokens`). Components read colors only through token names (`bg-primary`), so each host's own values apply.
- **In each host app:** anything specific to that app, built from the package's variants: a solid destructive look, an inverted or overlay look, sizing that differs from shadcn's (corners, padding, gaps), loading spinners, shapes like pill, analytics. A host does this in its own wrapper that adds classes on top of the package Button.

### Edit to generated files: `--theme()` instead of `var()`

shadcn writes a few classes that read a token directly, like `hover:bg-[color-mix(in_oklch,var(--secondary),…)]` and `rounded-[min(var(--radius-md),10px)]`. `var()` resolves in the browser, so it breaks in hosts whose tokens are bare numbers (`--secondary: 240 5% 96%`) or whose theme variables are declared with `@theme reference` and never reach the page; the dashboard has both. `--theme()` is replaced by Tailwind with the host's own theme value when it builds the host's CSS, so the same class works in every host and compiles to exactly shadcn's CSS in a standard shadcn setup.

Edited in `button/index.tsx`: the `secondary` hover (`--theme(--color-secondary)`, `--theme(--color-foreground)`) and the corners of `xs`, `sm`, `icon-xs` and `icon-sm` (`--theme(--radius-md)`).

Edited in `sonner/index.tsx`: shadcn passes the toast's colors and corners as an inline `style` of `var(--popover)`, `var(--popover-foreground)`, `var(--border)` and `var(--radius)`. In a host whose tokens are bare numbers, `var(--popover)` is `0 0% 100%`, which is not a color, so the toast is transparent. Those four are now classes on the Toaster, `[--normal-bg:--theme(--color-popover)]!` and so on for `--normal-text`, `--normal-border` and `--border-radius`, merged with `cn()` so a host's own `className` adds to them. The `!` is needed: Sonner's own CSS sets the same variables on `[data-sonner-toaster][data-theme]`, which is more specific than a single class, and shadcn's inline style used to win over it. The inline `style` is gone, so a host's `style` prop no longer replaces the colors.

### Edit to generated files: strict TypeScript

shadcn's Sonner passes `theme as ToasterProps["theme"]`. `useTheme()` returns `string | undefined` and `ToasterProps["theme"]` includes `undefined`, so under `exactOptionalPropertyTypes` (on in this package) the assignment fails with TS2375. The cast is now `NonNullable<ToasterProps["theme"]>`; `theme` already defaults to `"system"`, so it never sees `undefined` at runtime. This kind of edit changes types only and never the rendered output.

`next-themes` stays a dependency of the package, as shadcn generates it. Without a `ThemeProvider` its `useTheme()` returns no theme, so the Toaster falls back to `"system"` and the host passes `theme` itself (the dashboard reads its own `<html data-theme>`).

### Edit to generated files: icon swap (pika instead of lucide)

shadcn's components import their glyphs from `lucide-react`. Xyne's icon set is pika (`@xyne/icons`), so the package depends on `@xyne/icons` (a workspace package) and never on lucide. After every `shadcn add`, replace the lucide imports with the pika icon below, keeping every `className` as generated. `components.json` keeps `iconLibrary: "lucide"`, because shadcn has no pika option. `src/icons.test.ts` fails if any file under `src/` imports `lucide-react`.

| shadcn (lucide) | Xyne (`@xyne/icons`) | Used in |
| --- | --- | --- |
| `CheckIcon` | `CheckTickSingle` | checkbox tick, select selected-item tick |
| `XIcon` | `MultipleCrossCancelDefault` | dialog close |
| `ChevronDownIcon`, `ChevronUpIcon` | `ChevronDown`, `ChevronUp` | select trigger and scroll arrows |
| `CircleCheckIcon` | `CheckTickCircle` | toast success |
| `InfoIcon` | `InformationCircle` | toast info |
| `TriangleAlertIcon` | `AlertTriangle` | toast warning |
| `OctagonXIcon` | `AlertCircle` | toast error |
| `Loader2Icon` | `Spinner` | toast loading (with `animate-spin`) |

All icons are the default `Stroke` variant, like lucide and like the dashboard's own toast icons. A host can still replace the toast icons through the Toaster's `icons` prop.

### Xyne variant edits

A variant changes only when the team decides that Xyne's most used look should be the package's own. It still reads tokens only.

`tabs/index.tsx`:
- **`default`** is a soft pill with no track: a transparent list, an `accent` fill and `accent-foreground` text on the active tab with no shadow (shadcn's role for selected items, as in its Toggle), a light `muted` fill on hover, medium weight and 2px between tabs. It's the look of about half the tab rows in the dashboard (25 of 58 on live screens), and at the default size it renders exactly like the channel header's tabs (Messages, Files, Canvas…), which is the reference for this look.
- **`enclosed`** is shadcn's original `default`, a tinted `muted` track (3px padding) with the active tab raised on `background` with a shadow. It's renamed, not restyled. The name follows Chakra UI's tabs; `slot` was avoided because every part already carries a `data-slot` attribute.
- **`line`** draws its active bar in `primary` (coral) instead of shadcn's `foreground`, matching 7 of the 10 underline tab rows. The bar sits inside the tab, at its bottom edge. The full-width rule is left to the page: draw it inside the list as an inset shadow, `shadow-[inset_0_-1px_0_0_--theme(--color-border)]`, so the bar covers it under the active tab. A `border-b` would sit below the bar instead.
- **`size`** (`xs` 24, `sm` 28, `default` 32, `lg` 36, `xl` 40px) matches the Button's heights. It's the tab's height for `default` and `line`, and the track's for `enclosed`. The default size follows the channel header's tabs: the content sits 10px from the tab's edge on both sides (9px padding inside the 1px border), 14px medium text tracked -0.28px, 14px icons 8px from the label, and 8px corners. Other sizes keep normal tracking. Each size sets CSS variables on the list (`--tabs-h`, `--tabs-px`, …) that tabs read through plain classes, so a host's `px-4` or `h-9` on a tab still wins. Inactive text is `muted-foreground` in every variant.
- **No gap under the list.** shadcn's root adds `gap-2` between the list and the panels; ours has none. Every dashboard screen spaces its own tab row, and a row without panels (the channel header, the dashboard Tabs) would otherwise get 8px of empty space under it. A page that wants the gap adds `gap-2` to `Tabs` or `mt-2` to `TabsContent`.
- **Scrolling.** The list scrolls sideways when the tabs don't fit (`overflow-x-auto max-w-full`, scrollbar hidden) and centers only when they do (`justify-center-safe`; plain `justify-center` pushed the first tab out of reach). Everything a tab draws stays inside the tab: the focus ring is inset (`ring-inset`, outline offset -1px) and the `line` bar sits at the tab's bottom edge, so the scroll area never clips them. This is how Radix Themes and MUI handle it. The `default` list has no track, so it also has no corners (`rounded-none`): a rounded list would clip a half-visible tab to a curve, which looks like a shrinking pill.
- **Motion** (`animated`, on by default). A Base UI `Tabs.Indicator` inside each list slides to the active tab and draws its look: the `accent` fill for `default`, the raised pill for `enclosed`, the `primary` bar for `line`. Panels move as in Base UI's animated-panels demo: half their size in the direction the user moved (Base UI's `data-activation-direction`), opacity over 175ms (`ease`) and movement over 350ms (`cubic-bezier(0.22, 1, 0.36, 1)`), overlapping in one grid cell while they swap, with the root clipping along the slide axis. `animated={false}` drops the indicator and keeps the static active styles; `animatePanels={false}` keeps the sliding indicator but swaps panels instantly, for screens whose content shouldn't move. `prefers-reduced-motion` turns off the indicator's slide and the panels' movement; panels still crossfade, as in Base UI's demo. `indicatorClassName` on `TabsList` restyles the indicator, for example `rounded-full bg-primary`.

`tooltip/index.tsx` (decided 16 Dec 2026, run log D1):
- **Positioning and look props on `TooltipContent`.** shadcn's `TooltipContent` fixes its Positioner at `isolate z-50` and forwards only `side`, `sideOffset`, `align` and `alignOffset`, so a host can neither raise a tooltip above a `z-60` dialog nor tune collisions. It now also takes `positionerClassName` (merged after `isolate z-50`, so `z-60` wins), `collisionPadding` and `collisionAvoidance` (forwarded to the Positioner), plus `showArrow` (default `true`) and `arrowClassName` for the few tooltips drawn in popover colours. Every default is shadcn's, so a bare `TooltipContent` renders as generated. The dashboard's raised dialogs (`z-60`, `z-70`, `z-110`) and its `z-200` Combobox tooltip need this; the host's wrapper owns the numbers.

`kbd/index.tsx` (decided 15 Dec 2026, run log D1):
- **`variant`** adds a choice shadcn's Kbd doesn't have. **`default`** is shadcn's muted chip plus a `border border-border`: the look of the dashboard's bordered key caps (about 40 of its 90 key sites), for keys that are the content (menus' footers, help rows, the start page). Its tooltip rules (`in-data-[slot=tooltip-content]`) are kept and also drop the border (`border-transparent`), so a hint inside a dark tooltip stays a faint chip. **`ghost`** is no box at all: `[font-family:inherit] tabular-nums opacity-60`, the dim text of today's `ShortcutHint`, for shortcut annotations in tooltips, menu rows and buttons. Which one a site gets follows its role, not its look; the batch lists in the Kbd artifact say which.
- The variant is also written to `data-variant`, and `kbdVariants` is exported so a host can reuse the class string.

### Xyne size edits

A size is added only when the team decides Xyne needs one shadcn's scale lacks. Existing sizes stay shadcn's.

`button/index.tsx`:
- **`xl`** is 40px tall: `h-10`, 16px side padding (12px on the icon's side, via `data-icon`), and an 8px gap. It continues shadcn's steps above `lg` (36px). It's for 40px buttons such as call controls and larger touch targets (74 buttons on live dashboard screens are 40px tall).
- **`icon-xl`** is its icon-only pair: a 40px square with a 20px icon.

## Rules for code built on top (host wrappers)

- Style with token utilities (`bg-primary`, `rounded-md`). When an arbitrary value needs a token, use `--theme(--color-primary)`, never `var(…)`: Tailwind inlines `--theme()` with the host's own value at build time, so it works whatever format the host stores tokens in.
- Prefer token colors over hex values or `hsl(var(--…))`.
- Keep app code (analytics, routing) in the host, never in the package.
