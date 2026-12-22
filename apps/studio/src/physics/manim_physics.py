# manim_physics for Studio: a port of manim-physics 0.4 (MIT, Matheart and
# contributors, https://github.com/Matheart/manim-physics) to Wanim.
#
# Studio runs this before a scene that imports manim_physics. Same classes and
# methods as the original: Charge, ElectricField, Wire, MagneticField, Lens,
# Ray, SpaceScene (make_rigid_body, make_static_body, stop_rigidity),
# Pendulum, MultiPendulum, RadialWave, LinearWave, StandingWave.
# pymunk is replaced by a planck.js (Box2D) engine (__mp_engine), and
# shapely by a small polyline intersection.
from manim import *
import numpy as np
# `math` is a Wanim built-in; no `import math` here, because that import adds
# a line to the compiled code and would throw off error line numbers.


def _split_kwargs(kwargs, names):
    """Keyword-only options (RapydScript has no `*args, key=...`): (picked, rest)."""
    picked = {}
    rest = {}
    for k in kwargs.keys():
        if k in names:
            picked[k] = kwargs[k]
        else:
            rest[k] = kwargs[k]
    return picked, rest


def _init_native(self, Base, *args, **kwargs):
    """Base.__init__(self, ...) for a Wanim class, with keyword arguments mapped
    to its parameters the way a normal call maps them."""
    Object.assign(self, Base(*args, **kwargs))


def _xyz(p):
    return [float(p[0]), float(p[1]), float(p[2]) if len(p) > 2 else 0.0]


# ---------------------------------------------------------------- electrostatics
class Charge(VGroup):
    def __init__(self, magnitude=1, point=ORIGIN, add_glow=True, **kwargs):
        VGroup.__init__(self, **kwargs)
        self.magnitude = magnitude
        self.point = np.array(_xyz(point))
        self.radius = (abs(magnitude) * 0.4 if abs(magnitude) < 2 else 0.8) * 0.3

        if magnitude > 0:
            label = VGroup(
                Rectangle(width=0.32 * 1.1, height=0.006 * 1.1).set_z_index(1),
                Rectangle(width=0.006 * 1.1, height=0.32 * 1.1).set_z_index(1),
            )
            color = RED
            layer_colors = [RED_D, RED_A]
            layer_radius = 4
        else:
            label = Rectangle(width=0.27, height=0.003)
            color = BLUE
            layer_colors = ["#3399FF", "#66B2FF"]
            layer_radius = 2

        if add_glow:  # many rings of falling opacity look like a glow
            layer_num = 80
            color_list = color_gradient(layer_colors, layer_num)
            for i in range(layer_num):
                t0 = (i / layer_num) ** 2
                t1 = ((i + 1) / layer_num) ** 2
                opacity = 1500 * (1 - abs(t0 - 0.009) ** 0.0001)
                self.add(
                    Arc(
                        radius=layer_radius * ((0.5 + i) / layer_num) ** 2,
                        angle=TAU,
                        color=color_list[i],
                        stroke_width=101 * (t1 - t0) * layer_radius,
                        stroke_opacity=max(0, min(1, opacity)),
                    ).shift(self.point)
                )

        self.add(Dot(point=self.point, radius=self.radius, color=color))
        self.add(label.scale(self.radius / 0.3).shift(self.point))
        for mob in self.submobjects:
            mob.set_z_index(1)


class ElectricField(ArrowVectorField):
    def __init__(self, *charges, **kwargs):
        self.charges = charges
        positions = [_xyz(c.get_center()) for c in charges]
        magnitudes = [c.magnitude for c in charges]

        def field(p):
            x, y, z = float(p[0]), float(p[1]), float(p[2]) if len(p) > 2 else 0.0
            fx, fy, fz = 0.0, 0.0, 0.0
            for k in range(len(positions)):
                p0 = positions[k]
                rx, ry, rz = x - p0[0], y - p0[1], z - p0[2]
                dist = (rx * rx + ry * ry + rz * rz) ** 0.5
                if dist < 0.1:
                    return np.zeros(3)
                s = magnitudes[k] / dist ** 3     # mag / dist^2 * r / |r|
                fx += s * rx
                fy += s * ry
                fz += s * rz
            return np.array([fx, fy, fz])

        ArrowVectorField.__init__(self, field, **kwargs)


