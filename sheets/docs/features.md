# Feature list: Google Sheets against xyne-sheets

Every Google Sheets feature area, what xyne-sheets has today, and what building the rest would do to the architecture.
The Google Sheets side is written from general knowledge of the product, not checked line by line against
Google's current documentation. The xyne-sheets side was checked against the code on `feat/sheets`.

## How to read the verdict

| Verdict | Meaning |
|---|---|
| **Built** | Works today. |
| **Partly** | The data model has it; a control, a renderer or a file-format path is missing. |
| **Fits** | Not built. Lands in a new slice or new commands using seams that already exist. No design change. |
| **Bends** | Needs one new seam or a small addition to a contract. Everything else stays. |
| **Breaks** | Needs a design change: a contract, the stored document shape, or the "no server logic" assumption. |
| **Host** | Not this folder's job. The host application or the sync server provides it. |

## Where the architecture breaks

Read this first. These were the seven places where adding Google Sheets features forces a design change.
The first is done; six remain.

| # | What breaks | Features that need it | Why |
|---|---|---|---|
| 1 | ~~A formula can only produce one value~~ **Done** | `ARRAYFORMULA`, `FILTER`, `SORT`, `UNIQUE`, `SEQUENCE`, `TRANSPOSE`, array arithmetic. `SPLIT`. Still to write on top of it: `QUERY`, `LAMBDA` helpers | Solved inside the engines, with no change to `CalcEngine`: a formula whose result is an array fills the cells below and to the right, readers of those cells recalculate in further rounds, and two arrays that want one cell are settled by position so every replica agrees. The kernel tracks the filled cells as content that nobody stored. |
| 2 | **Formulas are synchronous and computed on every replica** | `IMPORTRANGE`, `IMPORTDATA`/`XML`/`HTML`/`FEED`, `GOOGLEFINANCE`, `GOOGLETRANSLATE`, `IMAGE`, AI functions, custom functions | `CalcEngine.recalc()` returns at once and has no way to call out. If each replica fetched for itself, two people would see different values. Needs a pending state, a host-supplied function registry, and a decision to store fetched results in the document so replicas agree. |
| 3 | **Nothing can refuse a write** | Protected ranges and sheets, per-range edit rights, comment-only access | `hooks.guard` only stops edits made through the local `Workbook`. Any client holding a write token can change any key in the `Y.Doc`. Real enforcement means the server validates updates against the schema, which it cannot do if frames are encrypted. Whole-document read-only is enforceable today through the host's token. |
| 4 | **Rows and columns cannot move** | Drag to reorder rows or columns | Order is a Yjs array of ids and Yjs has no move. Delete and re-insert creates a duplicate id under concurrency. Kernel change. |
| 5 | **A cell holds a scalar or a formula** | Rich text inside one cell, links inside text, smart chips, images in cells | `StoredCell` is `{ v }` or `{ f }`. A third kind changes the stored shape, the renderer, both engines' view of a value, and the file codecs. |
| 6 | **The whole document is in memory, on the main thread** | Very large sheets (Google allows 10 million cells), long-lived documents | The `Y.Doc` loads completely, deleted rows leave tombstones, the engine runs on the UI thread, and a row or column edit reloads the whole engine. The worker and range decomposition are engine-side fixes; loading sheets lazily would break the "every shared type is top-level" rule. |
| 7 | **Volatile functions disagree between people** | `NOW`, `TODAY`, `RAND`, `RANDBETWEEN` | Each replica evaluates them itself, so two people see different numbers. Google computes once on the server. Fixing it means sharing a seed or a timestamp through the document. |

## What bends

Small additions, each needed by several features, so worth doing before the features that need them.

| Seam to add | Needed by | Today |
|---|---|---|
| **Per-feature XLSX reading and writing** | charts, notes, conditional formatting, validation, filters, real pivot objects | `FileCodec.write` gets one snapshot. Feature data travels in `extras`, which only the JSON codec keeps. `xlsx` may import only `core`, so a slice cannot hand it code. Notes and pivot definitions are already lost on `.xlsx` export. |
| ~~A stable user id from the host~~ **Done** | threaded comments, mentions, assignment, edit attribution | `<Spreadsheet user={{ id, name }}>`; features read `ctx.user`. |
| **A blob store from the host** | images, drawings, chart images | Binary data must not go in the `Y.Doc`. |
| **A document locale** | `;` argument separators, decimal commas, date order, currency default | The lexer in `core` and in Rust assume one locale. |
| **A screen-reader view of the grid** | accessibility | The grid is one canvas. |

## Charts

Charts are built as the `charts/` slice. Nothing in the kernel, the shell or the engines changed; the one addition
was `cellAt` on `GridGeometry`, so a dragged chart can find the cell it lands on.

