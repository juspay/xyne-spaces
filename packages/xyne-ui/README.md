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

`tabs/tabs.tsx`:
- **`default`** is a soft pill with no track: a transparent list, an `accent` fill and `accent-foreground` text on the active tab with no shadow (shadcn's role for selected items, as in its Toggle), a light `muted` fill on hover, medium weight and 2px between tabs. It's the look of about half the tab rows in the dashboard (25 of 58 on live screens), and at the default size it renders exactly like the channel header's tabs (Messages, Files, Canvas…), which is the reference for this look.
- **`enclosed`** is shadcn's original `default`, a tinted `muted` track (3px padding) with the active tab raised on `background` with a shadow. It's renamed, not restyled. The name follows Chakra UI's tabs; `slot` was avoided because every part already carries a `data-slot` attribute.
- **`line`** draws its active bar in `primary` (coral) instead of shadcn's `foreground`, matching 7 of the 10 underline tab rows. The bar sits inside the tab, at its bottom edge. The full-width rule is left to the page: draw it inside the list as an inset shadow, `shadow-[inset_0_-1px_0_0_--theme(--color-border)]`, so the bar covers it under the active tab. A `border-b` would sit below the bar instead.
- **`size`** (`xs` 24, `sm` 28, `default` 32, `lg` 36, `xl` 40px) matches the Button's heights. It's the tab's height for `default` and `line`, and the track's for `enclosed`. The default size follows the channel header's tabs: the content sits 10px from the tab's edge on both sides (9px padding inside the 1px border), 14px medium text tracked -0.28px, 14px icons 8px from the label, and 8px corners. Other sizes keep normal tracking. Each size sets CSS variables on the list (`--tabs-h`, `--tabs-px`, …) that tabs read through plain classes, so a host's `px-4` or `h-9` on a tab still wins. Inactive text is `muted-foreground` in every variant.
- **No gap under the list.** shadcn's root adds `gap-2` between the list and the panels; ours has none. Every dashboard screen spaces its own tab row, and a row without panels (the channel header, the dashboard Tabs) would otherwise get 8px of empty space under it. A page that wants the gap adds `gap-2` to `Tabs` or `mt-2` to `TabsContent`.
- **Scrolling.** The list scrolls sideways when the tabs don't fit (`overflow-x-auto max-w-full`, scrollbar hidden) and centers only when they do (`justify-center-safe`; plain `justify-center` pushed the first tab out of reach). Everything a tab draws stays inside the tab: the focus ring is inset (`ring-inset`, outline offset -1px) and the `line` bar sits at the tab's bottom edge, so the scroll area never clips them. This is how Radix Themes and MUI handle it. The `default` list has no track, so it also has no corners (`rounded-none`): a rounded list would clip a half-visible tab to a curve, which looks like a shrinking pill.
- **Motion** (`animated`, on by default). A Base UI `Tabs.Indicator` inside each list slides to the active tab and draws its look: the `accent` fill for `default`, the raised pill for `enclosed`, the `primary` bar for `line`. Panels move as in Base UI's animated-panels demo: half their size in the direction the user moved (Base UI's `data-activation-direction`), opacity over 175ms (`ease`) and movement over 350ms (`cubic-bezier(0.22, 1, 0.36, 1)`), overlapping in one grid cell while they swap, with the root clipping along the slide axis. `animated={false}` drops the indicator and keeps the static active styles; `animatePanels={false}` keeps the sliding indicator but swaps panels instantly, for screens whose content shouldn't move. `prefers-reduced-motion` turns off the indicator's slide and the panels' movement; panels still crossfade, as in Base UI's demo. `indicatorClassName` on `TabsList` restyles the indicator, for example `rounded-full bg-primary`.