# ---------------------------------------------------------------- magnetostatics
class Wire(VMobject):
    def __init__(self, stroke, current=1, samples=16, **kwargs):
        VMobject.__init__(self, **kwargs)
        self.current = current
        self.samples = samples
        self.set_points(stroke.points)


class MagneticField(ArrowVectorField):
    def __init__(self, *wires, **kwargs):
        segments = []   # [x0, y0, z0, dx, dy, dz, current]
        for wire in wires:
            pts = [_xyz(wire.point_from_proportion(i / wire.samples)) for i in range(wire.samples + 1)]
            for k in range(len(pts) - 1):
                a, b = pts[k], pts[k + 1]
                segments.append([a[0], a[1], a[2], b[0] - a[0], b[1] - a[1], b[2] - a[2], wire.current])

        def field(p):
            x, y, z = float(p[0]), float(p[1]), float(p[2]) if len(p) > 2 else 0.0
            bx, by, bz = 0.0, 0.0, 0.0
            for sgm in segments:
                rx, ry, rz = x - sgm[0], y - sgm[1], z - sgm[2]
                dist = (rx * rx + ry * ry + rz * rz) ** 0.5
                if dist < 0.1:
                    return np.zeros(3)
                k = sgm[6] / dist ** 4
                dx, dy, dz = sgm[3], sgm[4], sgm[5]
                bx += (dy * rz - dz * ry) * k
                by += (dz * rx - dx * rz) * k
                bz += (dx * ry - dy * rx) * k
            return np.array([bx, by, bz])

        ArrowVectorField.__init__(self, field, **kwargs)


# ---------------------------------------------------------------- optics
def _polyline(vmob):
    return [_xyz(p) for p in vmob.points]


def intersection(vmob1, vmob2):
    """Intersection points of two curves (their control polygons, like shapely did)."""
    a, b = _polyline(vmob1), _polyline(vmob2)
    out = []
    for i in range(len(a) - 1):
        p, r = a[i], [a[i + 1][0] - a[i][0], a[i + 1][1] - a[i][1]]
        for j in range(len(b) - 1):
            q, s = b[j], [b[j + 1][0] - b[j][0], b[j + 1][1] - b[j][1]]
            den = r[0] * s[1] - r[1] * s[0]
            if abs(den) < 1e-12:
                continue
            qp = [q[0] - p[0], q[1] - p[1]]
            t = (qp[0] * s[1] - qp[1] * s[0]) / den
            u = (qp[0] * r[1] - qp[1] * r[0]) / den
            if 0 <= t <= 1 and 0 <= u <= 1:
                pt = [p[0] + t * r[0], p[1] + t * r[1], 0.0]
                if not any(abs(pt[0] - o[0]) < 1e-7 and abs(pt[1] - o[1]) < 1e-7 for o in out):
                    out.append(pt)
    return [np.array(o) for o in out]


def snell(i_ang, n):
    return np.arcsin(np.sin(i_ang) / n)


def antisnell(r_ang, n):
    return np.arcsin(np.sin(r_ang) * n)


class Lens(VMobject):
    def __init__(self, f, d, n=1.52, **kwargs):
        VMobject.__init__(self, **kwargs)
        self.f = f
        f = f * (50 / 7 * f if f > 0 else -50 / 7 * f)  # as in manim-physics
        if f > 0:
            r = ((n - 1) ** 2 * f * d / n) ** 0.5
        else:
            r = ((n - 1) ** 2 * -f * d / n) ** 0.5
        self.d = d
        self.n = n
        self.r = r
        if f > 0:
            a = Circle(radius=r).shift(RIGHT * (r - d / 2))
            b = Circle(radius=r).shift(LEFT * (r - d / 2))
            shape = Intersection(a, b)
        else:
            a = Circle(radius=r).shift(LEFT * (r + d / 2))
            b = Circle(radius=r).shift(RIGHT * (r + d / 2))
            shape = Difference(Difference(Square(side_length=2 * 0.7 * r), a), b)
        shape.insert_n_curves(50)
        self.set_points(shape.points)
        # Centres of curvature, kept as points so they follow shifts.
        self._ca = VectorizedPoint(a.get_center())
        self._cb = VectorizedPoint(b.get_center())
        self.add(self._ca, self._cb)

    def centers(self):
        return self._ca.get_center(), self._cb.get_center()


