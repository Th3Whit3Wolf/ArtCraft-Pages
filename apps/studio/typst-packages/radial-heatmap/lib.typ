// radial-heatmap: a circular (polar) heatmap. Each value is a cell on a ring
// (rows, inside out) and a sector (columns, around the circle), coloured from
// a colour map. Plain Typst (curves), no dependencies. See README.md.

#let _maps = (
  viridis: color.map.viridis, magma: color.map.magma, inferno: color.map.inferno,
  plasma: color.map.plasma, cividis: color.map.cividis, turbo: color.map.turbo,
  rocket: color.map.rocket, mako: color.map.mako, flare: color.map.flare,
  crest: color.map.crest, vlag: color.map.vlag, icefire: color.map.icefire,
  spectral: color.map.spectral, rainbow: color.map.rainbow,
)

#let _palette(p) = {
  if type(p) == gradient { p }
  else if type(p) == str {
    assert(p in _maps, message: "radial-heatmap: unknown palette \"" + p + "\"; use one of "
      + _maps.keys().join(", ") + ", an array of colors or a gradient")
    gradient.linear(.._maps.at(p))
  } else if type(p) == array { gradient.linear(..p) }
  else { panic("radial-heatmap: palette must be a name, an array of colors or a gradient") }
}

// A point at radius r and angle t (0deg = 12 o'clock), and the unit tangent
// there in the direction of increasing t.
#let _pt(c, r, t, cw) = if cw { (c + r * calc.sin(t), c - r * calc.cos(t)) } else { (c - r * calc.sin(t), c - r * calc.cos(t)) }
#let _tan(t, cw) = if cw { (calc.cos(t), calc.sin(t)) } else { (-calc.cos(t), calc.sin(t)) }

// Cubic Bézier pieces (at most 90° each) for the arc from angle a to angle b.
#let _arc(c, r, a, b, cw) = {
  let n = calc.max(1, calc.ceil(calc.abs((b - a) / 90deg)))
  let step = (b - a) / n
  let k = 4 / 3 * calc.tan(step / 4) * r
  range(n).map(i => {
    let t0 = a + step * i
    let t1 = t0 + step
    let (p0, p1) = (_pt(c, r, t0, cw), _pt(c, r, t1, cw))
    let (d0, d1) = (_tan(t0, cw), _tan(t1, cw))
    curve.cubic(
      (p0.at(0) + k * d0.at(0), p0.at(1) + k * d0.at(1)),
      (p1.at(0) - k * d1.at(0), p1.at(1) - k * d1.at(1)),
      p1,
    )
  })
}

// One cell: the ring between r0 and r1, from angle a to angle b.
#let _cell(c, r0, r1, a, b, cw, fill, stroke) = {
  let segs = (curve.move(_pt(c, r1, a, cw)),) + _arc(c, r1, a, b, cw)
  if r0 > 0pt {
    segs.push(curve.line(_pt(c, r0, b, cw)))
    segs += _arc(c, r0, b, a, cw)
  } else {
    segs.push(curve.line((c, c)))
  }
  segs.push(curve.close(mode: "straight"))
  place(top + left, curve(fill: fill, stroke: stroke, ..segs))
}

// `body` centred on the point (x, y).
#let _at(x, y, body) = {
  let s = measure(body)
  place(top + left, dx: x - s.width / 2, dy: y - s.height / 2, body)
}

// Black or white, whichever reads better on `c`.
#let _ink(c) = if luma(c).components().first() > 55% { black } else { white }

#let _fmt(v, digits) = {
  let r = calc.round(v, digits: digits)
  if digits == 0 { str(int(r)) } else { str(r) }
}

