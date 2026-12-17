import { colToLetters } from '@xyne-sheets/core'
import { Clipboard, Hidden, Merges, View } from '@xyne-sheets/model'
import { inMenu, type FeatureContext, type UiFeature } from '../feature'
import { Icon } from '../icons'
import { cellSelection } from '../Grid'

const plural = (n: number, one: string) => (n === 1 ? one : `${n} ${one}s`)

/** Insert and delete rows and columns, clear contents. */
export const structureFeature: UiFeature = {
  id: 'structure',
  commands(ctx) {
    const items = this.menu!(ctx)
    return [...inMenu('Insert', items.filter((i) => i.label.startsWith('Insert'))), ...inMenu('Edit', items.filter((i) => !i.label.startsWith('Insert')))]
  },
  menu({ wb, sheetId, range, selection, readOnly, select }) {
    if (readOnly) return []
    const nR = range.r2 - range.r1 + 1
    const nC = range.c2 - range.c1 + 1
    return [
      { label: `Insert ${plural(nR, 'row')} above`, run: () => wb.insertRows(sheetId, range.r1, nR) },
      { label: `Insert ${plural(nR, 'row')} below`, run: () => wb.insertRows(sheetId, range.r2 + 1, nR) },
      { label: `Insert ${plural(nC, 'column')} left`, run: () => wb.insertCols(sheetId, range.c1, nC) },
      { label: `Insert ${plural(nC, 'column')} right`, run: () => wb.insertCols(sheetId, range.c2 + 1, nC) },
      {
        label: `Delete ${plural(nR, 'row')}`,
        run: () => (wb.deleteRows(sheetId, range.r1, nR), select(cellSelection(Math.min(range.r1, wb.rowCount(sheetId) - 1), selection.active.col))),
      },
      {
        label: `Delete ${plural(nC, 'column')}`,
        run: () => (wb.deleteCols(sheetId, range.c1, nC), select(cellSelection(selection.active.row, Math.min(range.c1, wb.colCount(sheetId) - 1)))),
      },
      { label: 'Clear contents', run: () => wb.clearRange(sheetId, range) },
    ]
  },
}

/** Hide rows and columns, and bring back the hidden ones next to or inside the selection. */
export const hideFeature: UiFeature = {
  id: 'hide',
  commands(ctx) {
    return inMenu('View', this.menu!(ctx))
  },
  menu({ wb, sheetId, range, readOnly }) {
    if (readOnly) return []
    const hidden = wb.use(Hidden)
    const nR = range.r2 - range.r1 + 1
    const nC = range.c2 - range.c1 + 1
    const rows = hidden.list(sheetId, 'rows')
    const cols = hidden.list(sheetId, 'cols')
    // "Next to" counts: selecting the rows either side of a hidden block is how one points at it.
    const near = (list: number[], from: number, to: number) => {
      const set = new Set(list)
      let lo = from
      let hi = to
      while (set.has(lo - 1)) lo--
      while (set.has(hi + 1)) hi++
      return list.some((i) => i >= lo && i <= hi) ? { at: lo, count: hi - lo + 1 } : null
    }
    const hr = near(rows, range.r1, range.r2)
    const hc = near(cols, range.c1, range.c2)
    return [
      { label: `Hide ${plural(nR, 'row')}`, run: () => hidden.set(sheetId, 'rows', range.r1, nR, true) },
      { label: `Hide ${plural(nC, 'column')}`, run: () => hidden.set(sheetId, 'cols', range.c1, nC, true) },
      ...(hr ? [{ label: 'Unhide rows', run: () => hidden.set(sheetId, 'rows', hr.at, hr.count, false) }] : []),
      ...(hc ? [{ label: 'Unhide columns', run: () => hidden.set(sheetId, 'cols', hc.at, hc.count, false) }] : []),
    ]
  },
}

