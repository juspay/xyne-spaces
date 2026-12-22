import { useState } from 'react'
import { CONDITION_NAMES, CONDITION_OPS, conditionOperands, formatA1Range, parseA1Range, type Condition, type ConditionOp, type RangePos } from '@xyne-sheets/core'
import type { Workbook } from '@xyne-sheets/model'
import { type UiFeature, Icon } from '@xyne-sheets/react'
import { describeRule, type Rule, type RuleStyle } from './index'
import { ConditionalFormats, type RuleInfo } from './model'
import './condfmt.css'

type Kind = ConditionOp | 'formula' | 'scale' | 'duplicate' | 'top' | 'bottom'
const EXTRA_KINDS: [Kind, string][] = [
  ['formula', 'Custom formula is'],
  ['duplicate', 'Is a duplicate'],
  ['top', 'Top N values'],
  ['bottom', 'Bottom N values'],
  ['scale', 'Colour scale'],
]

interface Draft {
  range: string
  kind: Kind
  a: string
  b: string
  fill: string
  color: string
  bold: boolean
  min: string
  max: string
}

const describe = (rule: Rule) =>
  describeRule(rule, (c: Condition) => {
    const n = conditionOperands(c.op)
    return `${CONDITION_NAMES[c.op]}${n > 0 ? ` ${c.a ?? ''}` : ''}${n > 1 ? ` and ${c.b ?? ''}` : ''}`
  })

function toDraft(range: RangePos, rule?: Rule): Draft {
  const style: RuleStyle = rule && 'style' in rule ? rule.style : { fill: '#b7e1cd' }
  const base: Draft = { range: formatA1Range(range), kind: 'gt', a: '', b: '', fill: style.fill ?? '#ffffff', color: style.color ?? '#1f2328', bold: style.bold === true, min: '#ffffff', max: '#57bb8a' }
  if (!rule) return base
  switch (rule.kind) {
    case 'cell':
      return { ...base, kind: rule.condition.op, a: rule.condition.a ?? '', b: rule.condition.b ?? '' }
    case 'formula':
      return { ...base, kind: 'formula', a: `=${rule.formula}` }
    case 'scale':
      return { ...base, kind: 'scale', min: rule.min, max: rule.max }
    case 'duplicate':
      return { ...base, kind: 'duplicate' }
    case 'top':
      return { ...base, kind: rule.bottom ? 'bottom' : 'top', a: String(rule.n) }
  }
}

function toRule(d: Draft): Rule | string {
  const style: RuleStyle = { ...(d.fill.toLowerCase() !== '#ffffff' ? { fill: d.fill } : {}), ...(d.color.toLowerCase() !== '#1f2328' ? { color: d.color } : {}), ...(d.bold ? { bold: true } : {}) }
  if (d.kind === 'scale') return { kind: 'scale', min: d.min, max: d.max }
  if (Object.keys(style).length === 0) return 'Choose a fill colour, a text colour or bold for the rule to apply.'
  if (d.kind === 'duplicate') return { kind: 'duplicate', style }
  if (d.kind === 'top' || d.kind === 'bottom') {
    const n = Math.floor(Number(d.a))
    return n >= 1 ? { kind: 'top', n, ...(d.kind === 'bottom' ? { bottom: true } : {}), style } : 'Enter how many values to highlight.'
  }
  if (d.kind === 'formula') {
    const formula = d.a.trim().replace(/^=/, '')
    return formula ? { kind: 'formula', formula, style } : 'Enter a formula, for example =B2>10.'
  }
  const n = conditionOperands(d.kind)
  if ((n > 0 && d.a.trim() === '') || (n > 1 && d.b.trim() === '')) return 'Enter a value for the condition.'
  return { kind: 'cell', condition: { op: d.kind, ...(n > 0 ? { a: d.a } : {}), ...(n > 1 ? { b: d.b } : {}) }, style }
}

function Swatch({ rule }: { rule: Rule }) {
  if (rule.kind === 'scale') return <span className="ys-cf-swatch" style={{ background: `linear-gradient(90deg, ${rule.min}, ${rule.mid ?? rule.max}, ${rule.max})` }} />
  return (
    <span className="ys-cf-swatch" style={{ background: rule.style.fill ?? '#fff', color: rule.style.color ?? '#1f2328', fontWeight: rule.style.bold ? 700 : 400 }}>
      Aa
    </span>
  )
}

