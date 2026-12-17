import { useState } from 'react'
import { formatA1Range, formatValue } from '@xyne-sheets/core'
import type { Workbook } from '@xyne-sheets/model'
import { type UiFeature, type FeatureContext, Icon } from '@xyne-sheets/react'
import { AGGREGATIONS, type Aggregation } from './compute'
import { Pivots, type PivotInfo, type PivotPatch } from './model'
import './pivot.css'

const AGG_NAMES: Record<Aggregation, string> = { sum: 'Sum', count: 'Count numbers', counta: 'Count', average: 'Average', min: 'Min', max: 'Max' }

/** Side panel for configuring the pivot table under the cursor. Every change is one shared, undoable edit. */
function PivotPanel({ wb, pivot, readOnly }: { wb: Workbook; pivot: PivotInfo; readOnly?: boolean | undefined }) {
  const [filterOpen, setFilterOpen] = useState<string | null>(null)
  const name = (id: string) => pivot.fields.find((f) => f.id === id)?.name ?? '(removed column)'
  const pivots = wb.use(Pivots)
  const update = (patch: PivotPatch) => pivots.update(pivot.id, patch)

  const fieldList = (title: string, key: 'rows' | 'cols') => (
    <section className="ys-pivot-section" aria-label={title}>
      <h4>{title}</h4>
      {pivot[key].map((id, i) => (
        <div className="ys-chip" key={id + i}>
          <span>{name(id)}</span>
          <button aria-label={`Remove ${name(id)} from ${title}`} disabled={readOnly} onClick={() => update({ [key]: pivot[key].filter((_, j) => j !== i) })}>
            ×
          </button>
        </div>
      ))}
      <AddField label={`Add to ${title}`} fields={pivot.fields.filter((f) => !pivot[key].includes(f.id))} disabled={readOnly} onAdd={(id) => update({ [key]: [...pivot[key], id] })} />
    </section>
  )

  return (
    <aside className="ys-pivot" aria-label="Pivot table editor">
      <header>
        <strong>Pivot table</strong>
        <span className="ys-pivot-src">{pivot.source ? `${wb.sheetName(pivot.source.sheetId)}!${formatA1Range(pivot.source.range)}` : 'Source was deleted'}</span>
      </header>
      {fieldList('Rows', 'rows')}
      {fieldList('Columns', 'cols')}
      <section className="ys-pivot-section" aria-label="Values">
        <h4>Values</h4>
        {pivot.values.map((v, i) => (
          <div className="ys-chip" key={v.field + i}>
            <select
              aria-label={`Summarise ${name(v.field)} by`}
              disabled={readOnly}
              value={v.agg}
              onChange={(e) => update({ values: pivot.values.map((x, j) => (j === i ? { ...x, agg: e.target.value as Aggregation } : x)) })}
            >
              {AGGREGATIONS.map((a) => (
                <option key={a} value={a}>
                  {AGG_NAMES[a]}
                </option>
              ))}
            </select>
            <span>{name(v.field)}</span>
            <button aria-label={`Remove ${name(v.field)} from Values`} disabled={readOnly} onClick={() => update({ values: pivot.values.filter((_, j) => j !== i) })}>
              ×
            </button>
          </div>
        ))}
        <AddField label="Add to Values" fields={pivot.fields} disabled={readOnly} onAdd={(id) => update({ values: [...pivot.values, { field: id, agg: 'sum' }] })} />
      </section>
      <section className="ys-pivot-section" aria-label="Filters">
        <h4>Filters</h4>
        {pivot.filters.map((f, i) => {
          const options = filterOpen === f.field ? pivots.fieldValues(pivot.id, f.field) : []
          return (
            <div key={f.field + i}>
              <div className="ys-chip">
                <button className="ys-chip-main" aria-expanded={filterOpen === f.field} onClick={() => setFilterOpen(filterOpen === f.field ? null : f.field)}>
                  {name(f.field)}
                  {f.exclude.length > 0 ? ` (${f.exclude.length} hidden)` : ''}
                </button>
                <button aria-label={`Remove filter on ${name(f.field)}`} disabled={readOnly} onClick={() => update({ filters: pivot.filters.filter((_, j) => j !== i) })}>
                  ×
                </button>
              </div>
              {filterOpen === f.field && (
                <div className="ys-filter-values">
                  {options.map((o) => (
                    <label key={o.key}>
                      <input
                        type="checkbox"
                        disabled={readOnly}
                        checked={!f.exclude.includes(o.key)}
                        onChange={(e) =>
                          update({ filters: pivot.filters.map((x, j) => (j === i ? { ...x, exclude: e.target.checked ? x.exclude.filter((k) => k !== o.key) : [...x.exclude, o.key] } : x)) })
                        }
                      />
                      {o.value === null ? '(blank)' : formatValue(o.value)}
                    </label>
                  ))}
                </div>
              )}
            </div>
          )
        })}
        <AddField label="Add to Filters" fields={pivot.fields.filter((f) => !pivot.filters.some((x) => x.field === f.id))} disabled={readOnly} onAdd={(id) => (update({ filters: [...pivot.filters, { field: id, exclude: [] }] }), setFilterOpen(id))} />
      </section>
      <label className="ys-pivot-check">
        <input type="checkbox" disabled={readOnly} checked={pivot.totals} onChange={(e) => update({ totals: e.target.checked })} />
        Show grand totals
      </label>
      {!readOnly && (
        <button className="ys-text ys-danger" onClick={() => pivots.remove(pivot.id)}>
          Delete pivot table
        </button>
      )}
    </aside>
  )
}

