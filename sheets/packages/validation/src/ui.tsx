import { useState } from 'react'
import { CONDITION_NAMES, CONDITION_OPS, conditionOperands, formatA1Range, parseA1Range, type Condition, type ConditionOp, type RangePos } from '@xyne-sheets/core'
import type { Workbook } from '@xyne-sheets/model'
import { type GridGeometry, type UiFeature, Icon } from '@xyne-sheets/react'
import { parseItems, type Rule } from './index'
import { Validations, type ValidationInfo } from './model'
import './validation.css'

type Kind = 'list' | 'range' | 'checkbox' | ConditionOp
/** Above this many tick boxes on a sheet, only the one under the cursor is clickable; the rest are still drawn. */
const MAX_TARGETS = 3000
const RED = '#d93025'

interface Draft {
  range: string
  kind: Kind
  a: string
  b: string
  strict: boolean
}

function describe(wb: Workbook, rule: Rule): string {
  switch (rule.kind) {
    case 'list':
      return `Dropdown: ${rule.items.join(', ')}`
    case 'range':
      return rule.source ? `Dropdown from ${wb.sheetName(rule.source.sheetId)}!${formatA1Range(rule.source.range)}` : 'Dropdown from a deleted range'
    case 'checkbox':
      return 'Tick box'
    case 'condition': {
      const c: Condition = rule.condition
      const n = conditionOperands(c.op)
      return `${CONDITION_NAMES[c.op]}${n > 0 ? ` ${c.a ?? ''}` : ''}${n > 1 ? ` and ${c.b ?? ''}` : ''}`
    }
  }
}

function toDraft(range: RangePos, v?: ValidationInfo): Draft {
  const base: Draft = { range: formatA1Range(range), kind: 'list', a: '', b: '', strict: v?.strict ?? true }
  if (!v) return base
  const rule = v.rule
  if (rule.kind === 'list') return { ...base, a: rule.items.join(', ') }
  if (rule.kind === 'range') return { ...base, kind: 'range', a: rule.source ? formatA1Range(rule.source.range) : '' }
  if (rule.kind === 'checkbox') return { ...base, kind: 'checkbox' }
  return { ...base, kind: rule.condition.op, a: rule.condition.a ?? '', b: rule.condition.b ?? '' }
}

function toRule(d: Draft, sheetId: string): Rule | string {
  if (d.kind === 'checkbox') return { kind: 'checkbox' }
  if (d.kind === 'list') {
    const items = parseItems(d.a)
    return items.length ? { kind: 'list', items } : 'Enter the items of the dropdown, separated by commas.'
  }
  if (d.kind === 'range') {
    const range = parseA1Range(d.a.trim())
    return range ? { kind: 'range', source: { sheetId, range } } : 'Enter the range the dropdown reads its items from, for example F2:F10.'
  }
  const n = conditionOperands(d.kind)
  if ((n > 0 && d.a.trim() === '') || (n > 1 && d.b.trim() === '')) return 'Enter a value for the condition.'
  return { kind: 'condition', condition: { op: d.kind, ...(n > 0 ? { a: d.a } : {}), ...(n > 1 ? { b: d.b } : {}) } }
}