/** Sort the selected rows by the active column; from a single cell, sort the whole table under its header row. */
export const sortFeature: UiFeature = {
  id: 'sort',
  commands(ctx) {
    return inMenu('Data', this.menu!(ctx))
  },
  menu({ wb, sheetId, range, selection, readOnly }) {
    if (readOnly) return []
    const sort = (ascending: boolean) => {
      const used = wb.usedRange(sheetId)
      const single = range.r1 === range.r2 && range.c1 === range.c2
      const target = single ? { r1: 1, c1: 0, r2: used.rows - 1, c2: used.cols - 1 } : { ...range, r2: Math.min(range.r2, used.rows - 1) }
      if (target.r2 > target.r1) wb.use(Clipboard).sort(sheetId, target, selection.active.col, ascending)
    }
    return [
      { label: 'Sort A → Z', run: () => sort(true) },
      { label: 'Sort Z → A', run: () => sort(false) },
    ]
  },
}

export const freezeFeature: UiFeature = {
  id: 'freeze',
  commands(ctx) {
    return inMenu('View', this.menu!(ctx))
  },
  menu({ wb, sheetId, range, readOnly }) {
    if (readOnly) return []
    const view = wb.use(View)
    const frozen = view.frozen(sheetId)
    return [
      { label: `Freeze up to row ${range.r2 + 1}`, run: () => view.setFrozen(sheetId, range.r2 + 1, frozen.cols) },
      { label: `Freeze up to column ${colToLetters(range.c2)}`, run: () => view.setFrozen(sheetId, frozen.rows, range.c2 + 1) },
      ...(frozen.rows || frozen.cols ? [{ label: 'Unfreeze panes', run: () => view.setFrozen(sheetId, 0, 0) }] : []),
    ]
  },
}

function toggleMerge({ wb, sheetId, range }: FeatureContext) {
  const merges = wb.use(Merges)
  const single = range.r1 === range.r2 && range.c1 === range.c2
  const touching = merges.list(sheetId).some((m) => m.r1 <= range.r2 && range.r1 <= m.r2 && m.c1 <= range.c2 && range.c1 <= m.c2)
  if (touching) merges.unmerge(sheetId, range)
  else if (!single) merges.merge(sheetId, range)
}

export const mergeFeature: UiFeature = {
  id: 'merge',
  toolbar(ctx) {
    return (
      <button title="Merge / unmerge cells" aria-label="Merge cells" disabled={ctx.readOnly} onClick={() => (toggleMerge(ctx), ctx.focusGrid())}>
        <Icon name="merge" />
      </button>
    )
  },
  commands: (ctx) => [{ menu: 'Format', label: 'Merge or unmerge cells', icon: 'merge', disabled: ctx.readOnly, run: () => toggleMerge(ctx) }],
}

/** Tidy data: drop repeated rows, strip stray spaces. */
export const cleanupFeature: UiFeature = {
  id: 'cleanup',
  commands(ctx) {
    return inMenu('Data', this.menu!(ctx))
  },
  menu({ wb, sheetId, range, readOnly, report }) {
    if (readOnly) return []
    const clip = wb.use(Clipboard)
    const used = wb.usedRange(sheetId)
    const target = { ...range, r2: Math.min(range.r2, Math.max(range.r1, used.rows - 1)), c2: Math.min(range.c2, Math.max(range.c1, used.cols - 1)) }
    return [
      {
        label: 'Remove duplicate rows',
        run: () => {
          const n = clip.removeDuplicates(sheetId, target)
          report(n === 0 ? 'No duplicate rows in the selection.' : `Removed ${n} duplicate ${n === 1 ? 'row' : 'rows'}.`)
        },
      },
      {
        label: 'Trim whitespace',
        run: () => {
          const n = clip.trimWhitespace(sheetId, target)
          report(n === 0 ? 'No extra spaces in the selection.' : `Trimmed ${n} ${n === 1 ? 'cell' : 'cells'}.`)
        },
      },
    ]
  },
}
