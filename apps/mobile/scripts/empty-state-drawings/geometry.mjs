// The geometry of the empty-state drawings. One camera (a little above), one light
// (from the top). Every object is a top face extruded straight down; the wall that
// shows is the one turned from the light, so only walls carry the dot screen.
// Openings (a tray, a cassette window) show their far wall in dots, their floor
// clean. A rim gets a second line only where the object really has one.
//
// Colours are slots ({outline}, {face}…), filled from the design tokens at run time.
/* global console */
import paper from 'paper';
paper.setup(new paper.Size(400, 400));

/** Every line is this share of its first weight: the outline is 1.45 × 0.69 = 1.0. */
const THIN = 0.69;
const DEPTH = 8,
  STEP = 0.5,
  LW = 1.45 * THIN;

export const rr = (x, y, w, h, r) =>
  `M${x + r} ${y}H${x + w - r}a${r} ${r} 0 0 1 ${r} ${r}V${y + h - r}a${r} ${r} 0 0 1 -${r} ${r}H${x + r}a${r} ${r} 0 0 1 -${r} -${r}V${y + r}a${r} ${r} 0 0 1 ${r} -${r}Z`;
export const circ = (cx, cy, r) =>
  `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 -${2 * r} 0Z`;

export const SLOTS = {
  line: '{outline}',
  lineSoft: '{detail}',
  face: '{face}',
  wall: '{wall}',
  floor: '{recess}',
  glow: '{glow}',
};
/** The exact region a shape covers moving straight down from a to b: both ends, and what each x-monotone piece of its edge sweeps. */
function sweepTry(F, a, b, eps) {
  const top = F.clone({ insert: false });
  top.translate(0, a);
  if (!top.children && top.area < 0) top.reverse();
  const bot = top.clone({ insert: false });
  bot.translate(0, b - a);
  const h = new paper.Point(0, b - a);
  let U = top.unite(bot, { insert: false });
  for (const c of top.children || [top])
    for (const cu of c.curves) {
      const ts = [
        0,
        ...cu
          .getTimesWithTangent(new paper.Point(0, 1))
          .filter(x => x > 1e-6 && x < 1 - 1e-6)
          .sort(),
        1,
      ];
      for (let i = 0; i < ts.length - 1; i++) {
        const p = cu.getPart(ts[i], ts[i + 1]);
        if (Math.abs(p.point2.x - p.point1.x) < 1e-4) continue;
        // reach 0.01 past both ends, so no edge of the piece lies exactly on an edge of the ends
        const up = new paper.Point(0, -eps),
          dn = h.add([0, eps]);
        const q = new paper.Path({
          segments: [
            new paper.Segment(p.point1.add(up), null, p.handle1),
            new paper.Segment(p.point2.add(up), p.handle2, null),
            new paper.Segment(p.point2.add(dn), null, p.handle2),
            new paper.Segment(p.point1.add(dn), p.handle1, null),
          ],
          closed: true,
          insert: false,
        });
        if (q.area < 0) q.reverse();
        U = U.unite(q, { insert: false });
      }
    }
  for (const c of [...(U.children || [U])]) if (Math.abs(c.area) < 0.05) c.remove();
  return U;
}
/** The stack of copies 0.5 apart: what v3 drew, and the reference every sweep is checked against. */
function stack(F, a, b) {
  let U = null;
  const at = [];
  for (let c = b; c > a + 1e-9; c -= STEP) at.push(c);
  at.push(a);
  for (const c of at) {
    const m = F.clone({ insert: false });
    m.translate(0, c);
    U = U ? U.unite(m, { insert: false }) : m;
  }
  return U;
}
/** The exact sweep, if paper.js gets it right with some offset; the stack of copies if not. */
function sweep(F, a, b) {
  const ref = Math.abs(stack(F, a, b).area);
  for (const eps of [0.01, 0.02, 0.005, 0.03]) {
    const S = sweepTry(F, a, b, eps);
    if (Math.abs(Math.abs(S.area) - ref) / ref < 0.015) return S;
  }
  console.error('stack used for', F.pathData.slice(0, 30), a, b);
  return stack(F, a, b);
}
const num = v => {
  const n = Math.round(v * 10) / 10;
  return (n < 0 ? '-' : '') + String(Math.abs(n)).replace(/^0\./, '.');
};
/** A point as "x y": no separator only where y's own sign or point keeps the numbers apart. */
const pair = p => {
  const x = num(p.x),
    y = num(p.y);
  const apart = y.startsWith('-') || (y.startsWith('.') && x.includes('.'));
  return x + (apart ? '' : ' ') + y;
};
/** A path as absolute M/L/C/Z with one decimal and no spare separators. */
function compact(q) {
  let out = '';
  for (const c of q.children || [q]) {
    const S = c.segments;
    if (!S.length) continue;
    out += 'M' + pair(S[0].point);
    const n = c.closed ? S.length : S.length - 1;
    for (let i = 0; i < n; i++) {
      const a = S[i],
        b = S[(i + 1) % S.length];
      if (a.point.getDistance(b.point) < 0.02) continue;
      const chord = b.point.subtract(a.point),
        flat = h => h.length < 0.02 || Math.abs(chord.cross(h)) / chord.length < 0.02;
      out +=
        flat(a.handleOut) && flat(b.handleIn)
          ? 'L' + pair(b.point)
          : 'C' +
            pair(a.point.add(a.handleOut)) +
            ' ' +
            pair(b.point.add(b.handleIn)) +
            ' ' +
            pair(b.point);
    }
    if (c.closed) out += 'Z';
  }
  return out.replace(/ \./g, ' .').replace(/([LCM]) /g, '$1');
}
function matrixOf(t) {
  const m = new paper.Matrix();
  for (const [, fn, args] of (t || '').matchAll(/(translate|rotate|scale)\(([^)]*)\)/g)) {
    const a = args
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number);
    if (fn === 'translate') m.translate(a[0], a[1] || 0);
    else if (fn === 'scale') m.scale(a[0], a[1] ?? a[0]);
    else m.rotate(a[0], a[1] || 0, a[2] || 0);
  }
  return m;
}
/** The wall's dot screen: hex rows one unit apart, in 8 steps that darken into the shadow. The tiles themselves are drawn by the app. */
const GRAIN = { sp: 1.0, grid: 'hex' };
export function kit(E, key) {
  let n = 0;
  const uid = () => `${key}${n++}`;
  const NL = 8;
  /** The screen at depth share u (0 at the lit edge, 1 deepest). */
  const P = u => `url(#p${Math.round(Math.min(1, Math.max(0, u)) * (NL - 1))})`;
  const BANDS = depth => Array.from({ length: NL }, (_, i) => [i / (NL - 1), (i * depth) / NL]);
  const tf = (o, t) => ` transform="translate(0 ${o})${t ? ' ' + t : ''}"`;
  const stroke = (c, w, extra = '') =>
    `fill="none" stroke="${c}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round"${extra}`;

  /** A soft halo: three widening strokes, fading out, like a blur. */
  const glow = (d, base = 0, o = 0, t = '', k = 1) =>
    [
      [5, '{gA}'],
      [10, '{gB}'],
      [16, '{gC}'],
    ]
      .map(
        ([w, a]) =>
          `<path d="${d}"${o || t ? tf(o, t) : ''} ${stroke(E.glow, (base + w) / k, ` stroke-opacity="${a}"`)}/>`,
      )
      .join('');
  /** A container seen from above: outline S, opening H, the front wall (S below the lip, \`below\`) in dots. */
  function container(S, H, below) {
    const id = uid();
    return (
      glow(S) +
      `<clipPath id="${id}"><path d="${S}"/></clipPath><path d="${S}" fill="${E.face}"/>` +
      `<g clip-path="url(#${id})">${Array.from({ length: NL }, (_, i) => [
        i / (NL - 1),
        (i * 22) / NL,
      ])
        .map(
          ([u, y]) =>
            `<path d="${compact(paper.PathItem.create(below).translate(0, y) || paper.PathItem.create(below))}" fill="${P(u)}"/>`,
        )
        .join('')}</g>` +
      `<path d="${H}" ${stroke(E.line, LW)}/><path d="${S}" ${stroke(E.line, LW)}/>`
    );
  }
  /** A solid: top face F, a wall below it, computed once as exact regions (paper.js). */
  function solid(F0, o = {}) {
    const depth = o.depth ?? DEPTH,
      k = o.k || 1,
      t = o.t || '';
    const F = paper.PathItem.create(F0);
    F.transform(matrixOf(t));
    const fa = `d="${F0}"${t ? tf(0, t) : ''}`;
    const th = BANDS(depth).map(([, x]) => x);
    const bands = th.map(x => compact(sweep(F, x, depth)));
    let s = '';
    if (!o.noGlow) s += glow(F0, 0, depth / 2, t, k);
    s += `<path d="${bands[0]}" ${stroke(E.line, LW * 2)}/>`;
    s += bands.map((d, i) => `<path d="${d}" fill="${P(i / (NL - 1))}"/>`).join('');
    if (!o.rim && !o.detail)
      return (
        s + `<path ${fa} fill="${E.face}" ${stroke(E.line, LW / k).replace('fill="none" ', '')}/>`
      );
    s += `<path ${fa} fill="${E.face}"/>`;
    if (o.rim) {
      const r = uid();
      s += `<clipPath id="${r}"><path ${fa}/></clipPath><g clip-path="url(#${r})"><path ${fa} ${stroke(E.lineSoft, (2 * o.rim + 1.2 * THIN) / k)}/><path ${fa} ${stroke(E.face, (2 * o.rim - 1.2 * THIN) / k)}/></g>`;
    }
    if (o.detail) s += o.detail;
    s += `<path ${fa} ${stroke(E.line, LW / k)}/>`;
    return s;
  }
  /** An opening cut into a face: its far wall in dots, its floor clean, `depth` down. */
  function recess(H, o = {}) {
    const depth = o.depth ?? 6,
      t = o.t || '',
      k = o.k || 1,
      id = uid();
    return (
      `<clipPath id="${id}"><path d="${H}"${tf(0, t)}/></clipPath><g clip-path="url(#${id})">` +
      BANDS(depth)
        .map(([u, th]) => {
          const cid = uid();
          return `<clipPath id="${cid}"><path d="${H}"${tf(th, t)}/></clipPath><rect x="-20" y="-20" width="160" height="140" fill="${P(u)}" clip-path="url(#${cid})"/>`;
        })
        .join('') +
      `<path d="${H}"${tf(depth, t)} ${stroke(E.lineSoft, (1.2 * THIN) / k).replace('fill="none"', `fill="${o.floor || E.floor}"`)}/>${o.inside || ''}</g>` +
      `<path d="${H}"${tf(0, t)} ${stroke(o.line || E.line, ((o.w || 1.3) * THIN) / k)}/>`
    );
  }
  /** A bar or wire, extruded like a solid. */
  function wire(d, w, o = {}) {
    const depth = o.depth ?? 4,
      t = o.t || '';
    const copies = [];
    for (let c = depth; c >= 0; c -= 1) copies.push(c);
    if (copies[copies.length - 1] !== 0) copies.push(0);
    let s = '';
    if (!o.noGlow) s += glow(d, w, depth / 2, t);
    s += copies.map(c => `<path d="${d}"${tf(c, t)} ${stroke(E.line, w + LW * 2)}/>`).join('');
    const th = GRAIN.sp * 1.732;
    const aligned = [];
    for (let c = Math.floor(depth / th) * th; c > 0; c -= th) aligned.push(+c.toFixed(3));
    s += copies
      .slice(0, -1)
      .map(c => `<path d="${d}"${tf(c, t)} ${stroke(E.wall, w)}/>`)
      .join('');
    s += aligned.map(c => `<path d="${d}"${tf(c, t)} ${stroke(P(c / depth), w)}/>`).join('');
    s += `<path d="${d}"${tf(0, t)} ${stroke(E.line, w + LW * 2)}/><path d="${d}"${tf(0, t)} ${stroke(E.face, w)}/>`;
    return s;
  }
  const line = (d, w = 1.3, c = E.lineSoft) =>
    `<path d="${d}" ${stroke(c, +(w * THIN).toFixed(2))}/>`;
  const ink = (d, w = 1.6) => `<path d="${d}" ${stroke(E.line, +(w * THIN).toFixed(2))}/>`;
  const dot = (cx, cy, r, c = E.line) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${c}"/>`;
  return { solid, recess, wire, container, line, ink, dot, E };
}

export function render(draw, key) {
  return draw(kit(SLOTS, key));
}
