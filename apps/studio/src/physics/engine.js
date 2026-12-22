// A small 2D physics engine for the manim_physics port (rigid bodies, pendulums),
// on planck.js (Box2D). manim-physics uses pymunk; this mimics the parts it uses.
// Called from Python (the manim_physics prelude) with plain numbers and lists,
// so every function takes positional arguments and returns plain values.
import { World, Vec2, Circle, Polygon, Box, Edge, DistanceJoint } from "planck";

const STEP = 1 / 240;          // fixed sub-step (s): stable stacks and pendulum chains
const MAX_STEPS = 64;          // per frame, so a long frame can't freeze the page

class BodyHandle {
  constructor(world, body) { this.w = world; this.b = body; }
  x() { return this.b.getPosition().x; }
  y() { return this.b.getPosition().y; }
  angle() { return this.b.getAngle(); }
  vx() { return this.b.getLinearVelocity().x; }
  vy() { return this.b.getLinearVelocity().y; }
  angular_velocity() { return this.b.getAngularVelocity(); }
  mass() { return this.b.getMass(); }
  set_position(x, y) { this.b.setPosition(Vec2(+x, +y)); this.b.setAwake(true); }
  set_angle(a) { this.b.setAngle(+a); this.b.setAwake(true); }
  set_velocity(vx, vy) { this.b.setLinearVelocity(Vec2(+vx, +vy)); this.b.setAwake(true); }
  set_angular_velocity(w) { this.b.setAngularVelocity(+w); this.b.setAwake(true); }
  apply_impulse(ix, iy, px, py) {
    const p = px === undefined ? this.b.getWorldCenter() : Vec2(+px, +py);
    this.b.applyLinearImpulse(Vec2(+ix, +iy), p, true);
  }
  apply_force(fx, fy) { this.b.applyForceToCenter(Vec2(+fx, +fy), true); }
  sleep() { this.b.setAwake(false); }
  activate() { this.b.setAwake(true); }
  is_sleeping() { return !this.b.isAwake(); }
  is_static() { return this.b.isStatic(); }
  _fixture(shape, density, elasticity, friction) {
    this.b.createFixture(shape, { density: +density || 0, restitution: +elasticity, friction: +friction });
    if (this.b.isDynamic()) this.b.resetMassData();
    return this;
  }
  // Shapes, in the body's own coordinates.
  add_circle(r, ox, oy, density, elasticity, friction) { return this._fixture(new Circle(Vec2(+ox, +oy), Math.max(1e-3, +r)), density, elasticity, friction); }
  add_box(w, h, density, elasticity, friction) { return this._fixture(new Box(Math.max(1e-3, w / 2), Math.max(1e-3, h / 2)), density, elasticity, friction); }
  add_polygon(flat, density, elasticity, friction) {
    const pts = [];
    for (let i = 0; i + 1 < flat.length; i += 2) pts.push(Vec2(+flat[i], +flat[i + 1]));
    const hull = convexHull(pts);
    if (hull.length < 3) return this.add_box(0.05, 0.05, density, elasticity, friction);
    // Box2D polygons have at most 12 vertices: split bigger hulls into a fan of pieces.
    for (let i = 1; i < hull.length - 1; i += 10) {
      const piece = [hull[0], ...hull.slice(i, Math.min(hull.length, i + 11))];
      if (piece.length >= 3) this._fixture(new Polygon(piece), density, elasticity, friction);
    }
    return this;
  }
  add_segment(ax, ay, bx, by, elasticity, friction) { return this._fixture(new Edge(Vec2(+ax, +ay), Vec2(+bx, +by)), 0, elasticity, friction); }
}

function convexHull(points) {
  const p = points.slice().sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower = [], upper = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), q) <= 1e-12) lower.pop(); lower.push(q); }
  for (const q of p.slice().reverse()) { while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), q) <= 1e-12) upper.pop(); upper.push(q); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

class WorldHandle {
  constructor(gx, gy) {
    this.world = new World({ gravity: Vec2(+gx, +gy), allowSleep: true });
    this.acc = 0;
    this.ground = this.world.createBody();          // static body for pins and segments
    // pymunk multiplies the two shapes' elasticity and friction; Box2D doesn't by default.
    this.world.on("pre-solve", (contact) => {
      const a = contact.getFixtureA(), b = contact.getFixtureB();
      contact.setRestitution(a.getRestitution() * b.getRestitution());
      contact.setFriction(a.getFriction() * b.getFriction());
    });
  }
  set_gravity(gx, gy) { this.world.setGravity(Vec2(+gx, +gy)); }
  add_body(dynamic, x, y, angle) {
    const body = this.world.createBody({ type: dynamic ? "dynamic" : "static", position: Vec2(+x, +y), angle: +angle || 0 });
    return new BodyHandle(this, body);
  }
  static_body() { return new BodyHandle(this, this.ground); }
  // A rigid rod between two points (pymunk's PinJoint), each on a body or, with null, fixed in space.
  pin(a, b, ax, ay, bx, by) {
    const ba = a ? a.b : this.ground, bb = b ? b.b : this.ground;
    const pa = Vec2(+ax, +ay), pb = Vec2(+bx, +by);
    const length = Math.max(1e-3, Vec2.distance(pa, pb));
    this.world.createJoint(new DistanceJoint({ frequencyHz: 0, dampingRatio: 0, length, collideConnected: false }, ba, bb, pa, pb));
  }
  remove(body) { if (body && body.b !== this.ground) this.world.destroyBody(body.b); }
  step(dt) {
    this.acc += Math.min(+dt || 0, 0.25);
    let n = 0;
    while (this.acc >= STEP && n < MAX_STEPS) { this.world.step(STEP, 8, 3); this.acc -= STEP; n++; }
    if (n === MAX_STEPS) this.acc = 0;
  }
}

export function create_world(gx, gy) { return new WorldHandle(gx, gy); }
