# Working on xyne-sheets

Read this before changing anything under `sheets/`. It says where each kind of change belongs and which rules
must not be broken. `README.md` has the diagrams, benchmarks and run instructions; this file is the short version
for making a change safely.

## The design in six sentences

1. A spreadsheet is one `Y.Doc`. The host application creates it and attaches a Yjs provider; no package here
   opens a socket or touches storage.
2. The document stores **ids and intent, never positions**. Rows and columns have stable ids, cells are keyed
   `rowId:colId`, and formulas hold references to ids. A1 text, row numbers, computed values and style objects
   are rebuilt locally on every replica.
3. `Workbook` (`packages/model/src/workbook.ts`) is the kernel. It knows sheets, rows, columns, cell content and
   recalculation, and nothing else.
4. Everything else is a **module** that attaches to the kernel through `workbook.use(Module)`, its own shared map
   (`workbook.shared(name)`) and `workbook.hooks`.
5. Values come from a formula engine behind the `CalcEngine` contract. There are two: Rust compiled to
   WebAssembly (the default) and TypeScript (the fallback, and the oracle the Rust one is tested against).
6. The UI shell (`packages/react`) draws the grid on a canvas and renders whatever the `UiFeature` list
   contributes. It does not know any feature by name either.

Local and remote edits take the same path: write to the `Y.Doc` in a transaction, then react to the document's
change event. Never update derived state directly from a UI handler.

## Where a change goes

| You want to… | Change | Do not touch |
|---|---|---|
| Add a spreadsheet function | `packages/engine/src/functions.ts` **and** `crates/engine/src/functions.rs`, then rebuild the `.wasm` | model, react |
| Change formula parsing or evaluation | both engines (`packages/engine/src/{parser,eval}.ts`, `crates/engine/src/{lexer,parser,eval}.rs`) and `packages/core/src/formula/lexer.ts` | model |
| Change number or date formatting | `packages/core/src/{numfmt,dates}.ts` **and** `crates/engine/src/{numfmt,dates}.rs` | — |
| Add a feature with its own data (comments, validation, charts, filters…) | a new slice package with a `model.ts` and a `ui.tsx`. Copy `packages/notes` (smallest) or `packages/charts` (floating objects, per-attribute storage) | `workbook.ts`, `Grid.tsx`, `Spreadsheet.tsx` |
| Test a cell value against a condition (greater than, contains, is empty…) | `testCondition` in `packages/core/src/condition.ts`; do not write another one | — |
| Add a toolbar button, menu item, shortcut or panel for an existing module | a `UiFeature` in `packages/react/src/features/` or in the slice's `ui.tsx` | the shell |
| Make a feature survive import and export | register a part with `SnapshotParts` (see `notes/src/model.ts`); for real Excel fidelity also add reading and writing in `packages/xlsx` | `core/src/snapshot.ts` unless the base shape changes |
| Add a file format | a new `FileCodec`, passed to `standardFeatures(codecs)` | model, engines |
| Change how cells are drawn | `packages/react/src/render.ts` (canvas), or a feature's `paint` / `layer` | model |
| Change sync, auth or offline storage | the host. Here that is only `apps/demo/src/connect.ts` | every package |
| Ship a new module or feature in the standard product | add it to `STANDARD_MODULES` / `standardFeatures` in `packages/sheets/src/index.ts` | — |

If a change seems to need an edit in `workbook.ts`, `Grid.tsx` or `core/src/calc.ts`, stop and check whether a
hook or seam already covers it (the "Seam" table in `README.md`). Editing those three files is a design change:
say so, and explain why no seam fits.

## Rules that must hold

**Shared data**

- Never store a row or column index, or A1 text, in the `Y.Doc`. Convert to ids on write (`wb.rowId`,
  `wb.colId`, `cellKey`, `sheetKey`) and back on read (`wb.rowIndex`, `wb.colIndex`). Formulas go through
  `packages/model/src/anchor.ts`.
- Every shared type is a **top-level** type of the document, one flat map per module, with keys prefixed by sheet
  id. Do not create nested Yjs maps lazily: two replicas that each create one lose one copy on merge.
- Key spelling lives in `packages/model/src/schema.ts` only. Use its helpers.
- Write through `wb.batch(...)` or `wb.setCells(...)` so an edit is one transaction and one undo step.
- Cell content changes only through `wb.setCells`, `wb.setCellInput` and `wb.clearRange`. Those ask
  `hooks.guard`, which is how validation and protection refuse an edit. Writing to the cells map any other way
  bypasses them.
- A module that stores anything per cell, row, column or sheet must clean up in `hooks.deleteAxis`,
  `hooks.removeSheet` and `hooks.clear`.
