# typst_mobject for Studio: Manim Community's Typst and MathTypst
# (manim.mobject.text.typst_mobject) for Wanim.
#
#   Typst("*Hello* from _Typst!_", color=YELLOW, font_size=72)
#   MathTypst("sum_(k=1)^n k = frac(n(n + 1), 2)")
#   eq = MathTypst("{{ a^2 + b^2 : lhs }} = {{ c^2 }}")
#   eq.select("lhs").set_color(BLUE); eq.select(0).set_color(YELLOW)
#
# Studio compiles the Typst with its own compiler before the scene runs
# (__studio_typst, see manim-typst.js), so the project's files, fonts and
# packages work in it. As in Manim, the document is compiled at 10pt with
# `#set page(width: auto, height: auto, margin: 0pt)`, black text becomes
# `color` (white by default), and font_size scales it like Tex.
from manim import *


def _ty_init_native(self, Base, *args, **kwargs):
    Object.assign(self, Base(*args, **kwargs))


# Manim units per Typst point at font size 1/SCALE_FACTOR_PER_FONT_POINT, so
# Typst and MathTex come out the same size at the same font_size.
_TYPST_UNITS_PER_PT = 0.85


class Typst(SVGMobject):
    def __init__(self, typst_code, font_size=48, typst_preamble="", color=None, stroke_width=None,
                 font_paths=None, track_baselines=False, should_center=True, height=None, _math=False, **kwargs):
        res = __studio_typst.typeset(str(typst_code), str(typst_preamble or ""), bool(_math))
        if res.error:
            raise ValueError("Typst: " + res.error)
        _ty_init_native(self, SVGMobject, svg_string=res.svg, should_center=should_center, height=None, **kwargs)
        self.typst_code = typst_code
        self.typst_preamble = typst_preamble
        self._typst = res
        leaves = self.family_members_with_points()
        if len(leaves) != res.count and not res.pending:
            print("Typst: " + str(len(leaves)) + " shapes for " + str(res.count) + " in the drawing; select() may be off")
        c = color if color is not None else WHITE
        for i in range(min(len(leaves), len(res.leaves))):
            info = res.leaves[i]
            leaf = leaves[i]
            if info.fill:
                leaf.set_fill(c if info.fill == "#000000" else info.fill, opacity=info.fo)
            else:
                leaf.set_fill(opacity=0)
            if info.stroke and info.sw > 0:
                leaf.set_stroke(c if info.stroke == "#000000" else info.stroke, width=0, opacity=info.so)
            else:
                leaf.set_stroke(width=0)
        h0 = self.height
        if height is None:
            if h0 > 0:
                self.scale(_TYPST_UNITS_PER_PT * font_size * SCALE_FACTOR_PER_FONT_POINT)
            self.initial_height = self.height / (font_size * SCALE_FACTOR_PER_FONT_POINT)
        else:
            if h0 > 0:
                self.scale(height / h0)
            self.initial_height = self.height / (font_size * SCALE_FACTOR_PER_FONT_POINT)
        # Typst's lines (fraction bars, roots, tables) keep their weight: a
        # stroke width in points, times units per point, in Manim's stroke units.
        units_per_pt = self.height / h0 if h0 > 0 else 1
        for i in range(min(len(leaves), len(res.leaves))):
            info = res.leaves[i]
            if stroke_width is not None:
                leaves[i].set_stroke(width=stroke_width)
            elif info.stroke and info.sw > 0:
                leaves[i].set_stroke(width=info.sw * units_per_pt * 100)

    @property
    def font_size(self):
        return self.height / self.initial_height / SCALE_FACTOR_PER_FONT_POINT

    @font_size.setter
    def font_size(self, value):
        if value <= 0:
            raise ValueError("font_size must be greater than 0.")
        if self.height > 0:
            self.scale(value / self.font_size)

    def select(self, key):
        """The parts with a label: a Typst label (<name>) or a MathTypst group
        ({{ expr : name }}); an int picks the unnamed groups, in order."""
        if self._typst.pending:
            return VGroup()   # not typeset yet (Studio's first, quick pass)
        name = key if isinstance(key, str) else "_grp-" + str(key)
        idx = self._typst.labels[name]
        if not idx:
            if not isinstance(key, str):
                raise IndexError("MathTypst has no group " + str(key))
            raise KeyError("no label '" + str(key) + "' in this Typst")
        leaves = self.family_members_with_points()
        return VGroup(*[leaves[i] for i in idx if i < len(leaves)])

    def __repr__(self):
        return type(self).__name__ + "(" + repr(self.typst_code) + ")"


class MathTypst(Typst):
    def __init__(self, math_expression, **kwargs):
        Typst.__init__(self, math_expression, _math=True, **kwargs)
