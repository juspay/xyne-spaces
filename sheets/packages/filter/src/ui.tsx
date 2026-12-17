import { useState } from 'react'
import { CONDITION_NAMES, formatValue } from '@xyne-sheets/core'
import { Clipboard, Formatting, type Workbook } from '@xyne-sheets/model'
import { type GridGeometry, type UiFeature, type FeatureContext, Icon } from '@xyne-sheets/react'
import { FILTER_OPS, isActive, operands, type Criterion, type FilterOp } from './index'
import { Filters, type FilterInfo } from './model'
import './filter.css'

const OP_NAMES = CONDITION_NAMES

const GREEN = '#188038'

function headerText(wb: Workbook, sheetId: string, row: number, col: number): string {
  const v = wb.getValue(sheetId, row, col)
  const text = formatValue(v, wb.use(Formatting).getStyle(sheetId, row, col)?.numFmt, { date1904: wb.date1904 })
  return text === '' ? `column ${col - 0 + 1}` : text
}

/** The menu that drops from one header cell: sort, a condition, and a checklist of the column's values. */
function FilterMenu({ wb, filter, col, readOnly, close }: { wb: Workbook; filter: FilterInfo; col: number; readOnly: boolean; close(): void }) {
  const filters = wb.use(Filters)
  const [search, setSearch] = useState('')
  const { sheetId, range } = filter
  const crit: Criterion = filter.criteria.get(col) ?? {}
  const hide = new Set(crit.hide ?? [])
  const values = filters.values(sheetId, col)
  const shownValues = search ? values.filter((v) => v.label.toLowerCase().includes(search.toLowerCase())) : values
  const counts = filters.counts(sheetId)
  const update = (next: Criterion) => filters.setCriterion(sheetId, col, next)
  const sort = (ascending: boolean) => {
    if (range.r2 > range.r1) wb.use(Clipboard).sort(sheetId, { ...range, r1: range.r1 + 1 }, col, ascending)
    close()
  }
  const n = crit.op ? operands(crit.op) : 0

  return (
    <div className="ys-filter-menu" role="dialog" aria-label={`Filter ${headerText(wb, sheetId, range.r1, col)}`} onKeyDown={(e) => (e.key === 'Escape' && close(), e.stopPropagation())}>
      {!readOnly && (
        <div className="ys-filter-row">
          <button onClick={() => sort(true)}>Sort A → Z</button>
          <button onClick={() => sort(false)}>Sort Z → A</button>
        </div>
      )}
      <label className="ys-filter-label">
        Filter by condition
        <select
          aria-label="Condition"
          disabled={readOnly}
          value={crit.op ?? ''}
          onChange={(e) => {
            const op = (e.target.value || undefined) as FilterOp | undefined
            const { op: _op, a: _a, b: _b, ...rest } = crit
            update(op ? { ...rest, op, ...(operands(op) > 0 && crit.a !== undefined ? { a: crit.a } : {}), ...(operands(op) > 1 && crit.b !== undefined ? { b: crit.b } : {}) } : rest)
          }}
        >
          <option value="">None</option>
          {FILTER_OPS.map((op) => (
            <option key={op} value={op}>
              {OP_NAMES[op]}
            </option>
          ))}
        </select>
      </label>
      {n > 0 && (
        <div className="ys-filter-row">
          <input aria-label="Value" placeholder="Value" readOnly={readOnly} value={crit.a ?? ''} onChange={(e) => update({ ...crit, a: e.target.value })} />
          {n > 1 && <input aria-label="And" placeholder="and" readOnly={readOnly} value={crit.b ?? ''} onChange={(e) => update({ ...crit, b: e.target.value })} />}
        </div>
      )}
      <div className="ys-filter-label">Filter by values</div>
      <div className="ys-filter-row">
        <button disabled={readOnly} onClick={() => update({ ...crit, hide: [] })}>
          Select all
        </button>
        <button disabled={readOnly} onClick={() => update({ ...crit, hide: values.map((v) => v.key) })}>
          Clear
        </button>
        <input aria-label="Search values" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <div className="ys-filter-values" role="group" aria-label="Values">
        {shownValues.map((v) => (
          <label key={v.key}>
            <input
              type="checkbox"
              disabled={readOnly}
              checked={!hide.has(v.key)}
              onChange={(e) => {
                const next = new Set(hide)
                if (e.target.checked) next.delete(v.key)
                else next.add(v.key)
                update({ ...crit, hide: [...next] })
              }}
            />
            <span>{v.label}</span>
            <span className="ys-filter-count">{v.count}</span>
          </label>
        ))}
        {shownValues.length === 0 && <div className="ys-filter-none">No values</div>}
      </div>
      <div className="ys-filter-row ys-filter-foot">
        <span>{counts ? `${counts.shown} of ${counts.total} rows` : ''}</span>
        <button disabled={readOnly || !isActive(crit)} onClick={() => filters.setCriterion(sheetId, col, null)}>
          Clear filter
        </button>
        <button onClick={close}>Done</button>
      </div>
    </div>
  )
}