function ValidationPanel({ wb, sheetId, selection, readOnly, close }: { wb: Workbook; sheetId: string; selection: RangePos; readOnly: boolean; close(): void }) {
  const rules = wb.use(Validations)
  const list = rules.list(sheetId)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const d = draft ?? toDraft(selection)
  const set = (patch: Partial<Draft>) => (setDraft({ ...d, ...patch }), setProblem(null))
  const reset = () => (setEditing(null), setDraft(null), setProblem(null))
  const save = () => {
    const range = parseA1Range(d.range.trim())
    if (!range) return setProblem('Enter the range the rule applies to, for example B2:B20.')
    const rule = toRule(d, sheetId)
    if (typeof rule === 'string') return setProblem(rule)
    wb.batch(() => {
      if (editing && list.some((r) => r.id === editing)) rules.update(editing, { range, rule, strict: d.strict })
      else rules.add(sheetId, range, rule, d.strict)
      // A tick box starts unticked rather than empty, so it can be counted straight away.
      if (rule.kind === 'checkbox') {
        const r = wb.clip(sheetId, range)
        const edits = []
        for (let row = r.r1; row <= r.r2; row++) for (let col = r.c1; col <= r.c2; col++) if (wb.getValue(sheetId, row, col) === null) edits.push({ row, col, value: false })
        if (edits.length) wb.setCells(sheetId, edits)
      }
    })
    reset()
  }
  const operands = d.kind === 'list' || d.kind === 'range' ? 1 : d.kind === 'checkbox' ? 0 : conditionOperands(d.kind)

  return (
    <aside className="ys-dv" aria-label="Data validation">
      <header>
        <strong>Data validation</strong>
        <button aria-label="Close data validation" onClick={close}>
          ×
        </button>
      </header>
      <ul className="ys-dv-list" aria-label="Validation rules">
        {list.map((r, i) => (
          <li key={r.id} className={editing === r.id ? 'ys-dv-current' : undefined}>
            <button className="ys-dv-rule" disabled={readOnly} onClick={() => (setEditing(r.id), setDraft(toDraft(r.range, r)), setProblem(null))} title="Edit this rule">
              <span>{describe(wb, r.rule)}</span>
              <small>
                {formatA1Range(r.range)} · {r.strict ? 'rejects other input' : 'warns only'}
              </small>
            </button>
            {!readOnly && (
              <button aria-label={`Delete validation rule ${i + 1}`} onClick={() => (rules.remove(r.id), editing === r.id && reset())}>
                ×
              </button>
            )}
          </li>
        ))}
        {list.length === 0 && <li className="ys-dv-none">No rules on this sheet yet.</li>}
      </ul>
      {!readOnly && (
        <form className="ys-dv-form" aria-label={editing ? 'Edit validation rule' : 'New validation rule'} onSubmit={(e) => (e.preventDefault(), save())} onKeyDown={(e) => e.stopPropagation()}>
          <h4>{editing ? 'Edit rule' : 'New rule'}</h4>
          <label>
            Apply to range
            <input aria-label="Validation range" spellCheck={false} value={d.range} onChange={(e) => set({ range: e.target.value })} />
          </label>
          <label>
            Criteria
            <select aria-label="Criteria" value={d.kind} onChange={(e) => set({ kind: e.target.value as Kind })}>
              <option value="list">Dropdown</option>
              <option value="range">Dropdown from a range</option>
              <option value="checkbox">Tick box</option>
              {CONDITION_OPS.map((op) => (
                <option key={op} value={op}>
                  {CONDITION_NAMES[op]}
                </option>
              ))}
            </select>
          </label>
          {operands > 0 && (
            <div className="ys-dv-row">
              <input
                aria-label="Criteria value"
                placeholder={d.kind === 'list' ? 'Open, In progress, Done' : d.kind === 'range' ? 'F2:F10' : 'Value'}
                spellCheck={false}
                value={d.a}
                onChange={(e) => set({ a: e.target.value })}
              />
              {operands > 1 && <input aria-label="Criteria second value" placeholder="and" value={d.b} onChange={(e) => set({ b: e.target.value })} />}
            </div>
          )}
          {d.kind !== 'checkbox' && (
            <fieldset>
              <legend>If the data is invalid</legend>
              <label>
                <input type="radio" name="ys-dv-strict" checked={d.strict} onChange={() => set({ strict: true })} />
                Reject the input
              </label>
              <label>
                <input type="radio" name="ys-dv-strict" checked={!d.strict} onChange={() => set({ strict: false })} />
                Show a warning
              </label>
            </fieldset>
          )}
          {problem && (
            <p className="ys-dv-problem" role="alert">
              {problem}
            </p>
          )}
          <div className="ys-dv-row">
            <button type="submit" className="ys-dv-primary">
              {editing ? 'Save rule' : 'Add rule'}
            </button>
            {editing && (
              <button type="button" onClick={reset}>
                Cancel
              </button>
            )}
          </div>
        </form>
      )}
    </aside>
  )
}

