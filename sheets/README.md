# xyne-sheets

A local-first, collaborative spreadsheet: formula engine, XLSX parser, Yjs data model and a canvas grid.
Self-contained in this folder; the only thing it takes from Y-Sweet is the sync transport.

![A sales sheet with a styled header, date, currency and percent formats, and a SUMIF formula in the formula bar](docs/screenshots/1-formulas-and-formatting.png)

## Architecture at a glance

![The host application mounts the UI shell; the UI calls the Workbook kernel, which reads and writes a Y.Doc and recalculates through the CalcEngine contract; a Yjs provider syncs the Y.Doc with IndexedDB and a Y-Sweet server](docs/architecture.svg)

- **The UI** draws the grid on a canvas and turns clicks and keystrokes into calls on the `Workbook`.
- **The `Workbook`** writes every edit to a `Y.Doc` in one transaction, and rebuilds what it shows from the document's change events. Local and remote edits take the same path.
- **The formula engine** sits behind the `CalcEngine` contract. The Rust engine, compiled to WebAssembly, runs by default; the TypeScript engine is the fallback and what the Rust one is tested against.
- **File formats** sit behind the `FileCodec` contract, and are only touched on import and export.
- **Sync and storage** belong to the host application. It creates the `Y.Doc` and attaches a Yjs provider; nothing in `packages/` knows which one.