| Part | Where it lands | Seam |
|---|---|---|
| Chart definition: type, source ranges, anchor cell, size, title, axes, colours | a `charts/` slice, `model.ts`, in its own map `xyne-sheets.charts` | `workbook.shared` |
| Source ranges and the anchor stored as row and column ids, so a chart follows its data and its place when rows are inserted | same | `rowId` / `colId`, as notes and pivots do |
| Redraw when the source values change, and only then | same | `hooks.recalc`, the rule pivots use |
| Clean up when rows, columns or a sheet are deleted | same | `hooks.deleteAxis`, `removeSheet`, `clear` |
| The chart itself, floating over the cells and scrolling with them | `ui.tsx` | `UiFeature.layer`, positioned with `geo.rectOf` |
| Insert button and the chart editor | `ui.tsx` | `toolbar`, `panel` |
| Save and load in the native format | `model.ts` | `SnapshotParts` |
| Register it | `packages/sheets/src/index.ts`, and a rule in `test/layers.test.ts` | — |

Three things to decide before building it:

1. **Drawing.** Write the chart rendering as SVG in the slice, or take a charting library. A library is a new
   allowed import for that slice in the layering table, and a third-party notice.
2. **Moving and resizing by drag** needs the pixel-to-cell seam above. Without it a chart can be placed at the
   selected cell and resized by its own handles, but not dragged to a new cell.
3. **Excel export.** Until the XLSX seam above exists, charts survive the native JSON format only and are
   dropped from `.xlsx`.

## The full list

### Cells and editing

| Feature | Verdict | Notes |
|---|---|---|
| Type values and formulas, formula bar, in-cell editor | Built | |
| Undo and redo, per person | Built | |
| Copy, cut, paste | Built | `Clipboard` module |
| Fill handle (drag to copy or extend) | Built | |
| Keyboard navigation, `F2`, `Alt+Enter` | Built | |
| Selection summary (sum, average, count) | Built | |
| Insert and delete rows and columns | Built | |
| Clear contents | Built | |
| Paste special (values only, format only, transpose) | Fits | commands over `Clipboard` |
| Format painter | Fits | |
| Find and replace: match case, whole cell, inside formulas | Built | shell feature; matches are tinted on the grid |
| Smart fill, autocomplete from the column | Fits | |
| Drag to reorder rows or columns | Breaks | #4 |
| Rich text within a cell | Breaks | #5 |
| Tick boxes | Built | `validation/` slice: drawn on the canvas, one click toggles |
| Dropdown lists, typed or read from a range | Built | `validation/` slice. Chips (coloured pills) are not built |
| Smart chips (people, files, dates, places) | Breaks | #5, plus host data |
| Hyperlinks | Fits | whole-cell links; links inside text are #5 |
| Images over cells, drawings | Bends | `layer` + blob store |
| Images inside a cell | Breaks | #5 |

### Formatting

| Feature | Verdict | Notes |
|---|---|---|
| Bold, italic, underline, strikethrough | Built | |
| Text colour, fill colour | Built | |
| Horizontal alignment, wrap | Built | |
| Number, currency, percent and date formats | Built | Excel format codes |
| Merge cells | Built | |
| Column width, row height | Built | |
| Clear formatting | Built | |
| Borders: all, outer, inner, one side, none | Built | |
| Font size | Built | font family is stored and drawn but has no control |
| Vertical alignment | Built | |
| Custom number format editor | Partly | codes work; no editor |
| Text rotation, indent | Fits | new style attributes in `core` and the renderer |
| Alternating colours | Fits | `Formatting.decorate` |
| Conditional formatting: value conditions, custom formula, colour scale, duplicates, top and bottom N | Built | `condfmt/` slice. Laid over the cell's own formatting, never stored. Not written to `.xlsx` yet |
| Themes | Fits | |

### Formulas

