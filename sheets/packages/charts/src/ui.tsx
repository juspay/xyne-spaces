import { useRef, useState, type ReactNode } from 'react'
import { formatA1Range } from '@xyne-sheets/core'
import type { Workbook } from '@xyne-sheets/model'
import { type GridGeometry, type UiFeature, type FeatureContext, Icon } from '@xyne-sheets/react'
import { CHART_TYPES, extent, niceScale, shortNumber, type ChartData, type ChartType, type Scale } from './index'
import { Charts, type ChartInfo } from './model'
import './charts.css'

const COLORS = ['#1a73e8', '#e8710a', '#188038', '#d93025', '#9334e6', '#12a4af', '#f9ab00', '#5f6368']
const TYPE_NAMES: Record<ChartType, string> = { column: 'Column', bar: 'Bar', line: 'Line', area: 'Area', pie: 'Pie', scatter: 'Scatter' }
const color = (i: number) => COLORS[i % COLORS.length]!
const clipText = (s: string, max: number) => (s.length > max ? `${s.slice(0, Math.max(1, max - 1))}…` : s)

/** One chart as SVG. Pure: the same data and size always draw the same picture. */
export function ChartSvg({ data, type, title, stacked, width, height }: { data: ChartData | null; type: ChartType; title: string; stacked: boolean; width: number; height: number }) {
  const message = (text: string) => (
    <svg className="ys-chart-svg" width={width} height={height} role="img" aria-label={title || text}>
      <text className="ys-chart-empty" x={width / 2} y={height / 2} textAnchor="middle">
        {text}
      </text>
    </svg>
  )
  if (!data) return message('The data for this chart was deleted')
  const plotted = type === 'pie' ? data.series.slice(0, 1) : data.series
  if (plotted.length === 0 || !plotted.some((s) => s.values.some((v) => v !== null))) return message('No numbers to plot')

  const n = data.categories.length
  const legendItems = type === 'pie' ? data.categories.map((name, i) => ({ name, i })) : plotted.length > 1 ? plotted.map((s, i) => ({ name: s.name, i })) : []
  const top = title ? 30 : 10
  const legendH = legendItems.length ? 22 : 0
  const horizontal = type === 'bar'
  const left = type === 'pie' ? 10 : horizontal ? 84 : 46
  const bottom = (type === 'pie' ? 8 : 24) + legendH
  const pw = Math.max(10, width - left - 14)
  const ph = Math.max(10, height - top - bottom)
  const body: ReactNode[] = []

  if (type === 'pie') {
    const values = plotted[0]!.values.map((v) => (v !== null && v > 0 ? v : 0))
    const total = values.reduce((a, b) => a + b, 0)
    const cx = left + pw / 2
    const cy = top + ph / 2
    const r = Math.max(4, Math.min(pw, ph) / 2 - 2)
    let angle = -Math.PI / 2
    values.forEach((v, i) => {
      if (v <= 0 || total <= 0) return
      const sweep = (v / total) * Math.PI * 2
      const a2 = angle + sweep
      const p = (a: number) => `${cx + r * Math.cos(a)},${cy + r * Math.sin(a)}`
      // A full circle cannot be drawn as one arc.
      const d = sweep >= Math.PI * 2 - 1e-9 ? `M${cx - r},${cy}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0` : `M${cx},${cy}L${p(angle)}A${r},${r} 0 ${sweep > Math.PI ? 1 : 0},1 ${p(a2)}Z`
      body.push(
        <path key={i} className="ys-chart-slice" data-index={i} d={d} fill={color(i)}>
          <title>{`${data.categories[i]}: ${shortNumber(v)} (${((v / total) * 100).toFixed(1)}%)`}</title>
        </path>,
      )
      angle = a2
    })
  } else {
    // Scatter reads its x from the label column when there is one, else from the first series.
    const scatterX = type === 'scatter' ? (plotted.length > 1 ? plotted[0]!.values : data.categories.map((c) => (c.trim() !== '' && isFinite(Number(c)) ? Number(c) : null))) : null
    const ys = type === 'scatter' && plotted.length > 1 ? plotted.slice(1) : plotted
    const stack = stacked && (type === 'column' || type === 'bar' || type === 'area')
    let lo: number
    let hi: number
    if (stack) {
      lo = 0
      hi = 0
      for (let i = 0; i < n; i++) {
        let pos = 0
        let neg = 0
        for (const s of ys) {
          const v = s.values[i] ?? 0
          if (v >= 0) pos += v
          else neg += v
        }
        lo = Math.min(lo, neg)
        hi = Math.max(hi, pos)
      }
    } else [lo, hi] = extent(ys)
    const scale: Scale = niceScale(lo, hi, type !== 'scatter' && type !== 'line')
    const span = scale.max - scale.min || 1
    // Value axis: vertical for everything except horizontal bars.
    const V = (v: number) => (horizontal ? left + ((v - scale.min) / span) * pw : top + ph - ((v - scale.min) / span) * ph)

    for (const t of scale.ticks) {
      const p = V(t)
      body.push(
        horizontal ? <line key={`g${t}`} className="ys-chart-grid" x1={p} y1={top} x2={p} y2={top + ph} /> : <line key={`g${t}`} className="ys-chart-grid" x1={left} y1={p} x2={left + pw} y2={p} />,
        horizontal ? (
          <text key={`t${t}`} className="ys-chart-tick" x={p} y={top + ph + 15} textAnchor="middle">
            {shortNumber(t)}
          </text>
        ) : (
          <text key={`t${t}`} className="ys-chart-tick" x={left - 6} y={p + 4} textAnchor="end">
            {shortNumber(t)}
          </text>
        ),
      )
    }

    if (type === 'scatter') {
      const xs = scatterX!
      const [xlo, xhi] = extent([{ name: '', values: xs }])
      const xScale = niceScale(xlo, xhi, false)
      const X = (v: number) => left + ((v - xScale.min) / (xScale.max - xScale.min || 1)) * pw
      for (const t of xScale.ticks)
        body.push(
          <text key={`x${t}`} className="ys-chart-tick" x={X(t)} y={top + ph + 15} textAnchor="middle">
            {shortNumber(t)}
          </text>,
        )
      ys.forEach((s, si) =>
        s.values.forEach((v, i) => {
          const x = xs[i]
          if (v === null || x === null || x === undefined) return
          body.push(
            <circle key={`${si}:${i}`} className="ys-chart-point" data-series={si} data-index={i} cx={X(x)} cy={V(v)} r={3.5} fill={color(si)}>
              <title>{`${s.name}: (${shortNumber(x)}, ${shortNumber(v)})`}</title>
            </circle>,
          )
        }),
      )
    } else {
      const band = (horizontal ? ph : pw) / Math.max(1, n)
      const C = (i: number) => (horizontal ? top : left) + band * i
      // Category labels: show as many as fit.
      const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor((horizontal ? ph : pw) / (horizontal ? 16 : 56)))))
      data.categories.forEach((name, i) => {
        if (i % every !== 0) return
        body.push(
          horizontal ? (
            <text key={`c${i}`} className="ys-chart-tick" x={left - 6} y={C(i) + band / 2 + 4} textAnchor="end">
              {clipText(name, 11)}
            </text>
          ) : (
            <text key={`c${i}`} className="ys-chart-tick" x={C(i) + band / 2} y={top + ph + 15} textAnchor="middle">
              {clipText(name, Math.max(3, Math.floor((band * every) / 7)))}
            </text>
          ),
        )
      })

      if (type === 'column' || type === 'bar') {
        const group = band * 0.72
        const each = stack ? group : group / ys.length
        for (let i = 0; i < n; i++) {
          let pos = 0
          let neg = 0
          ys.forEach((s, si) => {
            const v = s.values[i]
            if (v === null || v === undefined) return
            const from = stack ? (v >= 0 ? pos : neg) : 0
            const to = from + v
            if (stack) v >= 0 ? (pos = to) : (neg = to)
            const a = V(Math.max(scale.min, Math.min(from, to)))
            const b = V(Math.min(scale.max, Math.max(from, to)))
            const across = C(i) + (band - group) / 2 + (stack ? 0 : each * si)
            const rect = horizontal ? { x: Math.min(a, b), y: across, width: Math.abs(b - a), height: each } : { x: across, y: Math.min(a, b), width: each, height: Math.abs(b - a) }
            body.push(
              <rect key={`${si}:${i}`} className="ys-chart-bar" data-series={si} data-index={i} data-value={v} {...rect} fill={color(si)}>
                <title>{`${data.categories[i]} · ${s.name}: ${shortNumber(v)}`}</title>
              </rect>,
            )
          })
        }
      } else {
        // Line and area. A gap in the data breaks the line instead of joining across it.
        const base = new Array<number>(n).fill(0)
        ys.forEach((s, si) => {
          const pts: ([number, number, number] | null)[] = s.values.map((v, i) => {
            if (v === null) return null
            const y0 = stack ? base[i]! : 0
            if (stack) base[i] = y0 + v
            return [C(i) + band / 2, V(y0 + v), V(Math.max(scale.min, y0))]
          })
          let d = ''
          let run: [number, number, number][] = []
          const flush = () => {
            if (run.length === 0) return
            if (type === 'area') {
              const d2 = `M${run.map((p) => `${p[0]},${p[1]}`).join('L')}L${[...run].reverse().map((p) => `${p[0]},${p[2]}`).join('L')}Z`
              body.push(<path key={`a${si}:${run[0]![0]}`} className="ys-chart-area" data-series={si} d={d2} fill={color(si)} />)
            }
            d += `M${run.map((p) => `${p[0]},${p[1]}`).join('L')}`
            run = []
          }
          for (const p of pts) p ? run.push(p) : flush()
          flush()
          body.push(<path key={`l${si}`} className="ys-chart-line" data-series={si} d={d} stroke={color(si)} />)
          pts.forEach((p, i) => {
            if (p)
              body.push(
                <circle key={`p${si}:${i}`} className="ys-chart-point" data-series={si} data-index={i} cx={p[0]} cy={p[1]} r={2.5} fill={color(si)}>
                  <title>{`${data.categories[i]} · ${s.name}: ${shortNumber(s.values[i]!)}`}</title>
                </circle>,
              )
          })
        })
      }
    }
    body.push(horizontal ? <line key="axis" className="ys-chart-axis" x1={V(Math.max(scale.min, 0))} y1={top} x2={V(Math.max(scale.min, 0))} y2={top + ph} /> : <line key="axis" className="ys-chart-axis" x1={left} y1={V(Math.max(scale.min, 0))} x2={left + pw} y2={V(Math.max(scale.min, 0))} />)
  }

  const slot = legendItems.length ? Math.min(140, (width - 20) / legendItems.length) : 0
  return (
    <svg className="ys-chart-svg" width={width} height={height} role="img" aria-label={title || `${TYPE_NAMES[type]} chart`}>
      {title && (
        <text className="ys-chart-title" x={width / 2} y={19} textAnchor="middle">
          {clipText(title, Math.floor(width / 8))}
        </text>
      )}
      {body}
      {legendItems.map(({ name, i }, k) => (
        <g key={`k${i}`} className="ys-chart-legend" transform={`translate(${(width - slot * legendItems.length) / 2 + slot * k},${height - 16})`}>
          <rect width={10} height={10} rx={2} fill={color(i)} />
          <text x={14} y={9}>
            {clipText(name, Math.max(2, Math.floor((slot - 18) / 6.5)))}
          </text>
        </g>
      ))}
    </svg>
  )
}