function AddField({ label, fields, onAdd, disabled }: { label: string; fields: { id: string; name: string }[]; onAdd(id: string): void; disabled?: boolean | undefined }) {
  if (fields.length === 0) return null
  return (
    <select className="ys-add-field" aria-label={label} disabled={disabled} value="" onChange={(e) => e.target.value && onAdd(e.target.value)}>
      <option value="">+ Add field</option>
      {fields.map((f) => (
        <option key={f.id} value={f.id}>
          {f.name}
        </option>
      ))}
    </select>
  )
}

/** Pivot tables: a toolbar button that creates one, and the panel that configures the one under the cursor. */
/** Pivot the selection (or, from a single cell, the whole used area) into a new sheet. */
function createPivot({ wb, sheetId, range, report, showSheet }: FeatureContext) {
  const single = range.r1 === range.r2 && range.c1 === range.c2
  const used = wb.usedRange(sheetId)
  const source = single
    ? { r1: 0, c1: 0, r2: Math.max(0, used.rows - 1), c2: Math.max(0, used.cols - 1) }
    : { ...range, r2: Math.min(range.r2, Math.max(range.r1, used.rows - 1)), c2: Math.min(range.c2, Math.max(range.c1, used.cols - 1)) }
  if (source.r2 <= source.r1) return report('A pivot table needs a header row and at least one row of data. Select the data first.')
  report(null)
  const out = wb.batch(() => {
    const id = wb.addSheet('Pivot')
    wb.use(Pivots).add(id, 0, 0, sheetId, source)
    return id
  })
  showSheet(out)
}

export const pivotFeature: UiFeature = {
  id: 'pivot',
  toolbar(ctx) {
    return (
      <button aria-label="Pivot table" disabled={ctx.readOnly} onClick={() => createPivot(ctx)} title="Summarise the selected data in a pivot table on a new sheet">
        <Icon name="pivot" />
      </button>
    )
  },
  commands: (ctx) => [{ menu: 'Insert', label: 'Pivot table', icon: 'pivot', disabled: ctx.readOnly, run: () => createPivot(ctx) }],
  panel({ wb, sheetId, active, readOnly }) {
    const pivots = wb.use(Pivots)
    const id = pivots.at(sheetId, active.row, active.col)
    const pivot = id === undefined ? undefined : pivots.get(id)
    return pivot ? <PivotPanel wb={wb} pivot={pivot} readOnly={readOnly} /> : null
  },
}
