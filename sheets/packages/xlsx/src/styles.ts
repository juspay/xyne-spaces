import type { BorderEdge, CellStyle } from '@xyne-sheets/core'
import { escapeXml, parseXml, xmlBool, type Attrs } from './xml'

/** Number formats that exist by id alone (ECMA-376 18.8.30); ids 5-8 and 37-44 use the en-US forms. */
export const BUILTIN_NUMFMTS: Record<number, string> = {
  0: 'General',
  1: '0',
  2: '0.00',
  3: '#,##0',
  4: '#,##0.00',
  5: '$#,##0_);($#,##0)',
  6: '$#,##0_);[Red]($#,##0)',
  7: '$#,##0.00_);($#,##0.00)',
  8: '$#,##0.00_);[Red]($#,##0.00)',
  9: '0%',
  10: '0.00%',
  11: '0.00E+00',
  12: '# ?/?',
  13: '# ??/??',
  14: 'm/d/yyyy',
  15: 'd-mmm-yy',
  16: 'd-mmm',
  17: 'mmm-yy',
  18: 'h:mm AM/PM',
  19: 'h:mm:ss AM/PM',
  20: 'h:mm',
  21: 'h:mm:ss',
  22: 'm/d/yyyy h:mm',
  37: '#,##0_);(#,##0)',
  38: '#,##0_);[Red](#,##0)',
  39: '#,##0.00_);(#,##0.00)',
  40: '#,##0.00_);[Red](#,##0.00)',
  41: '_(* #,##0_);_(* (#,##0);_(* "-"_);_(@_)',
  42: '_($* #,##0_);_($* (#,##0);_($* "-"_);_(@_)',
  43: '_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)',
  44: '_($* #,##0.00_);_($* (#,##0.00);_($* "-"??_);_(@_)',
  45: 'mm:ss',
  46: '[h]:mm:ss',
  47: 'mm:ss.0',
  48: '##0.0E+0',
  49: '@',
}

const BUILTIN_BY_CODE = new Map(Object.entries(BUILTIN_NUMFMTS).map(([id, code]) => [code, Number(id)]))

/** The legacy 64-entry palette addressed by `indexed="n"`. 64 and 65 are system fore/background. */
const INDEXED = (
  '000000,FFFFFF,FF0000,00FF00,0000FF,FFFF00,FF00FF,00FFFF,' +
  '000000,FFFFFF,FF0000,00FF00,0000FF,FFFF00,FF00FF,00FFFF,' +
  '800000,008000,000080,808000,800080,008080,C0C0C0,808080,' +
  '9999FF,993366,FFFFCC,CCFFFF,660066,FF8080,0066CC,CCCCFF,' +
  '000080,FF00FF,FFFF00,00FFFF,800080,800000,008080,0000FF,' +
  '00CCFF,CCFFFF,CCFFCC,FFFF99,99CCFF,FF99CC,CC99FF,FFCC99,' +
  '3366FF,33CCCC,99CC00,FFCC00,FF9900,FF6600,666699,969696,' +
  '003366,339966,003300,333300,993300,993366,333399,333333'
).split(',')

/** Office's default theme, used when a workbook has no theme part. Indexed as `theme="n"`. */
const DEFAULT_THEME = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47', '0563C1', '954F72']

/**
 * Read the colour scheme of a theme part, in `theme="n"` index order.
 * The file lists dk1, lt1, dk2, lt2, ...; indexes 0/1 and 2/3 are swapped
 * relative to that (theme 0 is the light background), a quirk every reader
 * has to know.
 */
export function parseTheme(xml: string | undefined): string[] {
  if (!xml) return DEFAULT_THEME
  const order = ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink']
  const found: Record<string, string> = {}
  let inScheme = false
  let slot: string | undefined
  parseXml(xml, {
    open(name, a) {
      if (name === 'clrScheme') inScheme = true
      else if (!inScheme) return
      else if (order.includes(name)) slot = name
      else if (slot && name === 'srgbClr' && a.val) found[slot] = a.val.toUpperCase()
      else if (slot && name === 'sysClr') found[slot] = (a.lastClr ?? (a.val === 'window' ? 'FFFFFF' : '000000')).toUpperCase()
    },
    close(name) {
      if (name === 'clrScheme') inScheme = false
      else if (name === slot) slot = undefined
    },
  })
  const file = order.map((k, i) => found[k] ?? DEFAULT_THEME[[1, 0, 3, 2][i] ?? i]!)
  return [file[1]!, file[0]!, file[3]!, file[2]!, ...file.slice(4)]
}