`tooltip/tooltip.tsx` (decided 16 Dec 2026, run log D1):
- **Two props on `TooltipContent`.** shadcn's `TooltipContent` fixes its Positioner at `isolate z-50`, and `className` lands on the Popup inside it, so a host can't raise a tooltip. It now also takes `positionerClassName` (merged after `isolate z-50`, so a host's `z-60` wins) and `showArrow` (default `true`). Every default is shadcn's, so a bare `TooltipContent` renders as generated. Both are temporary. `positionerClassName` exists because the dashboard's Radix popups sit above `z-50` (Popover `z-60`, Select `z-70`, MultiSelect `z-100`, Combobox `z-200`) and a tooltip opened inside one would be hidden; once those move to Base UI, a tooltip renders inside its parent popup's portal and needs no raised layer. `showArrow={false}` is used only by the dashboard's reaction chip, a popover-coloured bubble, until it moves to a hover card. Remove each when its last user goes. (`collisionPadding`, `collisionAvoidance` and `arrowClassName` were added on 16 Dec and removed the same day: no site needed them.)

`dialog/dialog.tsx` and `drawer/drawer.tsx` (decided 17 Dec 2026, overlays O6 and O10):
- **Dialog values (O6, candidate A "Xyne 8").** The structure is shadcn's (header, muted footer band, X top right, `ring-1 ring-foreground/10`); five values are tuned: corners `rounded-lg` (8px, the footer's bottom corners `rounded-b-lg`), padding `p-5` (20px), footer band `-mx-5 -mb-5 px-5 py-3` (20px sides, 12px top and bottom) and a default width of `sm:max-w-md` (448px; stock was `sm:max-w-sm`, 384px). There are no size variants: a call site widens the dialog with a class.
- **Scrim (O10).** `DialogOverlay` and `DrawerOverlay` use `bg-black/50` (stock `bg-black/10`) with the stock `backdrop-blur-xs`, the look about 90% of the dashboard's overlays already draw. No `overlayClassName` prop: every overlay is the same.
- **`forceRender` on both backdrops.** Base UI draws no backdrop for a dialog or drawer opened from inside another one unless `forceRender` is set, so the parent stayed sharp behind a nested confirm. With it, every open overlay draws its own scrim, as Radix did (one per stacked dialog). Tests pin it.
- **`overlayProps` on `DialogContent` and `DrawerContent`** (decided 20 Dec 2026, overlays O11). Props for the backdrop, e.g. `data-track-*` for click analytics. On a modal Drawer, setting it makes the full-screen viewport let outside presses through, so they land on the backdrop and carry the props. Unset, nothing changes.
- **Drawer bleed strip.** `after:bg-(--drawer-bleed-background,--theme(--color-popover))` (stock reads `var(--color-popover)`, which the dashboard doesn't define, so the strip under a swiped-up drawer drew transparent).

`button/button.tsx` (decided 20 Dec 2026):
- **Open fill only on popup triggers.** `outline` and `ghost` use `aria-expanded:[&[aria-haspopup]]:bg-muted` and `secondary` uses `aria-expanded:[&[aria-haspopup]]:bg-secondary`, where shadcn has plain `aria-expanded:`. Radix and Base UI popup triggers (menu, popover, select, combobox, dialog) all set `aria-haspopup`; a collapsible section header sets only `aria-expanded`, so it stays flat instead of staying filled while open. Found on the chat sidebar's Projects and Recents headers. The colours are unchanged.
- **`outline` and `ghost` set `text-foreground` at rest**, which shadcn leaves to the parent. A button then keeps its colour under a muted parent, as the dashboard's buttons did. A site class still overrides it.

`skeleton/skeleton.tsx` (decided 17 Dec 2026):
- **`motion-reduce:animate-none`** is added to the base class, so every placeholder holds still for people who ask for reduced motion. It was the only thing the dashboard's own Skeleton wrapper still added; the wrapper and its `tone` prop (the search page's still gradient) are gone, so every placeholder uses this one default look.

`kbd/kbd.tsx` (decided 15 Dec 2026, run log D1):
- **`variant`** adds a choice shadcn's Kbd doesn't have. **`default`** is shadcn's muted chip plus a `border border-border`: the look of the dashboard's bordered key caps (about 40 of its 90 key sites), for keys that are the content (menus' footers, help rows, the start page). Its tooltip rules (`in-data-[slot=tooltip-content]`) are kept and also drop the border (`border-transparent`), so a hint inside a dark tooltip stays a faint chip. **`ghost`** is no box at all: `[font-family:inherit] tabular-nums opacity-60`, the dim text of today's `ShortcutHint`, for shortcut annotations in tooltips, menu rows and buttons. Which one a site gets follows its role, not its look; the batch lists in the Kbd artifact say which.
- The variant is also written to `data-variant`, and `kbdVariants` is exported so a host can reuse the class string.

`input/input.tsx` and `input-group/input-group.tsx` (decided 21 Dec 2026):
- **A show/hide button on every password field.** A `type="password"` Input renders the stock InputGroup with an end `InputGroupButton` (`EyeOn`/`EyeOff` from `@xyne/icons`). It is a `type="button"` with a fixed "Show password" label, `aria-pressed` and `aria-controls`, and it's disabled with the field. A pointer press keeps focus and the selection in the field; a revealed value turns back into a password before its form submits, so a browser never saves it as text. The `<input>` always carries `data-password`, so a host can treat it as a password whatever its current `type`. `revealable={false}` opts out, and `revealButtonProps` (an object, or a function of the revealed state) passes host attributes such as analytics to the button. A password Input placed inside a host's own InputGroup stays plain.
- **InputGroup** takes the Input's focus ring (2px at 10%, invalid `ring-2`) and reads its corners through `--theme(--radius-lg)`.

`badge/badge.tsx` (decided 21 Dec 2026):
- **Two status tints: `success` and `info`.** Each one is a 10% fill of a host status token with text in that token, built like shadcn's `destructive` tint: `success` reads `--color-status-success` (green: done, connected) and `info` reads `--color-status-scheduled` (blue: active, in progress, pending). The tokens already change per theme, so neither needs a `dark:` pair. Both tokens are in `REQUIRED_TOKENS`, so a host without them fails the token check. A failed status takes the stock `destructive` tint (ruled 22 Dec 2026: an earlier `error` variant on `--color-status-failure` was removed, so there is no third tint).

`toggle/toggle.tsx` (decided 22 Dec 2026):
- **`reaction`** is a variant for emoji reaction chips only: a pill on the `muted` fill at the text sizes, the Toggle's own square corners and a transparent rest at the icon sizes, ink text at every state, and no fade when disabled so a read-only chip keeps its tooltip. Reacted (`aria-pressed`) is the neutral `accent` fill (`accent/80` on hover) with a border in the host's action colour, the look the dashboard's chips already had; keyboard focus swaps that border for the ring colour. It lives in a private `reactionToggleVariants` and is kept out of `toggleVariants`, so ToggleGroup's `variant` type never gains it. It reads one token shadcn lacks, `--color-action-primary` (green in Classic, blue in Midnight), which is in `REQUIRED_TOKENS`, so a host without it fails the token check.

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