function RulesPanel({ wb, sheetId, selection, readOnly, close }: { wb: Workbook; sheetId: string; selection: RangePos; readOnly: boolean; close(): void }) {
  const rules = wb.use(ConditionalFormats)
  const list = rules.list(sheetId)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const d = draft ?? toDraft(selection)
  const set = (patch: Partial<Draft>) => (setDraft({ ...d, ...patch }), setProblem(null))
  const edit = (r: RuleInfo) => (setEditing(r.id), setDraft(toDraft(r.range, r.rule)), setProblem(null))
  const reset = () => (setEditing(null), setDraft(null), setProblem(null))
  const save = () => {
    const range = parseA1Range(d.range.trim())
    if (!range) return setProblem('Enter the range the rule applies to, for example B2:B20.')
    const rule = toRule(d)
    if (typeof rule === 'string') return setProblem(rule)
    if (editing && list.some((r) => r.id === editing)) rules.update(editing, { range, rule })
    else rules.add(sheetId, range, rule)
    reset()
  }
  const operands = d.kind === 'formula' || d.kind === 'top' || d.kind === 'bottom' ? 1 : d.kind === 'scale' || d.kind === 'duplicate' ? 0 : conditionOperands(d.kind)

  return (
    <aside className="ys-cf" aria-label="Conditional formatting">
      <header>
        <strong>Conditional formatting</strong>
        <button className="ys-cf-close" aria-label="Close conditional formatting" onClick={close}>
          ×
        </button>
      </header>
      <ul className="ys-cf-list" aria-label="Rules">
        {list.map((r, i) => (
          <li key={r.id} className={editing === r.id ? 'ys-cf-current' : undefined}>
            <Swatch rule={r.rule} />
            <button className="ys-cf-rule" disabled={readOnly} onClick={() => edit(r)} title="Edit this rule">
              <span>{describe(r.rule)}</span>
              <small>{formatA1Range(r.range)}</small>
            </button>
            {!readOnly && (
              <>
                <button aria-label={`Move rule ${i + 1} up`} disabled={i === 0} onClick={() => rules.move(r.id, -1)}>
                  ↑
                </button>
                <button aria-label={`Move rule ${i + 1} down`} disabled={i === list.length - 1} onClick={() => rules.move(r.id, 1)}>
                  ↓
                </button>
                <button aria-label={`Delete rule ${i + 1}`} onClick={() => (rules.remove(r.id), editing === r.id && reset())}>
                  ×
                </button>
              </>
            )}
          </li>
        ))}
        {list.length === 0 && <li className="ys-cf-none">No rules on this sheet yet.</li>}
      </ul>
      {!readOnly && (
        <form
          className="ys-cf-form"
          aria-label={editing ? 'Edit rule' : 'New rule'}
          onSubmit={(e) => (e.preventDefault(), save())}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <h4>{editing ? 'Edit rule' : 'New rule'}</h4>
          <label>
            Apply to range
            <input aria-label="Apply to range" spellCheck={false} value={d.range} onChange={(e) => set({ range: e.target.value })} />
          </label>
          <label>
            Format cells if
            <select aria-label="Format cells if" value={d.kind} onChange={(e) => set({ kind: e.target.value as Kind })}>
              {CONDITION_OPS.map((op) => (
                <option key={op} value={op}>
                  {CONDITION_NAMES[op]}
                </option>
              ))}
              {EXTRA_KINDS.map(([k, name]) => (
                <option key={k} value={k}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {operands > 0 && (
            <div className="ys-cf-row">
              <input aria-label="Rule value" placeholder={d.kind === 'formula' ? '=B2>10' : d.kind === 'top' || d.kind === 'bottom' ? 'How many' : 'Value'} spellCheck={false} value={d.a} onChange={(e) => set({ a: e.target.value })} />
              {operands > 1 && <input aria-label="Rule second value" placeholder="and" value={d.b} onChange={(e) => set({ b: e.target.value })} />}
            </div>
          )}
          {d.kind === 'scale' ? (
            <div className="ys-cf-row">
              <label className="ys-cf-color">
                Lowest
                <input type="color" aria-label="Lowest colour" value={d.min} onChange={(e) => set({ min: e.target.value })} />
              </label>
              <label className="ys-cf-color">
                Highest
                <input type="color" aria-label="Highest colour" value={d.max} onChange={(e) => set({ max: e.target.value })} />
              </label>
            </div>
          ) : (
            <div className="ys-cf-row">
              <label className="ys-cf-color">
                Fill
                <input type="color" aria-label="Rule fill colour" value={d.fill} onChange={(e) => set({ fill: e.target.value })} />
              </label>
              <label className="ys-cf-color">
                Text
                <input type="color" aria-label="Rule text colour" value={d.color} onChange={(e) => set({ color: e.target.value })} />
              </label>
              <label className="ys-cf-check">
                <input type="checkbox" checked={d.bold} onChange={(e) => set({ bold: e.target.checked })} />
                Bold
              </label>
            </div>
          )}
          {problem && (
            <p className="ys-cf-problem" role="alert">
              {problem}
            </p>
          )}
          <div className="ys-cf-row">
            <button type="submit" className="ys-cf-primary">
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

/** Conditional formatting: a toolbar button that opens the rules panel for the sheet. */
export const condfmtFeature: UiFeature = {
  id: 'condfmt',
  toolbar({ state }) {
    const [open, setOpen] = state('condfmt.open', false)
    return (
      <button aria-label="Conditional formatting" aria-pressed={open} onClick={() => setOpen(!open)} title="Format cells by rules">
        <Icon name="rules" />
      </button>
    )
  },
  commands({ state }) {
    const [open, setOpen] = state('condfmt.open', false)
    return [{ menu: 'Format', label: 'Conditional formatting', icon: 'rules', checked: open, run: () => setOpen(!open) }]
  },
  panel({ wb, sheetId, range, readOnly, state }) {
    const [open, setOpen] = state('condfmt.open', false)
    return open ? <RulesPanel key={sheetId} wb={wb} sheetId={sheetId} selection={range} readOnly={readOnly} close={() => setOpen(false)} /> : null
  },
}