/** Lighten (tint > 0) or darken (tint < 0) by scaling HSL luminance, as Excel does. */
function applyTint(hex: string, tint: number): string {
  const r = parseInt(hex.slice(0, 2), 16) / 255
  const g = parseInt(hex.slice(2, 4), 16) / 255
  const b = parseInt(hex.slice(4, 6), 16) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  let h = 0
  let s = 0
  let l = (max + min) / 2
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
    h /= 6
  }
  l = tint < 0 ? l * (1 + tint) : l * (1 - tint) + tint
  const hue = (p: number, q: number, t: number) => {
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const out = s === 0 ? [l, l, l] : [hue(p, q, h + 1 / 3), hue(p, q, h), hue(p, q, h - 1 / 3)]
  return out.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('').toUpperCase()
}

/** Resolve a CT_Color element's attributes to "#RRGGBB", or undefined for automatic. */
export function resolveColor(a: Attrs, theme: string[]): string | undefined {
  let hex: string | undefined
  if (a.rgb && /^[0-9a-fA-F]{6,8}$/.test(a.rgb)) hex = a.rgb.slice(-6).toUpperCase()
  else if (a.theme !== undefined) hex = theme[parseInt(a.theme, 10)]
  else if (a.indexed !== undefined) hex = INDEXED[parseInt(a.indexed, 10)]
  if (!hex) return undefined
  const tint = a.tint === undefined ? 0 : parseFloat(a.tint)
  return '#' + (tint ? applyTint(hex, tint) : hex)
}

const BORDER_STYLES: Record<string, BorderEdge['style']> = {
  thin: 'thin',
  hair: 'thin',
  medium: 'medium',
  thick: 'thick',
  dashed: 'dashed',
  mediumDashed: 'dashed',
  dashDot: 'dashed',
  mediumDashDot: 'dashed',
  dashDotDot: 'dashed',
  mediumDashDotDot: 'dashed',
  slantDashDot: 'dashed',
  dotted: 'dotted',
  double: 'double',
}

type Edges = Pick<CellStyle, 'borderTop' | 'borderRight' | 'borderBottom' | 'borderLeft'>
const EDGE_KEYS = { top: 'borderTop', right: 'borderRight', bottom: 'borderBottom', left: 'borderLeft', start: 'borderLeft', end: 'borderRight' } as const

