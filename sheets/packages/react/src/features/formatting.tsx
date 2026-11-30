import type { CellStyle } from '@ysheet/core'
import { Formatting, type StylePatch } from '@ysheet/model'
import type { FeatureContext, UiFeature } from '../feature'

const NUMBER_FORMATS: [label: string, code: string][] = [
  ['Automatic', ''],
  ['Number', '#,##0.00'],
  ['Percent', '0.00%'],
  ['Currency', '$#,##0.00'],
  ['Scientific', '0.00E+00'],
  ['Date', 'yyyy-mm-dd'],
  ['Date time', 'yyyy-mm-dd hh:mm'],
  ['Time', 'hh:mm:ss'],
  ['Plain text', '@'],
]

type Toggle = 'bold' | 'italic' | 'underline' | 'strike' | 'wrap'

function tools(ctx: FeatureContext) {
  const fmt = ctx.wb.use(Formatting)
  const style: CellStyle = fmt.getStyle(ctx.sheetId, ctx.active.row, ctx.active.col) ?? {}
  const apply = (patch: StylePatch) => {
    if (ctx.readOnly) return
    fmt.setStyle(ctx.sheetId, ctx.range, patch)
    ctx.focusGrid()
  }
  return { fmt, style, apply, toggle: (prop: Toggle) => apply({ [prop]: !style[prop] }) }
}

/** Number formats, font styles, colours and alignment. */
export const formattingFeature: UiFeature = {
  id: 'formatting',
  toolbar(ctx) {
    const { fmt, style, apply, toggle } = tools(ctx)
    const off = ctx.readOnly
    const activeFmt = style.numFmt ?? ''
    const known = NUMBER_FORMATS.some(([, c]) => c === activeFmt)
    return (
      <>
        <select aria-label="Number format" title="Number format" disabled={off} value={known ? activeFmt : '__custom'} onChange={(e) => apply({ numFmt: e.target.value || null })}>
          {NUMBER_FORMATS.map(([label, code]) => (
            <option key={label} value={code}>
              {label}
            </option>
          ))}
          {!known && <option value="__custom">{activeFmt}</option>}
        </select>
        <span className="ys-sep" />
        <button title="Bold (Ctrl+B)" aria-label="Bold" aria-pressed={!!style.bold} disabled={off} onClick={() => toggle('bold')} style={{ fontWeight: 700 }}>
          B
        </button>
        <button title="Italic (Ctrl+I)" aria-label="Italic" aria-pressed={!!style.italic} disabled={off} onClick={() => toggle('italic')} style={{ fontStyle: 'italic' }}>
          I
        </button>
        <button title="Underline (Ctrl+U)" aria-label="Underline" aria-pressed={!!style.underline} disabled={off} onClick={() => toggle('underline')} style={{ textDecoration: 'underline' }}>
          U
        </button>
        <button title="Strikethrough" aria-label="Strikethrough" aria-pressed={!!style.strike} disabled={off} onClick={() => toggle('strike')} style={{ textDecoration: 'line-through' }}>
          S
        </button>
        <label className="ys-color" title="Text colour">
          <span style={{ borderBottomColor: style.color ?? '#1f2328' }}>A</span>
          <input type="color" aria-label="Text colour" disabled={off} value={style.color ?? '#1f2328'} onChange={(e) => apply({ color: e.target.value })} />
        </label>
        <label className="ys-color" title="Fill colour">
          <span className="ys-swatch" style={{ background: style.fill ?? '#ffffff' }} />
          <input type="color" aria-label="Fill colour" disabled={off} value={style.fill ?? '#ffffff'} onChange={(e) => apply({ fill: e.target.value })} />
        </label>
        <button title="Clear formatting" aria-label="Clear formatting" disabled={off} onClick={() => (fmt.clear(ctx.sheetId, ctx.range), ctx.focusGrid())}>
          ⌫
        </button>
        <span className="ys-sep" />
        {(['left', 'center', 'right'] as const).map((a) => (
          <button key={a} title={`Align ${a}`} aria-label={`Align ${a}`} aria-pressed={style.align === a} disabled={off} onClick={() => apply({ align: style.align === a ? null : a })}>
            <AlignIcon align={a} />
          </button>
        ))}
        <button title="Wrap text" aria-label="Wrap text" aria-pressed={!!style.wrap} disabled={off} onClick={() => toggle('wrap')}>
          ↵
        </button>
      </>
    )
  },
  menu: (ctx) => (ctx.readOnly ? [] : [{ label: 'Clear formatting', run: () => ctx.wb.use(Formatting).clear(ctx.sheetId, ctx.range) }]),
  shortcut(key, _shift, ctx) {
    const prop = key === 'b' ? 'bold' : key === 'i' ? 'italic' : key === 'u' ? 'underline' : null
    if (!prop || ctx.readOnly) return false
    tools(ctx).toggle(prop)
    return true
  },
}

function AlignIcon({ align }: { align: 'left' | 'center' | 'right' }) {
  const widths = [12, 8, 12, 6]
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      {widths.map((w, i) => (
        <rect key={i} x={align === 'left' ? 1 : align === 'right' ? 13 - w : (14 - w) / 2} y={2 + i * 3} width={w} height={1.4} fill="currentColor" />
      ))}
    </svg>
  )
}
