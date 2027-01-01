import type { CellStyle } from '@xyne-sheets/core'
import { Formatting, type BorderChoice, type StylePatch } from '@xyne-sheets/model'
import type { FeatureContext, UiFeature } from '../feature'
import { Icon } from '../icons'

export const NUMBER_FORMATS: [label: string, code: string][] = [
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

export const FONT_SIZES = [8, 9, 10, 11, 12, 14, 18, 24, 36]
export const BORDERS: [BorderChoice, string][] = [
  ['all', 'All borders'],
  ['outer', 'Outer borders'],
  ['inner', 'Inner borders'],
  ['top', 'Top border'],
  ['bottom', 'Bottom border'],
  ['left', 'Left border'],
  ['right', 'Right border'],
  ['none', 'No borders'],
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
        <select aria-label="Font size" title="Font size" disabled={off} value={style.fontSize ?? 10} onChange={(e) => apply({ fontSize: +e.target.value === 10 ? null : +e.target.value })}>
          {(FONT_SIZES.includes(style.fontSize ?? 10) ? FONT_SIZES : [...FONT_SIZES, style.fontSize!].sort((a, b) => a - b)).map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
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
          <Icon name="clear" />
        </button>
        <span className="ys-sep" />
        {(['left', 'center', 'right'] as const).map((a) => (
          <button key={a} title={`Align ${a}`} aria-label={`Align ${a}`} aria-pressed={style.align === a} disabled={off} onClick={() => apply({ align: style.align === a ? null : a })}>
            <AlignIcon align={a} />
          </button>
        ))}
        {(['top', 'middle', 'bottom'] as const).map((a) => (
          <button key={a} title={`Align ${a}`} aria-label={`Align ${a}`} aria-pressed={style.valign === a} disabled={off} onClick={() => apply({ valign: style.valign === a ? null : a })}>
            <VAlignIcon align={a} />
          </button>
        ))}
        <button title="Wrap text" aria-label="Wrap text" aria-pressed={!!style.wrap} disabled={off} onClick={() => toggle('wrap')}>
          <Icon name="wrap" />
        </button>
        <label className="ys-pick" title="Borders">
          <Icon name="borders" />
        <select
          aria-label="Borders"
          title="Borders"
          disabled={off}
          value=""
          onChange={(e) => {
            if (e.target.value) (fmt.setBorders(ctx.sheetId, ctx.range, e.target.value as BorderChoice), ctx.focusGrid())
          }}
        >
          <option value="">Borders</option>
          {BORDERS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        </label>
        <span className="ys-sep" />
      </>
    )
  },
  commands(ctx) {
    const { fmt, style, apply, toggle } = tools(ctx)
    const disabled = ctx.readOnly
    return [
      { menu: 'Format', label: 'Bold', hint: 'Ctrl+B', checked: !!style.bold, disabled, run: () => toggle('bold') },
      { menu: 'Format', label: 'Italic', hint: 'Ctrl+I', checked: !!style.italic, disabled, run: () => toggle('italic') },
      { menu: 'Format', label: 'Underline', hint: 'Ctrl+U', checked: !!style.underline, disabled, run: () => toggle('underline') },
      { menu: 'Format', label: 'Strikethrough', checked: !!style.strike, disabled, run: () => toggle('strike') },
      { menu: 'Format', label: 'Wrap text', checked: !!style.wrap, disabled, run: () => toggle('wrap') },
      ...(['left', 'center', 'right'] as const).map((a) => ({ menu: 'Format', label: `Align ${a}`, checked: style.align === a, disabled, run: () => apply({ align: style.align === a ? null : a }) })),
      { menu: 'Format', label: 'Clear formatting', disabled, run: () => fmt.clear(ctx.sheetId, ctx.range) },
    ]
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

function VAlignIcon({ align }: { align: 'top' | 'middle' | 'bottom' }) {
  const y = align === 'top' ? 3 : align === 'middle' ? 6 : 9
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
      <path d={align === 'top' ? 'M2 2h12' : align === 'bottom' ? 'M2 14h12' : 'M2 8h2M12 8h2'} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <rect x="5" y={y} width="6" height="4" rx="1" fill="currentColor" />
    </svg>
  )
}
