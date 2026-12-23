// Starter scripts for the Examples menu. Every one is checked by the test
// suite (it must evaluate cleanly with the Sculta version the build ships).
export const EXAMPLES = [
  {
    name: "Flange",
    code: `# A steel flange: a plate, a bore and four bolt holes.
flange = box(4, 2, 0.4)
  | mat("brushed_steel", color=(0.55, 0.68, 0.85), metallic=0.9, roughness=0.25)
  | cut(cyl(0.5, 1))
  | cut(cyl(0.25, 1), at=[(-1.4,-0.5,0), (-1.4,0.5,0), (1.4,-0.5,0), (1.4,0.5,0)])
section(flange, 0.0)
`,
  },
  {
    name: "Bracket (mm)",
    code: `# Model in millimetres: exports (3MF, STL, STEP…) carry the unit.
units("mm")
bracket = box(80, 40, 8)
  | cut(cyl(10, 20))
  | cut(cyl(3.2, 20), at=[(-30, -12, 0), (-30, 12, 0), (30, -12, 0), (30, 12, 0)])
  | bevel(vertical, 2.5)
  | mat("anodized_slate", color=(0.35, 0.48, 0.62), metallic=0.85, roughness=0.3)
`,
  },
  {
    name: "Hex bolt",
    code: `# A threaded bolt with a hexagonal head.
# (Names starting with _ are helpers, not parts of the model.)
_head = cyl(0.75, 0.35, segs=6, at=(0, 0, 0.175))
  | bevel(top_rim, 0.05)
_shank = cyl(0.42, 2.2, at=(0, 0, -1.1))
_thread = thread(0.42, 0.5, 0.25, 8) | move(0, 0, -2.2)
bolt = _head | add(_shank) | add(_thread)
  | mat("titanium", color=(0.62, 0.62, 0.66), metallic=1, roughness=0.3)
`,
  },
  {
    name: "Vase",
    code: `# A profile turned around the Z axis, then hollowed out.
vase = revolve([(0.0, 0), (0.9, 0), (1.1, 0.6), (0.8, 1.6), (0.45, 2.3), (0.6, 2.8)], segs=64)
  | shell(0.05, open_top=true)
  | smooth()
  | mat("glaze", color=(0.15, 0.45, 0.55), roughness=0.2)
`,
  },
  {
    name: "Mug",
    code: `# A mug: a hollow cylinder with a curved handle.
_body = cyl(1, 2.2, segs=64, at=(0, 0, 1.1)) | shell(0.08, open_top=true)
_handle = arc_tube(center=(1.05, 0, 1.1), rx=0.55, rz=0.65, start=-90, end=90, r=0.11)
mug = _body | add(_handle) | smooth()
  | mat("ceramic", color=(0.93, 0.9, 0.84), roughness=0.35)
`,
  },
  {
    name: "Gears",
    code: `# Two meshing spur gears (module 0.1).
big = gear(32, m=0.1, h=0.3, bore=0.3)
  | mat("brass", color=(0.85, 0.65, 0.3), metallic=1, roughness=0.35)
small = gear(16, m=0.1, h=0.3, bore=0.2) | move(2.4, 0, 0) | rot(0, 0, 5.6)
  | mat("steel", color=(0.7, 0.72, 0.75), metallic=1, roughness=0.3)
`,
  },
  {
    name: "Chess pawn",
    code: `# A pawn: one revolved profile and a sphere for the head.
_base = revolve([(0, 0), (0.7, 0), (0.7, 0.12), (0.55, 0.22), (0.5, 0.3), (0.32, 0.45), (0.22, 1.05), (0.42, 1.12), (0.42, 1.2), (0, 1.2)], segs=64)
_head = sphere(0.34, segs=48, at=(0, 0, 1.45))
pawn = _base | add(_head) | smooth()
  | mat("ebony", color=(0.08, 0.07, 0.07), roughness=0.25)
`,
  },
  {
    name: "Table and lamp",
    code: `# Several parts: each named line is a part. on(x) sets a part on top of x.
top = box(3, 1.6, 0.08, at=(0, 0, 1.5))
  | mat("oak", color=(0.62, 0.44, 0.26), roughness=0.6)
legs = cyl(0.05, 1.46, at=(0, 0, 0.73))
  | array(2, (2.7, 0, 0)) | array(2, (0, 1.3, 0)) | move(-1.35, -0.65, 0)
  | mat("black_steel", color=(0.1, 0.1, 0.1), metallic=0.8, roughness=0.4)
lamp_base = cyl(0.25, 0.04, at=(0.9, 0.3, 0)) | on(top)
  | mat("black_steel", color=(0.1, 0.1, 0.1), metallic=0.8, roughness=0.4)
lamp_pole = cyl(0.025, 0.7, at=(0.9, 0.3, 0)) | on(lamp_base)
  | mat("black_steel", color=(0.1, 0.1, 0.1), metallic=0.8, roughness=0.4)
lamp_shade = cone(0.3, 0.12, 0.3, at=(0.9, 0.3, 0)) | shell(0.01) | on(lamp_pole)
  | mat("linen", color=(0.95, 0.9, 0.8), roughness=0.8, double_sided=true)
`,
  },
  {
    name: "Text",
    code: `# 3D text on a plate.
plate = box(5.2, 1.4, 0.2) | bevel(vertical, 0.2)
  | mat("slate", color=(0.2, 0.24, 0.3), roughness=0.6)
label = text3d("SCULTA", height=0.8, depth=0.12) | on(plate)
  | mat("gold", color=(1.0, 0.78, 0.3), metallic=1, roughness=0.25)
`,
  },
  {
    name: "Glass and colour",
    code: `# Transparent materials: alpha (see-through) and transmission (glass).
alpha_only = sphere(1, at=(-1.35, 0, 0))
  | mat("alpha_only", color=(1, 1, 1), alpha=0.25, roughness=0.2)
glass = sphere(1, at=(1.35, 0, 0))
  | mat("glass", color=(1, 1, 1), transmission=0.6, roughness=0.1)
marker = box(5.2, 0.25, 0.95, at=(0, 1.5, 0))
  | mat("marker", color=(0.95, 0.32, 0.08))
`,
  },
  {
    name: "Lofted spout",
    code: `# A loft through cross-sections at different heights.
spout = loft([
  (0.0, [(-1, -1), (1, -1), (1, 1), (-1, 1)]),
  (1.0, [(-0.7, -0.7), (0.7, -0.7), (0.7, 0.7), (-0.7, 0.7)]),
  (2.0, [(-0.3, -0.3), (0.3, -0.3), (0.3, 0.3), (-0.3, 0.3)]),
])
  | mat("copper", color=(0.85, 0.5, 0.35), metallic=1, roughness=0.3)
`,
  },
  {
    name: "Radial pattern",
    code: `# A wheel: spokes repeated around the axis with radial().
_rim = pipe(2, 1.8, 0.3)
_hub = cyl(0.35, 0.4)
_spoke = box(1.5, 0.12, 0.12, at=(1.05, 0, 0)) | radial(8)
wheel = _rim | add(_hub) | add(_spoke) | cut(cyl(0.12, 1))
  | mat("aluminium", color=(0.8, 0.82, 0.85), metallic=1, roughness=0.35)
`,
  },
];

export const DEFAULT_CODE = EXAMPLES[0].code;