/** The dropdown of the active cell: a button at its right edge, and the list it opens. */
function Dropdown({ wb, sheetId, row, col, info, geo, readOnly, report, focusGrid }: { wb: Workbook; sheetId: string; row: number; col: number; info: ValidationInfo; geo: GridGeometry; readOnly: boolean; report(m: string | null): void; focusGrid(): void }) {
  const [open, setOpen] = useState(false)
  const cell = geo.rectOf({ r1: row, c1: col, r2: row, c2: col })
  if (cell.width <= 0 || cell.height <= 0) return null
  const items = wb.use(Validations).items(info.id)
  const current = String(wb.getInput(sheetId, row, col)).toLowerCase()
  const choose = (item: string | null) => {
    const refused = item === null ? (wb.clearRange(sheetId, { r1: row, c1: col, r2: row, c2: col }), undefined) : wb.setCellInput(sheetId, row, col, item)
    report(refused ?? null)
    setOpen(false)
    focusGrid()
  }
  return (
    <>
      <button className="ys-dv-arrow" aria-label="Open dropdown" aria-haspopup="listbox" aria-expanded={open} disabled={readOnly} style={{ left: cell.left + cell.width - 20, top: cell.top + Math.max(0, (cell.height - 18) / 2) }} onClick={() => setOpen(!open)} />
      {open && (
        <ul className="ys-dv-options" role="listbox" aria-label="Dropdown options" style={{ left: cell.left, top: cell.top + cell.height + 1, minWidth: cell.width }} onKeyDown={(e) => (e.key === 'Escape' && (setOpen(false), focusGrid()), e.stopPropagation())}>
          {items.map((item) => (
            <li key={item} role="option" aria-selected={item.toLowerCase() === current}>
              <button onClick={() => choose(item)}>{item}</button>
            </li>
          ))}
          {items.length === 0 && <li className="ys-dv-none">The list is empty</li>}
          <li role="option" aria-selected={false} className="ys-dv-clear">
            <button onClick={() => choose(null)}>Clear</button>
          </li>
        </ul>
      )}
    </>
  )
}

function ValidationLayer({ wb, sheetId, active, geo, readOnly, report, focusGrid }: { wb: Workbook; sheetId: string; active: { row: number; col: number }; geo: GridGeometry; readOnly: boolean; report(m: string | null): void; focusGrid(): void }) {
  const rules = wb.use(Validations)
  const boxes = []
  let count = 0
  for (const v of rules.list(sheetId)) {
    if (v.rule.kind !== 'checkbox') continue
    for (let row = v.range.r1; row <= v.range.r2 && count < MAX_TARGETS; row++)
      for (let col = v.range.c1; col <= v.range.c2 && count < MAX_TARGETS; col++) {
        if (rules.at(sheetId, row, col)?.id !== v.id) continue
        const cell = geo.rectOf({ r1: row, c1: col, r2: row, c2: col })
        if (cell.width <= 0 || cell.height <= 0) continue
        count++
        const checked = wb.getValue(sheetId, row, col) === true
        boxes.push(
          <button
            key={`${row}:${col}`}
            className="ys-dv-box"
            role="checkbox"
            aria-checked={checked}
            aria-label={`Tick box ${String.fromCharCode(65 + (col % 26))}${row + 1}`}
            disabled={readOnly}
            style={{ left: cell.left + (cell.width - 18) / 2, top: cell.top + (cell.height - 18) / 2 }}
            onClick={() => wb.setCells(sheetId, [{ row, col, value: !checked }])}
          />,
        )
      }
  }
  const here = rules.at(sheetId, active.row, active.col)
  const dropdown = here && (here.rule.kind === 'list' || here.rule.kind === 'range')
  return (
    <>
      {boxes}
      {dropdown && <Dropdown key={`${active.row}:${active.col}`} wb={wb} sheetId={sheetId} row={active.row} col={active.col} info={here} geo={geo} readOnly={readOnly} report={report} focusGrid={focusGrid} />}
    </>
  )
}