- Changing the stored shape of existing data breaks documents already saved. Add, do not rename, unless you also
  write the migration.

**Layering** (enforced by `test/layers.test.ts`)

- Each package imports only what the `ALLOWED` table lists. To change a boundary, change that table on purpose
  and say so; do not add the import and adjust the table to match.
- `workbook.ts` must not contain the strings `pivot`, `note`, `merge`, `frozen`, `clipboard`, `xlsx` or `react`,
  in code or comments. Note that "note" also matches "denote" and "notes".
- A new package needs its own entry in `ALLOWED`. A new slice with model and UI halves is also added to `SLICES`
  there, so the halves get separate rules.
- A module that stores anything is added to `MODULES` in `test/architecture.test.ts`. That test holds every
  module to the same promises: one top-level map, ids not positions, clean-up, undo, file round trip, and
  convergence between two replicas. It fails if a module is missing from the list.
- A slice's `model.ts` never imports React. Its `ui.tsx` never reaches into another slice.

**Engines**

- The two engines must agree. Any change to formula behaviour is made in both, in the same commit.
  `packages/engine/test/{conformance,differential}.test.ts` run on both and fail on a mismatch.
- `packages/engine-wasm/pkg/xyne_sheets_engine.wasm` is checked in. After editing `crates/engine`, run
  `npm run build -w @xyne-sheets/engine-wasm` and commit the new `.wasm`; otherwise the tests run the old binary.
- The opcodes in `packages/engine-wasm/src/index.ts` and `crates/engine/src/lib.rs` must match.
- Do not cross into WebAssembly per cell. Edits go in one command buffer and values come back in one buffer.
  `getValue` is called for every visible cell on every frame and must stay a map lookup.
- Changing the `CalcEngine` interface means changing both engines, the wrapper and the kernel. Treat it as a
  design change.
- A formula whose result is an array fills other cells. Both engines must lay it out the same way: a conflict
  between two arrays is settled by position (nearer the top-left wins), never by which was evaluated first,
  because replicas evaluate in different orders. A function that returns an array returns a computed matrix;
  a plain range reference is not an array result and keeps its implicit intersection.
- A module that hides rows tells the engine with `engine.setRowHidden` and then calls `wb.recalculate()`, so
  functions that ask about visibility (`SUBTOTAL`) follow. A reload empties the engine: re-send in `hooks.load`.
- Cells an array filled in have a value and nothing stored. Ask `wb.isFilled`; never write them to the
  document or to a file.

**UI**

- The top bar is a title row with a menu bar, then one strip of icon buttons. A feature that adds a toolbar
  button also lists the same action in `commands`, under File, Edit, View, Insert, Format or Data, and both call
  one function. Toolbar buttons are icons (`<Icon name="…" />` from `@xyne-sheets/react`) with an `aria-label`;
  add a new icon to `packages/react/src/icons.tsx`, do not import an icon library.
- The document's name is the host's, not the workbook's: the shell shows `title` and reports a rename through
  `onTitleChange`, and the host stores it (the demo keeps it in its own `demo.info` map). Do not add it to the
  kernel's maps; a change to `xyne-sheets.meta` reloads the engine.
- The grid is a canvas, not DOM cells. Do not add per-cell React elements; use `paint` for marks inside cells and
  `layer` for floating elements.
- Cells whose value a module computes are claimed with `wb.claim` and released with `wb.release`. They are not
  stored and cannot be edited directly.
- Interface state a feature needs across renders (is its panel open, what is being edited) goes through
  `ctx.state(key, initial)`. It is local to one browser and never saved.
- Formatting that is computed from a rule is registered with `Formatting.decorate(fn, { over: true })`. Never
  write a rule's result into `xyne-sheets.fmt`: the rule is what is shared, not its output.

## Before you say it is done

```bash
npm test             # unit tests on both engines, plus the layering rules
npm run typecheck
npm run e2e          # browser tests; first time: npx playwright install chromium-headless-shell
```

- Run `E2E_ENGINE=ts npm run e2e` as well when the change touches formulas or values.
- A change to shared data needs a test with **two documents that edit concurrently and then sync**, not only a
  single-document test. `packages/model/test/model.test.ts` has the pattern.
- The dev server uses port 5199 and does not pick another one if it is taken.
- In the browser, `window.__xyneSheets` exposes the workbook, document and modules for debugging.

## Known gaps, so you do not rediscover them

- Dynamic arrays, `INDIRECT`, `OFFSET` and structured table references need `CalcEngine` to return arrays.
- Rows and columns cannot be dragged to reorder; that is a kernel change.
- Running sums (`SUM(A$1:An)`) are slow in both engines. The fix is range decomposition, not a faster language.
- Row and column edits reload the whole engine.
- Deleted rows leave tombstones in the document.