/** Parse styles.xml into one CellStyle per cellXfs entry (the index cells use in `s="n"`). */
export function parseStyles(xml: string | undefined, theme: string[]): CellStyle[] {
  if (!xml) return []
  const numFmts = new Map<number, string>()
  const fonts: CellStyle[] = []
  const fills: (string | undefined)[] = []
  const borders: Edges[] = []
  const xfs: CellStyle[] = []
  const pendingXfs: { a: Attrs; align?: Attrs }[] = []

  const stack: string[] = []
  let font: CellStyle | undefined
  let fillSolid = false
  let fill: string | undefined
  let border: Edges | undefined
  let edge: { key: keyof Edges; style: BorderEdge['style'] } | undefined
  let xf: { a: Attrs; align?: Attrs } | undefined

  parseXml(xml, {
    open(name, a) {
      const parent = stack[stack.length - 1]
      stack.push(name)
      if (name === 'numFmt' && parent === 'numFmts') {
        if (a.numFmtId !== undefined && a.formatCode !== undefined) numFmts.set(parseInt(a.numFmtId, 10), a.formatCode)
      } else if (name === 'font' && parent === 'fonts') font = {}
      else if (font) {
        const on = xmlBool(a.val, true)
        if (name === 'b' && on) font.bold = true
        else if (name === 'i' && on) font.italic = true
        else if (name === 'strike' && on) font.strike = true
        else if (name === 'u' && a.val !== 'none') font.underline = true
        else if (name === 'sz' && a.val) font.fontSize = parseFloat(a.val)
        else if (name === 'name' && a.val) font.fontFamily = a.val
        else if (name === 'color') {
          const c = resolveColor(a, theme)
          if (c) font.color = c
        }
      } else if (name === 'fill' && parent === 'fills') {
        fill = undefined
        fillSolid = false
      } else if (name === 'patternFill' && parent === 'fill') fillSolid = a.patternType === 'solid'
      else if (name === 'fgColor' && parent === 'patternFill' && fillSolid) fill = resolveColor(a, theme)
      else if (name === 'border' && parent === 'borders') border = {}
      else if (border && parent === 'border') {
        const key = EDGE_KEYS[name as keyof typeof EDGE_KEYS]
        const style = a.style ? BORDER_STYLES[a.style] : undefined
        edge = key && style ? { key, style } : undefined
        if (edge) border[edge.key] = { style: edge.style }
      } else if (border && edge && name === 'color') {
        const c = resolveColor(a, theme)
        if (c) border[edge.key] = { style: edge.style, color: c }
      } else if (name === 'xf' && parent === 'cellXfs') {
        xf = { a }
        pendingXfs.push(xf)
      } else if (name === 'alignment' && xf) xf.align = a
    },
    close(name) {
      stack.pop()
      if (name === 'font' && font && stack[stack.length - 1] === 'fonts') {
        fonts.push(font)
        font = undefined
      } else if (name === 'fill' && stack[stack.length - 1] === 'fills') fills.push(fill)
      else if (name === 'border' && border && stack[stack.length - 1] === 'borders') {
        borders.push(border)
        border = undefined
      } else if (name === 'xf') xf = undefined
      else if (edge && EDGE_KEYS[name as keyof typeof EDGE_KEYS]) edge = undefined
    },
  })

  // Font 0 is the workbook's default face; its size, family and colour are not "formatting".
  const base = fonts[0] ?? {}
  for (const { a, align } of pendingXfs) {
    const s: CellStyle = {}
    const f = fonts[parseInt(a.fontId ?? '0', 10)]
    if (f) {
      if (f.bold) s.bold = true
      if (f.italic) s.italic = true
      if (f.underline) s.underline = true
      if (f.strike) s.strike = true
      if (f.fontSize !== undefined && f.fontSize !== base.fontSize) s.fontSize = f.fontSize
      if (f.fontFamily !== undefined && f.fontFamily !== base.fontFamily) s.fontFamily = f.fontFamily
      if (f.color !== undefined && f.color !== base.color) s.color = f.color
    }
    const fillColor = fills[parseInt(a.fillId ?? '0', 10)]
    if (fillColor) s.fill = fillColor
    Object.assign(s, borders[parseInt(a.borderId ?? '0', 10)])
    const fmtId = parseInt(a.numFmtId ?? '0', 10)
    const code = numFmts.get(fmtId) ?? BUILTIN_NUMFMTS[fmtId]
    if (code && code.toLowerCase() !== 'general') s.numFmt = code
    if (align) {
      const h = align.horizontal
      if (h === 'left' || h === 'center' || h === 'right') s.align = h
      else if (h === 'centerContinuous') s.align = 'center'
      const v = align.vertical
      if (v === 'top' || v === 'bottom') s.valign = v
      else if (v === 'center') s.valign = 'middle'
      if (xmlBool(align.wrapText)) s.wrap = true
    }
    xfs.push(s)
  }
  return xfs
}

// ---------- writing ----------

const argb = (hex: string): string => {
  const h = hex.replace('#', '').toUpperCase()
  const six = /^[0-9A-F]{6}$/.test(h) ? h : /^[0-9A-F]{3}$/.test(h) ? [...h].map((c) => c + c).join('') : '000000'
  return 'FF' + six
}