| Feature | Verdict | Notes |
|---|---|---|
| About 170 functions: maths, trigonometry, statistics, text, date, working days, lookup, logical, arrays, loans | Built | in both engines, checked against each other on about 3,300 formulas |
| Cross-sheet references | Built | by sheet id, so a rename rewrites nothing |
| Absolute and relative references | Built | |
| Incremental recalculation, cycle detection | Built | |
| `NOW`, `TODAY`, `RAND` | Partly | work, but differ between people: #7 |
| The other 330 or so functions (regular expressions, `IRR`, date parsing, distributions, engineering…) | Fits | written twice, once per engine |
| Named ranges | Built | typed into the name box: a new name names the selection, a known one jumps to it |
| Named functions | Fits | on top of names |
| Array formulas: `ARRAYFORMULA`, `FILTER`, `SORT`, `UNIQUE`, `SEQUENCE`, `TRANSPOSE`, array arithmetic, `#SPILL!` | Built | in both engines. A plain range reference (`=A1:A3`) keeps its implicit intersection; wrap it in `ARRAYFORMULA` to fill |
| `QUERY`, `FLATTEN`, `LAMBDA`, `MAP`, `BYROW` | Fits | array functions on top of the above, written in both engines |
| `INDIRECT`, `OFFSET` | Breaks | dependencies known only at run time; with #1 |
| Tables and structured references | Bends | engine parsing plus a tables slice |
| External data functions | Breaks | #2 |
| Custom functions (Apps Script) | Breaks | #2 |
| Formula suggestions, argument help, range highlighting while typing | Fits | shell work |
| Iterative calculation | Bends | engine option |
| Locale-specific separators | Bends | document locale |

### Data

| Feature | Verdict | Notes |
|---|---|---|
| Sort a range | Built | |
| Freeze rows and columns | Built | |
| Pivot tables: rows, columns, values, filters, grand totals | Built | |
| Pivot calculated fields, grouping, sorting | Fits | inside `pivot/` |
| Filter: by values, by condition, sort from the menu | Built | `filter/` slice. Copy and the cursor skip filtered rows; `SUBTOTAL` totals only what is shown |
| Filter views (private to one person) | Fits | local state, after filters |
| Slicers | Fits | after filters |
| Hide rows and columns | Built | `Hidden` module; read from and written to `.xlsx` |
| Group rows and columns (outline) | Fits | a slice over `Sizes.override` and `setRowHidden`, as filters are |
| Data validation: conditions, reject or warn | Built | `validation/` slice. A guard cannot stop a remote edit, so cells that break their rule are marked |
| Protected ranges | Built, as a courtesy | `protect/` slice: refuses typing, pasting, clearing and replacing by anyone who is not an editor, in this app. Not a lock: see #3 |
| Protected sheets, and protection that other tools cannot bypass | Breaks | #3 |
| Remove duplicate rows, trim whitespace | Built | context menu |
| Split text to columns, randomise range | Fits | commands |
| Column statistics | Fits | `panel` |
| Charts: column, bar, line, area, pie, scatter; stacked; drag and resize | Built | `charts/` slice. Not written to `.xlsx` yet |
| Sparklines (`SPARKLINE`) | Bends | a function whose result is drawn; `paint` plus an engine value |
| Connected data (BigQuery, connected sheets) | Host | |

### Sheets and files

| Feature | Verdict | Notes |
|---|---|---|
| Add, delete, rename sheets | Built | |
| Reorder sheets | Partly | `moveSheet` exists; no drag |
| Duplicate, hide or colour a sheet tab | Fits | |
| Import and export `.xlsx`, `.csv`, JSON | Built | |
| Feature data in `.xlsx` (notes, pivots as objects, charts, rules) | Bends | XLSX seam |
| `.ods`, `.tsv`, PDF export | Fits | new `FileCodec` |
| Print layout, page breaks, headers and footers | Fits | with the PDF codec |
| Copy a sheet to another workbook | Host | two documents |

### Collaboration

| Feature | Verdict | Notes |
|---|---|---|
| Live editing with merge of concurrent edits | Built | |
| Collaborator cursors and selections | Built | |
| Offline editing, sync on reconnect | Built | |
| Notes on cells | Built | not written to `.xlsx` |
| Threaded comments: reply, resolve, reopen, delete, a panel of all threads | Built | `comments/` slice. The host passes `user` to `<Spreadsheet>` |
| Mentions, assignment | Bends | need the host's list of people |
| Notifications and email | Host | |
| Sharing, roles (viewer, commenter, editor) | Host | whole-document read-only works through `readOnly` and the token |
| Per-range permissions | Breaks | #3 |
| Version history, named versions, restore | Host | Yjs snapshots on the server, with garbage collection off |
| Cell edit history, who changed what | Bends | host must map Yjs client ids to users |
| Publish to the web, embed | Host | |

### Platform

| Feature | Verdict | Notes |
|---|---|---|
| Macros, Apps Script, add-ons | Host | needs an API surface; custom functions are #2 |
| AI assistance | Host | can drive the same `Workbook` API |
| Very large sheets | Breaks | #6 |
| Touch and mobile | Fits | shell work |
| Screen readers | Bends | canvas grid |

## Suggested order

1. The XLSX seam, so features stop being lost on export.
2. Charts.
3. Row visibility in the engine, then filters, hidden rows and grouping.
4. Conditional formatting.
5. Data validation with dropdowns and checkboxes.
6. ~~Array results (#1).~~ Done.
