# radial-heatmap

A circular (polar) heatmap for Typst: each value is a cell on a ring (rows,
from the inside out) and a sector (columns, around the circle). Plain Typst
curves, no other packages. Built into Studio as `@studio/radial-heatmap:0.1.0`.

```typst
#import "@studio/radial-heatmap:0.1.0": radial-heatmap

#radial-heatmap(
  (
    rows: ("Mon", "Tue", "Wed", "Thu", "Fri"),
    cols: range(24).map(h => str(h)),
    values: range(5).map(d => range(24).map(h => calc.sin(h / 24 * 2 * calc.pi - d) + d / 2)),
  ),
  radius: 6cm,
  legend-title: [Load],
)
```

`data` is an array of rows (arrays of numbers; `none` for a missing value), or
a dictionary `(rows: .., cols: .., values: ..)`, the format primaviz's
`heatmap` takes, so the same data works for both.

| Parameter | Default | |
|---|---|---|
| `rings`, `sectors` | `auto` | Labels for the rings (inside out) and sectors; `auto` takes `data.rows` / `data.cols`. |
| `radius` | `5cm` | Outer radius of the cells. |
| `inner` | `25%` | Radius of the hole: a ratio of `radius` or a length (`0%` for a full disc). |
| `start` | `0deg` | Where the first sector starts; `0deg` is 12 o'clock. |
| `open` | `0deg` | An empty wedge before the first sector; ring labels go in it. |
| `clockwise` | `true` | Direction of the sectors. |
| `palette` | `"viridis"` | A `color.map` name (viridis, magma, inferno, plasma, cividis, turbo, rocket, mako, flare, crest, vlag, icefire, spectral, rainbow), an array of colours, or a gradient. |
| `reverse` | `false` | Run the palette the other way. |
| `min`, `max` | `auto` | The values the ends of the palette stand for (default: the data's range). |
| `none-color` | `luma(225)` | Cells with no value. |
| `gap`, `gap-color` | `0.6pt`, `white` | Lines between cells. |
| `show-values`, `value-size`, `format` | `false`, `0.6em`, `auto` | Print each value in its cell; `format` is `value => str` and is also used by the legend. |
| `ring-labels`, `sector-labels` | `true` | Show the labels. |
| `sector-label-every` | `auto` | Label every k-th sector (`auto`: at most 24 labels). |
| `label-size`, `label-gap` | `0.75em`, `0.35em` | Label size, and the space between the cells and the sector labels. |
| `center` | `none` | Content for the middle of the hole. |
| `legend`, `legend-title`, `legend-ticks`, `legend-height` | `true`, `none`, `5`, `auto` | The colour scale beside the chart. |
| `title` | `none` | A title above. |

License: MIT.