class Ray(Line):
    def __init__(self, start, direction, init_length=5, propagate=None, **kwargs):
        start = np.array(_xyz(start))
        direction = np.array(_xyz(direction))
        Line.__init__(self, start, start + direction * init_length, **kwargs)
        self.init_length = init_length
        self.propagated = False
        self.start = start
        self.end = start + direction * init_length
        if propagate:
            self.propagate(*propagate)

    def propagate(self, *lenses):
        for lens in self._sort_lens(lenses):
            hits = intersection(lens, self)
            if len(hits) == 0:
                continue
            hits = self._sort_intersections(hits)
            if not self.propagated:
                self.put_start_and_end_on(self.start, hits[1] if len(hits) > 1 else hits[0])
            else:
                pts = self.points
                self.set_points(pts[: len(pts) - 4])
                self.add_line_to(hits[1] if len(hits) > 1 else hits[0])
            self.end = hits[1] if len(hits) > 1 else hits[0]
            c0, c1 = lens.centers()
            i_ang = angle_of_vector(self.end - c0) - angle_of_vector(self.start - self.end)
            r_ang = snell(i_ang, lens.n) * (-1 if lens.f > 0 else 1)
            ref_ray = rotate_vector(c0 - self.end, r_ang)
            hits = intersection(lens, Line(self.end - ref_ray * self.init_length, self.end + ref_ray * self.init_length))
            if len(hits) < 2:
                self.propagated = True
                continue
            hits = self._sort_intersections(hits)
            self.add_line_to(hits[1])
            self.start = self.end
            self.end = hits[1]
            i_ang = angle_of_vector(self.end - c1) - angle_of_vector(self.start - self.end)
            if abs(np.sin(i_ang)) < 1 / lens.n:
                r_ang = antisnell(i_ang, lens.n) * (-1 if lens.f < 0 else 1)
                ref_ray = rotate_vector(c1 - self.end, r_ang) * (-1 if lens.f > 0 else 1)
                self.add_line_to(self.end + ref_ray * self.init_length)
                self.start = self.end
                self.end = self.get_end()
            self.propagated = True

    def _sort_lens(self, lenses):
        scored = []
        for lens in lenses:
            hits = intersection(self, lens)
            d = float(np.linalg.norm(hits[0] - self.start)) if len(hits) else 1e18
            scored.append([d, lens])
        scored.sort(key=lambda x: x[0])
        return [x[1] for x in scored]

    def _sort_intersections(self, hits):
        scored = [[float(np.linalg.norm(h - self.end)), h] for h in hits]
        scored.sort(key=lambda x: x[0])
        return [x[1] for x in scored]


# ---------------------------------------------------------------- rigid mechanics
class Space(Mobject):
    def __init__(self, gravity=(0, -9.81), **kwargs):
        Mobject.__init__(self, **kwargs)
        self.space = __mp_engine.create_world(float(gravity[0]), float(gravity[1]))


def _step(space, dt):
    space.space.step(dt)


def _simulate(b):
    x, y, angle = b.body.x(), b.body.y(), b.body.angle()
    b.rotate(angle - b._mp_angle, about_point=b._mp_origin)
    b.shift(np.array([x - b._mp_origin[0], y - b._mp_origin[1], 0]))
    b._mp_origin = np.array([x, y, 0])
    b._mp_angle = angle


def _vertices(mob):
    if hasattr(mob, "get_vertices"):
        try:
            v = mob.get_vertices()
            if len(v) >= 3:
                return [_xyz(p) for p in v]
        except Exception:
            pass
    return None


def get_shape(mob, body, origin, density, elasticity, friction):
    """Give the body the shape of the mobject (pymunk's shapes in manim-physics)."""
    ox, oy = float(origin[0]), float(origin[1])
    if isinstance(mob, Circle):
        body.add_circle(mob.width / 2, 0, 0, density, elasticity, friction)
        return
    if isinstance(mob, Line):
        s, e = _xyz(mob.get_start()), _xyz(mob.get_end())
        body.add_segment(s[0] - ox, s[1] - oy, e[0] - ox, e[1] - oy, elasticity, friction)
        return
    verts = _vertices(mob)
    if verts is not None:
        flat = []
        for v in verts:
            flat.append(v[0] - ox)
            flat.append(v[1] - oy)
        body.add_polygon(flat, density, elasticity, friction)
        return
    if isinstance(mob, VMobject) and len(mob.points) >= 2 and (mob.width < 1e-6 or mob.height < 1e-6):
        s, e = _xyz(mob.points[0]), _xyz(mob.points[len(mob.points) - 1])
        body.add_segment(s[0] - ox, s[1] - oy, e[0] - ox, e[1] - oy, elasticity, friction)
        return
    body.add_box(mob.width, mob.height, density, elasticity, friction)