/// A circular heatmap.
///
/// - data: an array of rows (one per ring, innermost first) of numbers or `none`,
///   or a dictionary `(rows: .., cols: .., values: ..)` as primaviz's heatmap takes.
#let radial-heatmap(
  data,
  rings: auto,             // ring labels (inside out); default: data.rows
  sectors: auto,           // sector labels (around); default: data.cols
  radius: 5cm,             // outer radius of the cells
  inner: 25%,              // radius of the hole: a ratio of `radius` or a length
  start: 0deg,             // where the first sector starts (0deg = 12 o'clock)
  open: 0deg,              // an empty wedge before the first sector (ring labels go there)
  clockwise: true,
  palette: "viridis",      // a color.map name, an array of colors, or a gradient
  reverse: false,          // run the palette the other way
  min: auto, max: auto,    // the values the ends of the palette stand for
  none-color: luma(225),   // cells whose value is `none`
  gap: 0.6pt,              // white lines between cells (0pt: none)
  gap-color: white,
  show-values: false,      // print each value in its cell
  value-size: 0.6em,
  format: auto,            // value => str, for cell values and the legend
  ring-labels: true,
  sector-labels: true,
  sector-label-every: auto,// label every k-th sector (auto: at most 24 labels)
  label-size: 0.75em,
  label-gap: 0.35em,
  center: none,            // content for the middle of the hole
  legend: true,
  legend-title: none,
  legend-ticks: 5,
  legend-height: auto,
  title: none,
) = context {
  let dict = type(data) == dictionary
  let values = if dict { data.values } else { data }
  assert(type(values) == array and values.len() > 0 and values.all(r => type(r) == array),
    message: "radial-heatmap: data must be an array of rows (arrays of numbers), or (rows: .., cols: .., values: ..)")
  let ring-names = if rings != auto { rings } else if dict { data.at("rows", default: none) } else { none }
  let sector-names = if sectors != auto { sectors } else if dict { data.at("cols", default: none) } else { none }

  let m = values.len()
  let n = calc.max(..values.map(r => r.len()))
  assert(n > 0, message: "radial-heatmap: the rows are empty")
  let flat = values.flatten().filter(v => v != none)
  let lo = if min != auto { min } else if flat.len() > 0 { calc.min(..flat) } else { 0 }
  let hi = if max != auto { max } else if flat.len() > 0 { calc.max(..flat) } else { 1 }
  let range-v = if hi == lo { 1 } else { hi - lo }
  let digits = if hi - lo >= 20 { 0 } else if hi - lo >= 2 { 1 } else { 2 }
  let fmt = if format == auto { v => _fmt(v, digits) } else { format }
  let grad = _palette(palette)
  let color-of(v) = if v == none { none-color } else {
    let t = calc.clamp((v - lo) / range-v, 0, 1)
    grad.sample((if reverse { 1 - t } else { t }) * 100%)
  }

  let R = radius.to-absolute()
  let r-in = if type(inner) == ratio { inner * R } else { inner.to-absolute() }
  let dr = (R - r-in) / m
  let w = (360deg - open) / n
  let lsize = label-size.to-absolute()
  let label(body) = text(size: lsize, [#body])

  // Room for the sector labels around the circle.
  let every = if sector-label-every == auto { calc.max(1, calc.ceil(n / 24)) } else { sector-label-every }
  let show-sectors = sector-labels and sector-names != none
  let slabels = if show-sectors { sector-names.map(label) } else { () }
  let sizes = slabels.map(measure)
  let margin = label-gap.to-absolute() + calc.max(0pt, ..sizes.map(s => calc.max(s.width, s.height))) + 2pt
  let c = R + margin
  let stroke = if gap.to-absolute() > 0pt { gap.to-absolute() + gap-color } else { none }

  let cells = ()
  for (i, row) in values.enumerate() {
    let (r0, r1) = (r-in + dr * i, r-in + dr * (i + 1))
    for (j, v) in row.enumerate() {
      let (a, b) = (start + w * j, start + w * (j + 1))
      let fill = color-of(v)
      cells.push(_cell(c, r0, r1, a, b, clockwise, fill, stroke))
      if show-values and v != none {
        let p = _pt(c, (r0 + r1) / 2, (a + b) / 2, clockwise)
        cells.push(_at(p.at(0), p.at(1), text(size: value-size, fill: _ink(fill), fmt(v))))
      }
    }
  }
  if show-sectors {
    for (j, body) in slabels.enumerate() {
      if calc.rem(j, every) != 0 { continue }
      let t = start + w * (j + 0.5)
      let s = sizes.at(j)
      let u = _pt(0pt, 1pt, t, clockwise).map(x => x / 1pt)   // unit direction
      let d = R + label-gap.to-absolute() + calc.abs(u.at(0)) * s.width / 2 + calc.abs(u.at(1)) * s.height / 2
      let p = _pt(c, d, t, clockwise)
      cells.push(_at(p.at(0), p.at(1), body))
    }
  }
  if ring-labels and ring-names != none {
    let t = if open > 0deg { start - open / 2 } else { start }
    for (i, name) in ring-names.enumerate() {
      let p = _pt(c, r-in + dr * (i + 0.5), t, clockwise)
      let body = text(size: lsize * 0.9, [#name])
      if open <= 0deg { body = box(fill: white.transparentize(25%), inset: (x: 1.5pt, y: 1pt), radius: 1.5pt, body) }
      cells.push(_at(p.at(0), p.at(1), body))
    }
  }
  if center != none { cells.push(_at(c, c, center)) }
  let chart = box(width: 2 * c, height: 2 * c, cells.join())

  let body = chart
  if legend {
    let L = if legend-height == auto { 1.3 * R } else { legend-height.to-absolute() }
    let bar = rect(width: 0.9em, height: L, stroke: 0.4pt + luma(140),
      fill: gradient.linear(..grad.stops(), dir: if reverse { ttb } else { btt }))
    let T = calc.max(2, legend-ticks)
    let ticks = range(T).map(k => (lo + range-v * k / (T - 1), L * (1 - k / (T - 1))))
    let tick-labels = ticks.map(((v, y)) => text(size: lsize, fmt(v)))
    let tw = calc.max(..tick-labels.map(t => measure(t).width))
    let scale = box(width: tw + 4pt, height: L, {
      for ((v, y), t) in ticks.zip(tick-labels) {
        place(top + left, dy: y - 0.25pt, line(length: 3pt, stroke: 0.5pt + luma(110)))
        place(top + left, dx: 4pt, dy: y - measure(t).height / 2, t)
      }
    })
    let scale-block = stack(dir: ttb, spacing: 0.5em,
      ..if legend-title != none { (text(size: lsize, weight: "bold", legend-title),) },
      grid(columns: 2, column-gutter: 2pt, bar, scale))
    body = grid(columns: 2, column-gutter: 1em, align: horizon, chart, scale-block)
  }
  if title != none {
    body = stack(dir: ttb, spacing: 0.6em, align(std.center, text(weight: "bold", title)), body)
  }
  body
}