type Drag = { kind: 'move' | 'size'; id: string; x: number; y: number; dx: number; dy: number } | null

function ChartLayer({ wb, sheetId, geo, readOnly }: { wb: Workbook; sheetId: string; geo: GridGeometry; readOnly: boolean }) {
  const charts = wb.use(Charts)
  const [selected, setSelected] = useState<string | null>(null)
  const [drag, setDrag] = useState<Drag>(null)
  const dragRef = useRef<Drag>(null)

  const place = (c: ChartInfo) => {
    const cell = geo.rectOf({ r1: c.anchor.row, c1: c.anchor.col, r2: c.anchor.row, c2: c.anchor.col })
    let left = cell.left + c.anchor.dx
    let top = cell.top + c.anchor.dy
    let width = c.width
    let height = c.height
    if (drag?.id === c.id) {
      if (drag.kind === 'move') (left += drag.dx), (top += drag.dy)
      else (width = Math.max(160, width + drag.dx)), (height = Math.max(120, height + drag.dy))
    }
    return { left, top, width, height }
  }

  const start = (e: React.PointerEvent, c: ChartInfo, kind: 'move' | 'size') => {
    if (readOnly || e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = { kind, id: c.id, x: e.clientX, y: e.clientY, dx: 0, dy: 0 }
    setDrag(dragRef.current)
  }
  const move = (e: React.PointerEvent) => {
    const d = dragRef.current
    if (!d) return
    dragRef.current = { ...d, dx: e.clientX - d.x, dy: e.clientY - d.y }
    setDrag(dragRef.current)
  }
  const end = (e: React.PointerEvent, c: ChartInfo) => {
    const d = dragRef.current
    dragRef.current = null
    setDrag(null)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    if (!d || (Math.abs(d.dx) < 3 && Math.abs(d.dy) < 3)) return
    const cell = geo.rectOf({ r1: c.anchor.row, c1: c.anchor.col, r2: c.anchor.row, c2: c.anchor.col })
    if (d.kind === 'size') return charts.update(c.id, { width: c.width + d.dx, height: c.height + d.dy })
    // Hang the chart from whichever cell its corner now sits in, so it keeps following that cell.
    const origin = geo.rectOf({ r1: 0, c1: 0, r2: 0, c2: 0 })
    const left = Math.max(origin.left, cell.left + c.anchor.dx + d.dx)
    const top = Math.max(origin.top, cell.top + c.anchor.dy + d.dy)
    const at = geo.cellAt(left, top)
    const home = geo.rectOf({ r1: at.row, c1: at.col, r2: at.row, c2: at.col })
    charts.update(c.id, { anchor: { row: at.row, col: at.col, dx: left - home.left, dy: top - home.top } })
  }

  return (
    <>
      {charts.list(sheetId).map((c) => {
        const box = place(c)
        const isSelected = selected === c.id
        const label = c.title || `${TYPE_NAMES[c.type]} chart`
        return (
          <div
            key={c.id}
            className={`ys-chart${isSelected ? ' ys-chart-selected' : ''}`}
            data-chart-id={c.id}
            role="group"
            aria-label={label}
            tabIndex={0}
            style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
            onFocus={() => setSelected(c.id)}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setSelected((s) => (s === c.id ? null : s))
            }}
            onKeyDown={(e) => {
              if (e.target === e.currentTarget && !readOnly && (e.key === 'Delete' || e.key === 'Backspace')) (charts.remove(c.id), e.preventDefault())
              e.stopPropagation()
            }}
          >
            <div className="ys-chart-body" onPointerDown={(e) => start(e, c, 'move')} onPointerMove={move} onPointerUp={(e) => end(e, c)}>
              <ChartSvg data={charts.data(c.id)} type={c.type} title={c.title} stacked={c.options.stacked} width={box.width} height={box.height} />
            </div>
            {isSelected && !readOnly && <div className="ys-chart-grip" aria-hidden="true" onPointerDown={(e) => start(e, c, 'size')} onPointerMove={move} onPointerUp={(e) => end(e, c)} />}
            {isSelected && (
              <div className="ys-chart-editor" role="toolbar" aria-label="Chart editor">
                <select aria-label="Chart type" disabled={readOnly} value={c.type} onChange={(e) => charts.update(c.id, { type: e.target.value as ChartType })}>
                  {CHART_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {TYPE_NAMES[t]}
                    </option>
                  ))}
                </select>
                <input aria-label="Chart title" placeholder="Title" readOnly={readOnly} value={c.title} onChange={(e) => charts.update(c.id, { title: e.target.value })} />
                <label>
                  <input type="checkbox" disabled={readOnly} checked={c.options.headers} onChange={(e) => charts.update(c.id, { options: { headers: e.target.checked } })} />
                  Header row
                </label>
                <label>
                  <input type="checkbox" disabled={readOnly} checked={c.options.labels} onChange={(e) => charts.update(c.id, { options: { labels: e.target.checked } })} />
                  Label column
                </label>
                {(c.type === 'column' || c.type === 'bar' || c.type === 'area') && (
                  <label>
                    <input type="checkbox" disabled={readOnly} checked={c.options.stacked} onChange={(e) => charts.update(c.id, { options: { stacked: e.target.checked } })} />
                    Stacked
                  </label>
                )}
                <span className="ys-chart-src">{c.source ? `${wb.sheetName(c.source.sheetId)}!${formatA1Range(c.source.range)}` : 'Data deleted'}</span>
                {!readOnly && (
                  <button className="ys-chart-delete" onClick={() => charts.remove(c.id)}>
                    Delete chart
                  </button>
                )}
              </div>
            )}
          </div>
        )
      })}
    </>
  )
}