class SpaceScene(Scene):
    GRAVITY = [0, -9.81]

    def setup(self):
        """Used internally."""
        self.space = Space(gravity=self.GRAVITY)
        self.add(self.space)
        self.space.add_updater(_step)

    def make_rigid_body(self, *mobs, **kwargs):
        """Make mobjects move with gravity and collisions (elasticity=0.8, density=1, friction=0.8)."""
        elasticity = kwargs.get("elasticity", 0.8)
        density = kwargs.get("density", 1)
        friction = kwargs.get("friction", 0.8)
        for mob in mobs:
            if hasattr(mob, "body") and mob.body is not None:
                if mob.body.is_sleeping():
                    mob.body.activate()
                continue
            self.add(mob)
            c = mob.get_center()
            mob._mp_origin = np.array([float(c[0]), float(c[1]), 0])
            mob._mp_angle = 0
            mob.body = self.space.space.add_body(True, float(c[0]), float(c[1]), 0)
            get_shape(mob, mob.body, mob._mp_origin, density, elasticity, friction)
            mob.spacescene = self
            mob.add_updater(_simulate)

    def make_static_body(self, *mobs, **kwargs):
        """Make mobjects solid for rigid bodies, but fixed in place (elasticity=1, friction=0.8)."""
        elasticity = kwargs.get("elasticity", 1)
        friction = kwargs.get("friction", 0.8)
        for mob in mobs:
            if isinstance(mob, VGroup) or isinstance(mob, Group):
                self.make_static_body(*mob.submobjects, elasticity=elasticity, friction=friction)
                continue
            mob.body = self.space.space.static_body()
            get_shape(mob, mob.body, [0, 0, 0], 0, elasticity, friction)

    def stop_rigidity(self, *mobs):
        """Freeze rigid bodies (they wake up again when something hits them)."""
        for mob in mobs:
            if isinstance(mob, VGroup) or isinstance(mob, Group):
                self.stop_rigidity(*mob.submobjects)
            if hasattr(mob, "body") and mob.body is not None:
                mob.body.sleep()


# ---------------------------------------------------------------- pendulums
class MultiPendulum(VGroup):
    def __init__(self, *bobs, **kwargs):
        opts, rest = _split_kwargs(kwargs, ["pivot_point", "rod_style", "bob_style"])
        VGroup.__init__(self, **rest)
        rod_style = opts.get("rod_style", None) or {}
        bob_style = opts.get("bob_style", None) or {"radius": 0.1, "color": ORANGE, "fill_opacity": 1}
        self.pivot_point = np.array(_xyz(opts.get("pivot_point", UP * 2)))
        self.bobs = VGroup(*[Circle(**bob_style).move_to(np.array(_xyz(p))) for p in bobs])
        self.rods = VGroup(Line(self.pivot_point, self.bobs[0].get_center(), **rod_style))
        for i in range(len(bobs) - 1):
            self.rods.add(Line(self.bobs[i].get_center(), self.bobs[i + 1].get_center(), **rod_style))
        self.add(self.rods, self.bobs)

    def start_swinging(self):
        """Start swinging (after SpaceScene.make_rigid_body(*pendulum.bobs))."""
        scene = self.bobs[0].spacescene
        world = scene.space.space
        bobs = self.bobs.submobjects
        prev = None
        prev_point = self.pivot_point
        for i in range(len(bobs)):
            c = bobs[i].get_center()
            world.pin(bobs[i].body, prev.body if prev is not None else None,
                      float(c[0]), float(c[1]), float(prev_point[0]), float(prev_point[1]))
            prev = bobs[i]
            prev_point = c
        pivot = self.pivot_point

        def redraw(rods):
            pts = [pivot] + [b.get_center() for b in bobs]
            for k in range(len(rods.submobjects)):
                rods.submobjects[k].put_start_and_end_on(pts[k], pts[k + 1])

        self._redraw = redraw
        self.rods.add_updater(redraw)

    def end_swinging(self):
        """Stop swinging."""
        self.bobs[0].spacescene.stop_rigidity(self.bobs)