The sections below take each part in turn: [Rust and TypeScript](#what-is-rust-and-what-is-typescript),
[layers and contracts](#layers-and-contracts), [where features go](#where-each-excel-feature-goes),
[the shared data model](#the-one-idea-that-matters-share-identity-derive-position) and
[one edit, end to end](#what-happens-on-an-edit).

Changing this code, by hand or with a coding agent? Read [`AGENTS.md`](AGENTS.md) first: it says where each kind
of change belongs and which rules must not be broken.

## Run it locally

You need **Node.js 18 or newer** (developed on 22) and npm. Nothing else: no Rust, no server, no database.
The Rust engine is already compiled and checked in as a `.wasm` file.

```bash
cd sheets
npm install
npm run dev
```

Open **http://localhost:5199**. The status in the bottom-right corner reads "Local only": the sheet is saved in your
browser and survives a reload.

To see collaboration without any server, copy the address (it contains `?doc=…`) into a second tab of the same browser.
Edits, cursors and notes sync between the tabs.

| Command | What it does |
|---|---|
| `npm run dev` | Start the app on port 5199 (`PORT=5300 npm run dev` to use another) |
| `npm test` | 324 unit tests, on both engines, plus the layering and architecture rules |
| `npm run e2e` | 63 browser tests. First time only: `npx playwright install chromium-headless-shell` |
| `npm run typecheck` | Type-check every package |
| `npm run build` | Production build of the demo into `apps/demo/dist` |
| `npm run notices` | Regenerate `THIRD_PARTY_NOTICES.md` |

Add `&engine=ts` to the address to run the TypeScript engine instead of the Rust one.
`E2E_ENGINE=ts npm run e2e` runs the browser tests that way.

If the page does not load: port 5199 is probably taken (the dev server does not pick another port on its own), or
Node is older than 18.

### With a Y-Sweet server (sync between different browsers and machines)

In one terminal, start a server. The published one needs no setup:

```bash
npx y-sweet@latest serve --port 8787
```

In another, start the app pointed at it:

```bash
YSWEET_URL=http://127.0.0.1:8787 npm run dev
```

The status now reads "Synced". Open the same address in a different browser to see edits travel through the server.
To run the browser test for this mode (two browsers, an offline edit on each side, reconnect):

```bash
SERVER_APP_URL=http://localhost:5199 npm run e2e -- server
```

The dev app stands in for your backend: it hands out Y-Sweet tokens at `/api/ysweet-auth` without checking who is
asking. That is for development only; a real backend must check permissions there.

For the juspay/y-sweet server in authenticated mode, also set `YSWEET_TOKEN` (the server token) and point the server's
`Y_SWEET_BACKEND_URL` at the dev app, which serves a stand-in `/api/ysweet/validate`. Verified modes: open, and auth with
single-use socket tickets plus backend validation. Encrypted socket frames are not verified, because the Y-Sweet JS client
does not implement them; that lives in the host application's provider, which the spreadsheet never sees.

### Changing the Rust engine

Only needed if you edit `crates/engine`. Install Rust with the `wasm32-unknown-unknown` target
(`rustup target add wasm32-unknown-unknown`), then:

```bash
npm run build -w @xyne-sheets/engine-wasm     # recompiles and replaces the checked-in .wasm
npm test                                 # the conformance and differential tests compare it with the TypeScript engine
```

## What is Rust and what is TypeScript

Rust does one job: calculating formulas. Everything else is TypeScript. One interface, `CalcEngine`, sits between them.

```mermaid
flowchart LR
  subgraph ts["TypeScript (runs as JavaScript)"]
    ui["UI shell and features"]
    model["Kernel and modules on Yjs<br/>edits, undo, presence, sync"]
    files["XLSX and CSV parser"]
    pivot["Pivot table computation"]
    wrap["WASM wrapper<br/>batches edits, mirrors values"]
    tsengine["TypeScript formula engine<br/>fallback and test oracle"]
  end
  subgraph rust["Rust (compiled to WebAssembly)"]
    calc["Formula engine<br/>lexer, parser, 168 functions<br/>dependency graph, recalculation, arrays"]
  end
  ui --> model
  files --> model
  pivot --> model
  model -- "CalcEngine" --> wrap
  model -. "CalcEngine, if WASM fails to load" .-> tsengine
  wrap -- "one binary batch per edit" --> calc
```

| Part | Language | Lines | Runs when |
|---|---|---|---|
| Formula engine (`crates/engine`) | Rust | 5,022 | Every recalculation (default) |
| WASM wrapper (`engine-wasm`) | TypeScript | 392 | Every recalculation |
| Formula engine (`engine`) | TypeScript | 2,068 | Only as fallback, or with `?engine=ts` |
| Kernel and modules (`model`) | TypeScript | 2,050 | Every edit |
| UI shell and built-in features (`react`) | TypeScript | 2,024 | Every frame and interaction |
| XLSX and CSV (`xlsx`) | TypeScript | 1,408 | Import and export only |
| Contracts, formats, lexer (`core`) | TypeScript | 1,329 | Everywhere |
| Pivot tables (`pivot`) | TypeScript | 725 | When a pivot's source changes |
| Notes (`notes`) | TypeScript | 124 | When a note changes |
| Charts (`charts`) | TypeScript | 785 | When a chart's source changes |
| Data validation (`validation`) | TypeScript | 699 | On each edit to a validated cell |
| Conditional formatting (`condfmt`) | TypeScript | 571 | After each recalculation, for visible rules |
| Filters (`filter`) | TypeScript | 514 | When a filtered column changes |
| Comment threads (`comments`) | TypeScript | 432 | When a comment changes |
| Protected ranges (`protect`) | TypeScript | 327 | On each edit |
| Standard assembly (`sheets`) | TypeScript | 54 | At start-up |

Tests: 324 unit tests and 63 browser tests pass, the browser tests on each engine. One more browser test needs a
Y-Sweet server and is skipped without one; it was not run in the session that added the features below.

## Layers and contracts

Every layer sits behind a contract, and each can be replaced without touching the others.
`test/layers.test.ts` enforces the import rules below, so a boundary cannot erode by accident.

```mermaid
flowchart TB
  subgraph contracts["core: contracts and shared vocabulary"]
    CE["CalcEngine"]
    FC["FileCodec"]
    WS["WorkbookSnapshot"]
  end
  subgraph replaceable["replaceable implementations"]
    ets["engine<br/>(TypeScript)"]
    ewasm["engine-wasm<br/>(Rust)"]
    xlsx["xlsx<br/>(.xlsx, .csv)"]
  end
  subgraph kernel["model: kernel + modules on Yjs"]
    wb["Workbook<br/>sheets, cells, recalculation, hooks"]
    mods["modules: Formatting, Sizes, View,<br/>Merges, Names, Clipboard"]
  end
  subgraph shell["react: UI shell"]
    grid["Grid, formula bar, tabs"]
    uif["UiFeature contract<br/>+ built-in features"]
  end
  subgraph slices["feature slices (one folder each)"]
    pivot["pivot<br/>compute · model · ui"]
    notes["notes<br/>model · ui"]
  end
  preset["sheets: the standard assembly"]
  host["host app: Y.Doc, provider, auth"]
  ets -. implements .-> CE
  ewasm -. implements .-> CE
  xlsx -. implements .-> FC
  wb --> CE
  mods --> wb
  grid --> wb
  uif --> grid
  pivot --> wb
  pivot --> uif
  notes --> wb
  notes --> uif
  preset --> slices
  preset --> shell
  preset --> xlsx
  host --> preset
  host --> replaceable
```

| To replace… | Implement | Then pass it to | Nothing else changes in |
|---|---|---|---|
| The formula engine | `CalcEngine` (core) | `createWorkbook(doc, { engine })` | model, UI, files, features |
| A file format | `FileCodec` (core) | `standardFeatures(codecs)` | model, engine, UI shell |
| Sync / persistence | any Yjs provider | the `Y.Doc` you hand in | everything in `sheets/` |
| The UI | your own components over `Workbook` and its modules | — | model, engine, files |
| One feature's UI | `UiFeature` (react) | `<Spreadsheet features={[…]}>` | the shell, other features |
| One feature's data | a module class | `workbook.use(Module)` | the kernel, other modules |

Not replaceable without real work: Yjs itself. The model is written against it, and the UI talks to `Workbook` directly.

| Package | May import | Never sees |
|---|---|---|
| `core` | nothing | — |
| `engine`, `engine-wasm` | core | Yjs, DOM, files |
| `xlsx` | core, fflate | Yjs, engine, DOM |
| `model` | core, yjs | any engine, any file format, DOM |
| `react` | core, model, react | any engine, any file format, pivots, notes |
| `pivot`, `notes` | compute: core · model half: model · ui half: react shell | each other |
| `sheets` | everything above except engines | — |

## Where each Excel feature goes

The feature set of a spreadsheet is known in advance, so the seams are placed where those features land.
A feature is one folder with a model half and a UI half; the kernel and shell never learn its name.

| Selection summary in the status bar | Frozen header row and a totals row |
|---|---|
| ![A selected Revenue column with its sum, average and count shown in the status bar](docs/screenshots/3-selection-summary.png) | ![The sheet scrolled to row 38 with the header row still pinned and a bold totals row](docs/screenshots/5-frozen-header-and-totals.png) |

Each of the features below is one such folder.

![Four charts floating over the grid: column, pie, line and area, all drawn from the same six rows](docs/screenshots/6-charts.png)

Charts float over the grid and hang from a cell id, so they move with their rows.

![A filtered table showing 9 of 12 rows, a colour scale on Revenue, negative Growth in red, and the rule list in a side panel](docs/screenshots/7-filter-and-conditional-formatting.png)

A filter hides the West rows (rows 3, 7 and 11 are missing from the row numbers) and the `SUBTOTAL` formulas in
row 15 total only what is shown. The colours come from three conditional formatting rules; none of them is stored
as formatting.

![A task list with dropdown cells, tick boxes, a value flagged as invalid, and a comment thread open beside it](docs/screenshots/8-validation-and-comments.png)

Dropdowns, tick boxes and a number rule that only warns (the red corner on 45), with a comment thread on the same cell.

To retake every screenshot, start the dev server and run
`NODE_PATH=$PWD/node_modules node docs/screenshots/take.cjs docs/screenshots` from `sheets/`.

| Seam | What it is for | Used today by |
|---|---|---|
| `workbook.shared(name)` | a feature's own synced, undoable storage | every module |
| `hooks.recalc` + `claim` / `release` | output computed from other cells, readable by formulas | pivot tables |
| `hooks.guard` | refuse an edit, with a reason | (tested; no shipped feature yet) |
| `hooks.input` | react to what was typed | formatting (`12%` → percent) |
| `hooks.deleteAxis` / `removeSheet` / `clear` | clean up when rows, columns or sheets go | formatting, sizes, merges, notes, pivots |
| `Formatting.decorate` | style computed rather than stored | pivot headers |
| `Sizes.override` | hide or resize rows by rule | (tested; no shipped feature yet) |
| `SnapshotParts` | take part in import/export | pivots, notes |
| `UiFeature.toolbar` / `menu` / `panel` / `shortcut` | controls | formatting, structure, sort, freeze, merge, pivot, files, notes |
| `UiFeature.commands` | entries in the menu bar (File, Edit, View, Insert, Format, Data) | every feature; the shell adds only Undo and Redo |
| `UiFeature.paint` | draw on the canvas | notes (corner marker) |
| `UiFeature.layer` | float elements over cells | notes (popover) |

| Feature | Lands in | Seams it uses | Status |
|---|---|---|---|
| Formatting, number formats, borders, font size, alignment | model module + UI feature | shared, input | built |
| Merge, freeze, sort, resize, hide rows and columns | model modules + UI features | shared, deleteAxis, override | built |
| Defined names | model module, name box | shared (structural) | built |
| Find and replace, remove duplicates, trim | commands in `model`, UI features | panel, paint | built |
| Pivot tables | `pivot/` slice | recalc, claim, decorate, snapshot, panel | built |
| Notes | `notes/` slice | shared, paint, layer, snapshot | built |
| Charts | `charts/` slice | recalc, layer, snapshot | built |
| Filters | `filter/` slice | recalc, override, paint, layer, snapshot | built |
| Conditional formatting | `condfmt/` slice | recalc, decorate (over), panel, snapshot | built |
| Data validation, dropdowns, tick boxes | `validation/` slice | guard, decorate (over), paint, layer, panel, snapshot | built |
| Comment threads | `comments/` slice | shared, paint, layer, panel, snapshot | built |
| Protected ranges (a courtesy, not a lock) | `protect/` slice | guard, paint, panel, snapshot | built |
| Array formulas and `#SPILL!` | both engines, kernel tracks filled cells | — | built, with no contract change |
| `SUBTOTAL` over filtered and hidden rows | both engines | `CalcEngine.setRowHidden` | built |
| Outline groups, slicers, filter views | new slices | override, layer | seams ready |
| Images and shapes | new slice | layer, snapshot, plus a blob store from the host | seams ready |
| New file format (.ods …) | new codec | `FileCodec` | seam ready |
| More functions | both engines | — | two places: `engine/functions.ts` and `crates/engine/functions.rs` |
| `INDIRECT`, `OFFSET`, tables | engines | dependencies known only at run time | **engine change** |
| Drag to reorder rows | kernel | — | **kernel change** |

`docs/features.md` has the full list against Google Sheets, including what still needs a design change.

Two honest exceptions to "one folder": a new function must be written in both engines (the differential
test catches a mismatch), and a feature that Excel files should carry needs its own reading and writing code in `xlsx`.

## The one idea that matters: share identity, derive position

`=SUM(A1:A3)` is a claim about positions, and positions are what concurrent edits disagree about.
So the shared document never stores a position.

```mermaid
flowchart TB
  subgraph shared["Shared in the Y.Doc (intent)"]
    rows["rows: [r7, r2, r9, …]<br/>cols: [c1, c4, …]"]
    cells["cells: { 'r2:c1' → 5,<br/>'r9:c4' → SUM(⟨r7,c1⟩:⟨r9,c1⟩) }"]
    fmt["fmt: { 'r2:c1|bold' → true,<br/>'r2:c1|fill' → '#ff0' }"]
  end
  subgraph local["Derived on each replica (never synced)"]
    index["id → index maps"]
    a1["A1 text: =SUM(A1:A3)"]
    values["computed values"]
    style["style objects"]
  end
  rows --> index
  cells --> a1
  index --> a1
  a1 --> values
  fmt --> style
```

| Concurrent edits | Result |
|---|---|
| A inserts a row above; B writes `=A1+A2` | B's formula follows the cells it meant: `=A2+A3` on both |
| A deletes rows 1–2; B types in row 5 | B's text lands in the same row, now row 3 |
| A bolds a cell; B fills and edits it | all three survive (one register per attribute; content separate) |
| A and B both type in one cell | last writer wins, same winner everywhere |
| A and B both open a brand-new document | one `Sheet1`, not two (the seed uses fixed ids) |
| A renames a sheet | no formula is rewritten; they hold the sheet id |

Undo is per person (`Y.UndoManager` scoped to local edits), and cursors are published as ids so they stay on their cell.

![Another person's selection outlined in red with their name, and a note open beside a cell](docs/screenshots/2-collaboration-and-notes.png)

Above: a collaborator's selection (red, labelled with their name) and a note attached to a cell. Both are anchored
to cell ids, so they stay put when rows are inserted above them.

## Derived features: pivot tables

A pivot table follows the same rule as everything else: its *definition* is shared (source range, fields, aggregations — all as ids), its *output* is computed on each replica and laid over the grid inside the engine, so formulas can read it.

```mermaid
flowchart LR
  def["pivot definition<br/>(in the Y.Doc)"] --> compute["computePivot()<br/>pure function, @xyne-sheets/pivot"]
  src["source cells<br/>(engine values)"] --> compute
  compute --> overlay["output overlay<br/>(engine cells, not stored)"]
  overlay --> formulas["formulas that read it"]
```

Only pivots whose source range was touched by a recalculation are recomputed.

![A pivot table of revenue by region and product on its own sheet, with the field panel on the right](docs/screenshots/4-pivot-table.png)

## What happens on an edit

```mermaid
sequenceDiagram
  participant UI as Grid
  participant M as Workbook (model)
  participant Y as Y.Doc
  participant E as Engine (Rust/WASM)
  participant S as Y-Sweet
  UI->>M: setCellInput("B1", "=SUM(A1:A2)")
  M->>Y: cells['r1:c2'] = anchored formula (one transaction)
  Y-->>S: update (binary diff)
  Y->>M: change event
  M->>E: setCell(row, col, "SUM(A1:A2)")
  E->>E: flood dirty set → topological order → evaluate
  E-->>M: cells whose value changed
  M-->>UI: repaint visible cells
  S-->>Y: someone else's update → same path from "change event"
```

Recalculation is incremental: only cells downstream of the edit run, each once, in dependency order (Kahn's algorithm, no recursion).
A range is one shared node, so `SUM(A1:A10000)` costs one edge. What cannot be ordered is a cycle and shows `#CYCLE!`.

## Performance: TypeScript engine vs Rust/WebAssembly engine

Both implement `CalcEngine` (in `core`) and pass the same conformance suite plus a 2,600-formula differential test.
The app uses Rust by default; `?engine=ts` selects TypeScript. Measured through the interface, so the cost of crossing
into WebAssembly is included (`npm run bench -w @xyne-sheets/engine-wasm`, M-series laptop):

| Workload | TypeScript | Rust/WASM | Speed-up |
|---|---|---|---|
| Load 1M formulas + 250k numbers, first recalculation | 6.3 s | 1.7 s | 3.7× |
| Change 250k inputs under 1M formulas | 3.1 s | 0.98 s | 3.2× |
| Load 200k numbers + 200k formulas | 1.36 s | 0.88 s | 1.5× |
| Edit one input under `SUM`/`SUMIF`/`VLOOKUP` over 200k rows | 111 ms | 9 ms | 12× |
| Edit the head of a 100k-long formula chain | 81 ms | 23 ms | 3.5× |
| 20k running sums `SUM(A$1:An)`, load + recalculate | 41 s | 4.5 s | 9× |
| Edit one input in the 1M-formula sheet | 0.1 ms | 0.1 ms | same |

The `.wasm` file is 380 KB. The JS↔WASM boundary is crossed once per batch of edits, never per cell: edits are buffered
into one binary command buffer, and values are mirrored on the JS side so rendering never calls into WebAssembly.

What is still slow in both: running sums (each `SUM(A$1:An)` re-reads its whole range). The fix is algorithmic —
decompose a range into a smaller range plus one row, as HyperFormula does — not a faster language.

Next for scale, in order: range decomposition; run the engine in a Web Worker; stop reloading the engine on row/column edits.

Rebuild the engine after changing `crates/engine`: `npm run build -w @xyne-sheets/engine-wasm` (Rust with the
`wasm32-unknown-unknown` target; no other tools). The built `.wasm` is checked in so JS-only work needs no Rust.

## Known limits

- **Excel files lose feature data.** Charts, conditional formatting, validation, filters, comments, notes and
  protected ranges are kept by the native JSON format only. `.xlsx` carries cells, formatting, sizes, merges,
  frozen panes, hidden rows and names. Pivot tables export as their computed values.
- **Protection is a courtesy.** It stops edits made in this app by someone who is not an editor. It cannot stop a
  client that writes to the document directly; that needs the sync server to check updates.
- **An array reaching past the bottom or right edge of the grid is cut off on screen.** Its values exist and formulas
  can read them; add rows to see them.
- **A plain range reference does not fill.** `=A1:A3` keeps its implicit intersection; write `=ARRAYFORMULA(A1:A3)`.
- `INDIRECT`, `OFFSET`, `QUERY`, `LAMBDA`, regular expressions and structured table references are not implemented.
- `NOW`, `TODAY` and `RAND` are computed by each browser, so two people can see different values.
- Merged cells that straddle a freeze line are drawn in one pane only. Charts and other floating objects scroll with
  the sheet even over frozen panes.
- Rows and columns cannot be dragged to reorder (the reader already tolerates the duplicate ids a move would create).
- Deleted rows leave tombstones in the Yjs document; very long-lived sheets will want periodic compaction.
- XLSX output is verified against openpyxl, not against Excel itself.

## Licensing

This code is under the Apache-2.0 license of the repository. It ships with open-source libraries, all MIT, whose notices are in
`THIRD_PARTY_NOTICES.md`. Include that file with anything you distribute, and regenerate it with `npm run notices`
whenever dependencies change.

## Embedding

```tsx
import { Presence, Spreadsheet, createWorkbook, initBlank, standardFeatures } from '@xyne-sheets/sheets'

const doc = new Y.Doc()
const provider = createYjsProvider(doc, docId, authEndpoint, { offlineSupport: true }) // @y-sweet/client
const engine = (await instantiateWasmEngine(fetch(wasmUrl)))()                          // or new Engine()
const wb = createWorkbook(doc, { engine })
// once synced:  initBlank(wb)
<Spreadsheet workbook={wb} features={standardFeatures()} presence={new Presence(wb, provider.awareness)} />
```