/** Interns XML fragments so identical fonts, fills and borders are written once. */
class Table {
  readonly items: string[] = []
  private ids = new Map<string, number>()
  add(xml: string): number {
    let id = this.ids.get(xml)
    if (id === undefined) {
      id = this.items.length
      this.items.push(xml)
      this.ids.set(xml, id)
    }
    return id
  }
  render(tag: string): string {
    return `<${tag} count="${this.items.length}">${this.items.join('')}</${tag}>`
  }
}

function fontXml(s: CellStyle): string {
  // Child order follows what Excel itself writes; some consumers are strict about it.
  return (
    '<font>' +
    (s.bold ? '<b/>' : '') +
    (s.italic ? '<i/>' : '') +
    (s.strike ? '<strike/>' : '') +
    (s.underline ? '<u/>' : '') +
    `<sz val="${s.fontSize ?? 11}"/>` +
    (s.color ? `<color rgb="${argb(s.color)}"/>` : '<color theme="1"/>') +
    `<name val="${escapeXml(s.fontFamily ?? 'Calibri')}"/>` +
    '<family val="2"/>' +
    (s.fontFamily ? '' : '<scheme val="minor"/>') +
    '</font>'
  )
}

function borderXml(s: CellStyle): string {
  const edge = (tag: string, e: BorderEdge | undefined) =>
    e ? `<${tag} style="${e.style}">${e.color ? `<color rgb="${argb(e.color)}"/>` : '<color auto="1"/>'}</${tag}>` : `<${tag}/>`
  return `<border>${edge('left', s.borderLeft)}${edge('right', s.borderRight)}${edge('top', s.borderTop)}${edge('bottom', s.borderBottom)}<diagonal/></border>`
}

/**
 * Build styles.xml for a style table.
 * Returns the part and, for each input style, the cellXfs index cells should use.
 */
export function buildStyles(styles: readonly CellStyle[]): { xml: string; xfIds: number[] } {
  const fonts = new Table()
  const fills = new Table()
  const borders = new Table()
  const xfs = new Table()
  const customFmts = new Map<string, number>()

  fonts.add(fontXml({}))
  fills.add('<fill><patternFill patternType="none"/></fill>')
  fills.add('<fill><patternFill patternType="gray125"/></fill>') // both are mandatory, in this order
  borders.add(borderXml({}))
  xfs.add('<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>')

  const xfIds = styles.map((s) => {
    const fontId = fonts.add(fontXml(s))
    const fillId = s.fill ? fills.add(`<fill><patternFill patternType="solid"><fgColor rgb="${argb(s.fill)}"/><bgColor indexed="64"/></patternFill></fill>`) : 0
    const borderId = borders.add(borderXml(s))
    let numFmtId = 0
    if (s.numFmt && s.numFmt.toLowerCase() !== 'general') {
      numFmtId = BUILTIN_BY_CODE.get(s.numFmt) ?? customFmts.get(s.numFmt) ?? -1
      if (numFmtId < 0) {
        numFmtId = 164 + customFmts.size
        customFmts.set(s.numFmt, numFmtId)
      }
    }
    const hasAlign = s.align !== undefined || s.valign !== undefined || s.wrap
    const alignment = hasAlign
      ? '<alignment' +
        (s.align ? ` horizontal="${s.align}"` : '') +
        (s.valign ? ` vertical="${s.valign === 'middle' ? 'center' : s.valign}"` : '') +
        (s.wrap ? ' wrapText="1"' : '') +
        '/>'
      : ''
    return xfs.add(
      `<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0"` +
        (numFmtId ? ' applyNumberFormat="1"' : '') +
        (fontId ? ' applyFont="1"' : '') +
        (fillId ? ' applyFill="1"' : '') +
        (borderId ? ' applyBorder="1"' : '') +
        (hasAlign ? ` applyAlignment="1">${alignment}</xf>` : '/>'),
    )
  })

  const numFmts = customFmts.size
    ? `<numFmts count="${customFmts.size}">${[...customFmts].map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${escapeXml(code)}"/>`).join('')}</numFmts>`
    : ''
  const xml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    numFmts +
    fonts.render('fonts') +
    fills.render('fills') +
    borders.render('borders') +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    xfs.render('cellXfs') +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    '</styleSheet>'
  return { xml, xfIds }
}