/** Charts: a toolbar button that draws the selected data, and the charts themselves floating over the cells. */
/** Chart the selection or, from a single cell, the whole used area. */
function createChart({ wb, sheetId, range, report }: FeatureContext) {
  const single = range.r1 === range.r2 && range.c1 === range.c2
  const used = wb.usedRange(sheetId)
  const source = single
    ? { r1: 0, c1: 0, r2: Math.max(0, used.rows - 1), c2: Math.max(0, used.cols - 1) }
    : { ...range, r2: Math.min(range.r2, Math.max(range.r1, used.rows - 1)), c2: Math.min(range.c2, Math.max(range.c1, used.cols - 1)) }
  if (used.rows === 0 || used.cols === 0) return report('There is no data to chart yet. Type some numbers first.')
  report(null)
  // Beside the data, one column clear of it.
  wb.use(Charts).add(sheetId, source.r1, source.c2 + 2, sheetId, source)
}

export const chartsFeature: UiFeature = {
  id: 'charts',
  toolbar(ctx) {
    return (
      <button aria-label="Chart" disabled={ctx.readOnly} onClick={() => createChart(ctx)} title="Draw a chart of the selected data">
        <Icon name="chart" />
      </button>
    )
  },
  commands: (ctx) => [{ menu: 'Insert', label: 'Chart', icon: 'chart', disabled: ctx.readOnly, run: () => createChart(ctx) }],
  layer({ wb, sheetId, readOnly }, geo) {
    return wb.use(Charts).list(sheetId).length === 0 ? null : <ChartLayer wb={wb} sheetId={sheetId} geo={geo} readOnly={readOnly} />
  },
}