class Pendulum(MultiPendulum):
    def __init__(self, length=3.5, initial_theta=0.3, pivot_point=UP * 2, rod_style=None, bob_style=None, **kwargs):
        self.length = length
        pivot = np.array(_xyz(pivot_point))
        point = pivot + RIGHT * np.sin(initial_theta) * length + DOWN * np.cos(initial_theta) * length
        MultiPendulum.__init__(
            self, point, pivot_point=pivot, rod_style=rod_style,
            bob_style=bob_style or {"radius": 0.25, "color": ORANGE, "fill_opacity": 1}, **kwargs
        )


# ---------------------------------------------------------------- waves
class RadialWave(Surface):
    def __init__(self, *sources, **kwargs):
        opts, kwargs = _split_kwargs(kwargs, ["wavelength", "period", "amplitude", "x_range", "y_range"])
        self.wavelength = opts.get("wavelength", 1)
        self.period = opts.get("period", 1)
        self.amplitude = opts.get("amplitude", 0.1)
        self.time = 0
        self.kwargs = kwargs
        self.sources = [_xyz(s) for s in sources]
        self.x_range = opts.get("x_range", None) or [-5, 5]
        self.y_range = opts.get("y_range", None) or [-5, 5]
        _init_native(
            self, Surface, lambda u, v: np.array([u, v, self._wave_z(u, v)]),
            u_range=self.x_range, v_range=self.y_range, **kwargs
        )

    def _wave_z(self, u, v):
        z = 0
        k = 2 * PI / self.wavelength
        w = 2 * PI * self.time / self.period
        for s in self.sources:
            z += self.amplitude * math.sin(k * math.sqrt((u - s[0]) ** 2 + (v - s[1]) ** 2) - w)
        return z

    def _update_wave(self, mob, dt):
        # Move the existing faces' corners (manim-physics rebuilt the whole
        # Surface every frame, too slow to play live).
        self.time += dt
        for face in mob.submobjects:
            new = []
            for p in face.points:
                x, y = float(p[0]), float(p[1])
                new.append([x, y, self._wave_z(x, y)])
            if len(new):
                face.set_points(new)

    def start_wave(self):
        """Animate the wave."""
        me = self

        def update(mob, dt):   # a plain function: Wanim calls updaters unbound
            me._update_wave(mob, dt)

        self._wave_updater = update
        self.add_updater(update)

    def stop_wave(self):
        """Stop animating the wave."""
        if getattr(self, "_wave_updater", None) is not None:
            self.remove_updater(self._wave_updater)
            self._wave_updater = None


class LinearWave(RadialWave):
    def __init__(self, wavelength=1, period=1, amplitude=0.1, x_range=None, y_range=None, **kwargs):
        RadialWave.__init__(
            self, ORIGIN, wavelength=wavelength, period=period, amplitude=amplitude,
            x_range=x_range, y_range=y_range, **kwargs
        )

    def _wave_z(self, u, v):
        return self.amplitude * math.sin((2 * PI / self.wavelength) * u - 2 * PI * self.time / self.period)


class StandingWave(VMobject):
    """A 2D standing wave (a VMobject; manim-physics made it a ParametricFunction)."""

    def __init__(self, n=2, length=4, period=1, amplitude=1, **kwargs):
        VMobject.__init__(self, **kwargs)
        self.n = n
        self.length = length
        self.period = period
        self.amplitude = amplitude
        self.time = 0
        self.set_points(self._curve().points)
        self.shift(LEFT * (self.length / 2))

    def _curve(self):
        return ParametricFunction(
            lambda t: np.array([
                t,
                self.amplitude * np.sin(self.n * PI * t / self.length) * np.cos(2 * PI * self.time / self.period),
                0,
            ]),
            t_range=[0, self.length],
        )

    def _update_wave(self, mob, dt):
        self.time += dt
        mob.set_points(self._curve().shift(self.wave_center + LEFT * (self.length / 2)).points)

    def start_wave(self):
        """Animate the wave."""
        self.wave_center = self.get_center()
        me = self

        def update(mob, dt):
            me._update_wave(mob, dt)

        self._wave_updater = update
        self.add_updater(update)

    def stop_wave(self):
        """Stop animating the wave."""
        if getattr(self, "_wave_updater", None) is not None:
            self.remove_updater(self._wave_updater)
            self._wave_updater = None