/** Data validation: the rules panel, dropdowns, tick boxes, and a mark on cells that break their rule. */
export const validationFeature: UiFeature = {
  id: 'validation',
  toolbar({ state }) {
    const [open, setOpen] = state('validation.open', false)
    return (
      <button aria-label="Data validation" aria-pressed={open} onClick={() => setOpen(!open)} title="Restrict what cells may hold: dropdowns, tick boxes, conditions">
        <Icon name="validation" />
      </button>
    )
  },
  commands({ state }) {
    const [open, setOpen] = state('validation.open', false)
    return [{ menu: 'Data', label: 'Data validation', icon: 'validation', checked: open, run: () => setOpen(!open) }]
  },
  panel({ wb, sheetId, range, readOnly, state }) {
    const [open, setOpen] = state('validation.open', false)
    return open ? <ValidationPanel key={sheetId} wb={wb} sheetId={sheetId} selection={range} readOnly={readOnly} close={() => setOpen(false)} /> : null
  },
  paint(g, view, { wb }) {
    const rules = wb.use(Validations)
    const list = rules.list(view.sheetId)
    if (list.length === 0) return
    const r1 = Math.max(view.rows[0], Math.min(...list.map((v) => v.range.r1)))
    const r2 = Math.min(view.rows[1], Math.max(...list.map((v) => v.range.r2)))
    const c1 = Math.max(view.cols[0], Math.min(...list.map((v) => v.range.c1)))
    const c2 = Math.min(view.cols[1], Math.max(...list.map((v) => v.range.c2)))
    for (let row = r1; row <= r2; row++)
      for (let col = c1; col <= c2; col++) {
        const info = rules.at(view.sheetId, row, col)
        if (!info) continue
        const b = view.rectOf(row, col)
        if (b.w <= 0 || b.h <= 0) continue
        if (info.rule.kind === 'checkbox') {
          const v = wb.getValue(view.sheetId, row, col)
          const x = Math.round(b.x + (b.w - 14) / 2) + 0.5
          const y = Math.round(b.y + (b.h - 14) / 2) + 0.5
          g.lineWidth = 1.5
          g.strokeStyle = v === true ? '#1a73e8' : '#5b6470'
          g.fillStyle = v === true ? '#1a73e8' : '#ffffff'
          g.beginPath()
          g.roundRect(x, y, 13, 13, 2)
          g.fill()
          g.stroke()
          if (v === true) {
            g.strokeStyle = '#ffffff'
            g.lineWidth = 2
            g.beginPath()
            g.moveTo(x + 3, y + 7)
            g.lineTo(x + 5.5, y + 9.5)
            g.lineTo(x + 10, y + 3.5)
            g.stroke()
          }
        } else if ((info.rule.kind === 'list' || info.rule.kind === 'range') && b.w >= 24) {
          // A small arrow says "this cell has a list" even when it is not selected.
          const x = b.x + b.w - 13
          const y = b.y + b.h / 2 - 2
          g.fillStyle = '#5b6470'
          g.beginPath()
          g.moveTo(x, y)
          g.lineTo(x + 8, y)
          g.lineTo(x + 4, y + 5)
          g.closePath()
          g.fill()
        }
        if (rules.isInvalid(view.sheetId, row, col)) {
          g.fillStyle = RED
          g.beginPath()
          g.moveTo(b.x, b.y)
          g.lineTo(b.x + 8, b.y)
          g.lineTo(b.x, b.y + 8)
          g.closePath()
          g.fill()
        }
      }
  },
  layer({ wb, sheetId, active, readOnly, report, focusGrid }, geo) {
    return wb.use(Validations).list(sheetId).length === 0 ? null : <ValidationLayer wb={wb} sheetId={sheetId} active={active} geo={geo} readOnly={readOnly} report={report} focusGrid={focusGrid} />
  },
}
