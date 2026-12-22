import { testCondition, type Condition, type Scalar } from '@xyne-sheets/core'

/**
 * Data validation computation: pure functions that say whether a value is
 * allowed in a cell. No workbook, no DOM.
 */
export type Rule =
  /** One of a fixed list of items, offered as a dropdown. */
  | { kind: 'list'; items: string[] }
  /** One of the values currently in a range, offered as a dropdown. */
  | { kind: 'range'; source: { sheetId: string; range: { r1: number; c1: number; r2: number; c2: number } } | null }
  /** TRUE or FALSE, shown as a tick box. */
  | { kind: 'checkbox' }
  /** Any value that passes a condition. */
  | { kind: 'condition'; condition: Condition }

export const RULE_KINDS = ['list', 'range', 'checkbox', 'condition'] as const

/**
 * Is the value allowed? An empty cell always is. `text` is what the cell
 * displays; `items` are the allowed entries of a dropdown, whatever it reads
 * them from.
 */
export function allowed(rule: Rule, v: Scalar, text: string, items: readonly string[] = []): boolean {
  if (v === null || v === '') return true
  switch (rule.kind) {
    case 'checkbox':
      return typeof v === 'boolean'
    case 'list':
    case 'range': {
      const shown = text.trim().toLowerCase()
      const raw = typeof v === 'string' ? v.trim().toLowerCase() : shown
      return items.some((item) => {
        const i = item.trim().toLowerCase()
        return i === shown || i === raw
      })
    }
    case 'condition':
      return testCondition(v, text, rule.condition)
  }
}

/** Items typed as one line: comma-separated, trimmed, blanks and repeats dropped. */
export function parseItems(text: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of text.split(/[,\n]/)) {
    const item = part.trim()
    if (item === '' || seen.has(item.toLowerCase())) continue
    seen.add(item.toLowerCase())
    out.push(item)
  }
  return out
}

/** What to tell someone whose entry was refused. */
export function explain(rule: Rule, conditionText: (c: Condition) => string, items: readonly string[] = []): string {
  switch (rule.kind) {
    case 'checkbox':
      return 'This cell is a tick box: it takes TRUE or FALSE.'
    case 'list':
    case 'range':
      return items.length ? `Choose one of: ${items.slice(0, 8).join(', ')}${items.length > 8 ? ', …' : ''}.` : 'This cell takes a value from a list that is empty.'
    case 'condition':
      return `The value must pass: ${conditionText(rule.condition)}.`
  }
}
