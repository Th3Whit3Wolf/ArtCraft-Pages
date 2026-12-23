// Built-in Typst packages: the list comes from packages/index.json (written by
// scripts/studio_packages.py). Here: how to import each one, and a short
// example for the main ones.

export const universeUrl = (name) => `https://typst.app/universe/package/${name}`;

// What `#import` brings in, per package (default: everything).
const IMPORT_AS = {
  cetz: "", fletcher: " as fletcher: diagram, node, edge", lilaq: " as lq", codly: " as codly",
  "cetz-plot": ": plot, chart", based: ": base64", numbly: ": numbly", pinit: ": *",
  physica: ": *", unify: ": num, unit, qty, numrange, qtyrange", mitex: ": *",
  showybox: ": showybox", "gentle-clues": ": *", theorion: ": *", timeliney: "",
  sanor: ": *", merman: ": mermaid", typart: " as ta", primaviz: ": *",
  "radial-heatmap": ": radial-heatmap",
};

export const specOf = (p) => (p.path ? p.path : `@${p.namespace ?? "preview"}/${p.name}:${p.version}`);
export function importLine(p) {
  if (p.path) return `#import "${p.path}": ${p.names}`;
  const as = IMPORT_AS[p.name] ?? ": *";
  return `#import "${specOf(p)}"${as}`;
}

// Not a package: Studio's helper for pictures of the project's Manim scenes.
export const MANIM_HELPER = {
  name: "manim", version: "", path: "/.studio/manim.typ", names: "manim, manim-steps", requested: true, builtin: true,
  description: "Pictures of this project's Manim scenes (vector), rendered by Studio: manim(\"scene.py\", \"Scene\", t: 1.5) for one frame, manim-steps(…) for the end of each animation, e.g. one per click on a slide.",
};

const depVersion = (p, name) => (p.deps ?? []).find((d) => d.startsWith(name + ":"))?.split(":")[1];

// Examples, inserted at the cursor (the import goes with the others).
const EXAMPLES = {
  touying: () => `#import themes.metropolis: *

#show: metropolis-theme.with(
  aspect-ratio: "16-9",
  config-info(title: [Title], subtitle: [Subtitle], author: [Author], date: datetime.today()),
)

#title-slide()

== First slide

Some text #pause and more after a click.

#speaker-note[Notes for the speaker.]
`,
  polylux: () => `#set page(paper: "presentation-16-9")
#set text(size: 25pt)

#slide[
  = Hello
  #uncover(2)[This appears on the second step.]
]
`,
  cetz: () => `#cetz.canvas({
  import cetz.draw: *
  circle((0, 0), radius: 1)
  line((-1.5, 0), (1.5, 0), mark: (end: ">"))
  content((0, 1.4), [A circle])
})
`,
  "cetz-plot": (p) => `#import "@preview/cetz:${depVersion(p, "cetz") ?? "0.5.3"}"
#cetz.canvas({
  plot.plot(size: (8, 5), x-label: $x$, y-label: $y$, {
    plot.add(domain: (0, 2 * calc.pi), x => calc.sin(x))
  })
})
`,
  fletcher: () => `#diagram(
  node-stroke: 1pt,
  node((0, 0), [Start], corner-radius: 4pt),
  edge("-|>"),
  node((1, 0), [Middle]),
  edge("-|>", [label]),
  node((2, 0), [End], corner-radius: 4pt),
)
`,
  lilaq: () => `#lq.diagram(
  title: [A plot],
  lq.plot((1, 2, 3, 4), (1, 4, 9, 16), mark: "o", label: [squares]),
)
`,
  timeliney: () => `#timeliney.timeline(show-grid: true, {
  import timeliney: *
  headerline(group(([*2025*], 4)))
  headerline(group(..range(4).map(n => strong("Q" + str(n + 1)))))
  taskgroup(title: [*Project*], {
    task("Research", (0, 2), style: (stroke: 2pt + gray))
    task("Build", (1, 4), style: (stroke: 2pt + gray))
  })
  milestone(at: 3.5, style: (stroke: (dash: "dashed")), align(center)[*Launch*])
})
`,
  codly: () => `#show raw.where(block: true): codly.new

\`\`\`python
def greet(name):
    return f"Hello, {name}!"
\`\`\`
`,
  showybox: () => `#showybox(title: "A box", frame: (title-color: blue.darken(30%), border-color: blue))[
  Content inside a box.
]
`,
  "gentle-clues": () => `#tip[A helpful tip.]
#warning[Something to watch out for.]
`,
  theorion: () => `#show: show-theorion

#theorem(title: "Pythagoras")[
  $a^2 + b^2 = c^2$
]
#proof[Left as an exercise.]
`,
  physica: () => `$ dv(f, x) quad pdv(f, x, y) quad grad phi quad bra(psi) ket(phi) $
`,
  unify: () => `#qty("9.81", "m/s^2") and #num("6.022e23")
`,
  mitex: () => `#mitex(\`\\int_0^\\infty e^{-x^2} \\, dx = \\frac{\\sqrt{\\pi}}{2}\`)
`,
  pinit: () => `Look at #pin(1)this#pin(2).

#pinit-highlight(1, 2)
#pinit-point-from(2)[It's important!]
`,
  numbly: () => `#set heading(numbering: numbly("{1}.", "{1}.{2}"))
`,
  sanor: () => `#set page(paper: "presentation-16-9")
#set text(size: 24pt)

#slide(s => ([
  #let tag = tag.with(s)
  = Step by step
  #tag("lead")[Each \`s.push\` is one click.]
  #s.push(1)
  #pause(s, [- First point])
  #s.push(1)
  #pause(s, [- Second point])
  #s.push(apply("lead", text.with(fill: red)))
], s))
`,
  merman: () => `#mermaid("
flowchart LR
  A[Write] --> B{Review}
  B -->|ok| C[Publish]
  B -->|changes| A
")
`,
  typart: () => `#ta.cycle[
  - Plan
  - Do
  - Check
  - Act
]
`,
  primaviz: () => `#bar-chart(
  (labels: ("Q1", "Q2", "Q3", "Q4"), values: (12, 19, 7, 15)),
  title: "Sales",
)
`,
  manim: (p) => `#manim("${p.file ?? "scene.py"}", "${p.scene ?? "MyScene"}", width: 80%)

// One picture per animation, one per click on a Touying slide:
// #alternatives(..manim-steps("${p.file ?? "scene.py"}", "${p.scene ?? "MyScene"}", width: 80%))
`,
  "radial-heatmap": () => `#radial-heatmap(
  (
    rows: ("Mon", "Tue", "Wed", "Thu", "Fri"),
    cols: range(24).map(h => str(h)),
    values: range(5).map(d => range(24).map(h => calc.sin(h / 24 * 2 * calc.pi - d) + d / 2)),
  ),
  radius: 6cm,
  legend-title: [Load],
)
`,
  based: () => `#image(base64.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), width: 1cm)
`,
};

export function exampleFor(p) {
  const fn = EXAMPLES[p.name];
  return fn ? fn(p) : null;
}

/** Where to put a new #import: after the file's existing imports (and the based block), else at the top. */
export function importInsertLine(lines) {
  let after = 0;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (/^#import\b/.test(t)) after = i + 1;
    else if (t && !t.startsWith("//") && after) break;
    else if (t && !t.startsWith("//") && !after) break;
  }
  return after + 1;   // 1-based line number to insert before
}