function FilterLayer({ wb, filter, geo, readOnly }: { wb: Workbook; filter: FilterInfo; geo: GridGeometry; readOnly: boolean }) {
  const [open, setOpen] = useState<number | null>(null)
  const { sheetId, range } = filter
  const buttons = []
  for (let col = range.c1; col <= range.c2; col++) {
    const cell = geo.rectOf({ r1: range.r1, c1: col, r2: range.r1, c2: col })
    if (cell.width <= 0 || cell.height <= 0) continue
    buttons.push(
      <button
        key={col}
        className="ys-filter-button"
        aria-label={`Filter ${headerText(wb, sheetId, range.r1, col)}`}
        aria-expanded={open === col}
        aria-pressed={filter.criteria.has(col)}
        style={{ left: cell.left + cell.width - 20, top: cell.top + Math.max(0, (cell.height - 18) / 2) }}
        onClick={() => setOpen(open === col ? null : col)}
      />,
    )
  }
  const anchor = open === null || open < range.c1 || open > range.c2 ? null : geo.rectOf({ r1: range.r1, c1: open, r2: range.r1, c2: open })
  return (
    <>
      {buttons}
      {anchor && open !== null && (
        <div className="ys-filter-pop" style={{ left: anchor.left, top: anchor.top + anchor.height + 2 }}>
          <FilterMenu wb={wb} filter={filter} col={open} readOnly={readOnly} close={() => setOpen(null)} />
        </div>
      )}
    </>
  )
}

/** Filters: a toolbar toggle, a button in every header cell of the filtered range, and its menu. */
/** Turn the filter on over the selection (from a single cell, the whole used area), or off. */
function toggleFilter({ wb, sheetId, range, report }: FeatureContext) {
  const filters = wb.use(Filters)
  if (filters.get(sheetId) !== undefined) return filters.remove(sheetId)
  const single = range.r1 === range.r2 && range.c1 === range.c2
  const used = wb.usedRange(sheetId)
  const target = single
    ? { r1: 0, c1: 0, r2: Math.max(0, used.rows - 1), c2: Math.max(0, used.cols - 1) }
    : { ...range, r2: Math.min(range.r2, Math.max(range.r1, used.rows - 1)), c2: Math.min(range.c2, Math.max(range.c1, used.cols - 1)) }
  if (used.rows === 0 || used.cols === 0) return report('There is nothing to filter yet. Type a header row and some data first.')
  report(null)
  filters.set(sheetId, target)
}

export const filterFeature: UiFeature = {
  id: 'filter',
  toolbar(ctx) {
    const filters = ctx.wb.use(Filters)
    const on = filters.get(ctx.sheetId) !== undefined
    const counts = filters.counts(ctx.sheetId)
    return (
      <>
        <button aria-label="Filter" aria-pressed={on} disabled={ctx.readOnly} onClick={() => toggleFilter(ctx)} title={on ? 'Remove the filter' : 'Filter the selected data by its header row'}>
          <Icon name="filter" />
        </button>
        {counts && counts.shown < counts.total && (
          <span className="ys-filter-status" aria-label="Filter status">
            {counts.shown} of {counts.total} rows
          </span>
        )}
      </>
    )
  },
  commands: (ctx) => [{ menu: 'Data', label: ctx.wb.use(Filters).get(ctx.sheetId) ? 'Remove filter' : 'Create a filter', icon: 'filter', disabled: ctx.readOnly, run: () => toggleFilter(ctx) }],
  paint(g, view, { wb }) {
    const f = wb.use(Filters).get(view.sheetId)
    if (!f || f.range.r1 < view.rows[0] || f.range.r1 > view.rows[1]) return
    for (let col = Math.max(f.range.c1, view.cols[0]); col <= Math.min(f.range.c2, view.cols[1]); col++) {
      const b = view.rectOf(f.range.r1, col)
      if (b.w < 24 || b.h < 12) continue
      const active = f.criteria.has(col)
      const x = b.x + b.w - 19
      const y = b.y + (b.h - 16) / 2
      g.fillStyle = active ? GREEN : '#ffffff'
      g.strokeStyle = active ? GREEN : '#9aa3ad'
      g.lineWidth = 1
      g.beginPath()
      g.roundRect(Math.round(x) + 0.5, Math.round(y) + 0.5, 15, 15, 3)
      g.fill()
      g.stroke()
      // Three shrinking bars: a funnel.
      g.fillStyle = active ? '#ffffff' : '#5b6470'
      g.fillRect(Math.round(x) + 3, Math.round(y) + 4, 10, 1.5)
      g.fillRect(Math.round(x) + 5, Math.round(y) + 7, 6, 1.5)
      g.fillRect(Math.round(x) + 7, Math.round(y) + 10, 2, 1.5)
    }
  },
  layer({ wb, sheetId, readOnly }, geo) {
    const f = wb.use(Filters).get(sheetId)
    return f ? <FilterLayer wb={wb} filter={f} geo={geo} readOnly={readOnly} /> : null
  },
}
