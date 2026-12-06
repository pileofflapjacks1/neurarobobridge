/**
 * Canvas renderer for the NeuraRoboBridge demo.
 *
 * Two views:
 *  - "scene": a 2.5D perspective lab. The arm backend shows an articulated
 *    6-DOF-style arm driven by the sim joints; the humanoid backend shows a
 *    generic biped plus a simulated human operator, goals, a door and a
 *    hand-over parcel; the drone backend shows a generic quadrotor in a
 *    geofenced flight cage with its launch pad, altitude stem and envelope.
 *  - "schema": a top-down engineering plot (workspace, keep-out, trail; for
 *    the drone also the geofence and an altitude gauge with floor/ceiling).
 *
 * Everything here is visual only: no command leaves this file.
 * Generic shapes, not modelled on any commercial robot.
 */

import type { DroneTelemetry, ProximityCapsule, RobotState, Zone3 } from "neurarobobridge";

export type VizMode = "scene" | "schema";
export type Backend = "simulated-arm" | "simulated-humanoid" | "simulated-drone";

/** Drone safety envelope drawn in the drone scene and top-down view. */
export interface DroneEnvelope {
  fence: Zone3;
  minAltitude: number;
  maxAltitude: number;
}

export interface VizContext {
  backend: Backend;
  connected: boolean;
  controlEnabled: boolean;
  estop: boolean;
  /** Current or just-finished skill. */
  skill: { name: string; status: string; progress: number; step: number; steps: number } | null;
  /** First pending confirmation, if any. */
  pending: { task: string } | null;
  /** Base goal for go_to / follow_me (world, meters). */
  goal: { x: number; y: number } | null;
  /** Human proximity capsules from the safety config (world, meters). */
  proximity: ProximityCapsule[];
  /** Keep-out zones from the safety config (world, meters; drawn as floor footprints). */
  keepOut: Zone3[];
  /** Drone envelope (drone backend only). */
  droneEnvelope?: DroneEnvelope | null;
}

/** Drone telemetry from a state (the sim publishes it as meta.drone). */
function droneOf(state: RobotState): DroneTelemetry | null {
  const d = state.meta?.drone as DroneTelemetry | undefined;
  return d && typeof d.flightState === "string" ? d : null;
}

/** Resolved shells of a proximity capsule, with the policy's defaults. */
interface ProxShells {
  id: string;
  c: V3;
  body: number;
  hard: number;
  soft: number;
  maxSpeed: number;
}
function proxShells(p: ProximityCapsule): ProxShells {
  const body = p.radius ?? 0.3;
  const hard = body + (p.minClearance ?? 0.15);
  return {
    id: p.id,
    c: { x: p.center.x, y: p.center.y, z: p.center.z },
    body,
    hard,
    soft: p.softRadius ?? hard + 0.25,
    maxSpeed: p.maxSpeed ?? 0.25,
  };
}

// ─── Vector math ───────────────────────────────────────────
interface V3 {
  x: number;
  y: number;
  z: number;
}
const v3 = (x: number, y: number, z: number): V3 => ({ x, y, z });
const add = (a: V3, b: V3): V3 => v3(a.x + b.x, a.y + b.y, a.z + b.z);
const sub = (a: V3, b: V3): V3 => v3(a.x - b.x, a.y - b.y, a.z - b.z);
const mul = (a: V3, k: number): V3 => v3(a.x * k, a.y * k, a.z * k);
const dot = (a: V3, b: V3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a: V3): number => Math.hypot(a.x, a.y, a.z);
const cross = (a: V3, b: V3): V3 =>
  v3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const norm = (a: V3): V3 => {
  const l = len(a);
  return l > 1e-9 ? mul(a, 1 / l) : v3(0, 0, 0);
};
const mix3 = (a: V3, b: V3, t: number): V3 =>
  v3(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t);
const rotZ = (a: V3, yaw: number): V3 => {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return v3(a.x * c - a.y * s, a.x * s + a.y * c, a.z);
};

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}
function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}
function angleLerp(a: number, b: number, t: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

// ─── Colour ────────────────────────────────────────────────
const COL = {
  accent: "#3dd6c6",
  ok: "#5ddea0",
  warn: "#f0b429",
  danger: "#ff5d6c",
  violet: "#a594ff",
  text: "#e7eef7",
  muted: "#8aa0b8",
  dim: "#5a6f85",
};

function hexRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.replace(/./g, (c) => c + c) : h.slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
/** amt > 0 mixes toward white, amt < 0 toward black. */
function tone(hex: string, amt: number): string {
  const [r, g, b] = hexRgb(hex);
  const t = Math.abs(amt);
  const to = amt >= 0 ? 255 : 0;
  return `rgb(${Math.round(lerp(r, to, t))},${Math.round(lerp(g, to, t))},${Math.round(lerp(b, to, t))})`;
}
function rgba(hex: string, a: number): string {
  const [r, g, b] = hexRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}
function mixHex(a: string, b: string, t: number): string {
  const A = hexRgb(a);
  const B = hexRgb(b);
  const h = (i: 0 | 1 | 2) => Math.round(lerp(A[i], B[i], t)).toString(16).padStart(2, "0");
  return `#${h(0)}${h(1)}${h(2)}`;
}

// ─── Camera ────────────────────────────────────────────────
interface Camera {
  pos: V3;
  f: V3;
  r: V3;
  u: V3;
  focal: number;
  cx: number;
  cy: number;
  sinPitch: number;
}
interface P2 {
  x: number;
  y: number;
  /** pixels per meter at this depth */
  s: number;
  /** depth along view axis */
  d: number;
}

function makeCamera(
  target: V3,
  yawDeg: number,
  pitchDeg: number,
  dist: number,
  focal: number,
  cx: number,
  cy: number
): Camera {
  const y = (yawDeg * Math.PI) / 180;
  const p = (pitchDeg * Math.PI) / 180;
  const f = v3(Math.cos(p) * Math.cos(y), Math.cos(p) * Math.sin(y), -Math.sin(p));
  const r = v3(Math.sin(y), -Math.cos(y), 0);
  const u = cross(r, f);
  return { pos: sub(target, mul(f, dist)), f, r, u, focal, cx, cy, sinPitch: Math.sin(p) };
}

function project(cam: Camera, p: V3): P2 {
  const d = sub(p, cam.pos);
  const zc = Math.max(0.05, dot(d, cam.f));
  return {
    x: cam.cx + (cam.focal * dot(d, cam.r)) / zc,
    y: cam.cy - (cam.focal * dot(d, cam.u)) / zc,
    s: cam.focal / zc,
    d: zc,
  };
}

// ─── Primitives ────────────────────────────────────────────
type Ctx = CanvasRenderingContext2D;
interface Item {
  d: number;
  draw: () => void;
}

/** Shaded tapered capsule between two projected points. */
function capsule(ctx: Ctx, a: P2, b: P2, ra: number, rb: number, color: string, outline = true): void {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L = Math.hypot(dx, dy) || 1e-6;
  const nx = -dy / L;
  const ny = dx / L;
  const th = Math.atan2(ny, nx);
  const lit = ny < 0 ? 1 : -1;
  const rm = Math.max(ra, rb);
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const g = ctx.createLinearGradient(
    mx + nx * rm * lit,
    my + ny * rm * lit,
    mx - nx * rm * lit,
    my - ny * rm * lit
  );
  g.addColorStop(0, tone(color, 0.42));
  g.addColorStop(0.28, tone(color, 0.12));
  g.addColorStop(0.62, color);
  g.addColorStop(1, tone(color, -0.55));
  ctx.beginPath();
  ctx.moveTo(a.x + nx * ra, a.y + ny * ra);
  ctx.lineTo(b.x + nx * rb, b.y + ny * rb);
  ctx.arc(b.x, b.y, rb, th, th - Math.PI, true);
  ctx.lineTo(a.x - nx * ra, a.y - ny * ra);
  ctx.arc(a.x, a.y, ra, th + Math.PI, th, true);
  ctx.closePath();
  ctx.fillStyle = g;
  ctx.fill();
  if (outline) {
    ctx.strokeStyle = "rgba(0,0,0,0.35)";
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

function ball(ctx: Ctx, p: P2, r: number, color: string, ring?: string): void {
  const g = ctx.createRadialGradient(p.x - r * 0.35, p.y - r * 0.4, r * 0.08, p.x, p.y, r);
  g.addColorStop(0, tone(color, 0.5));
  g.addColorStop(0.55, color);
  g.addColorStop(1, tone(color, -0.55));
  ctx.beginPath();
  ctx.arc(p.x, p.y, Math.max(0.5, r), 0, Math.PI * 2);
  ctx.fillStyle = g;
  ctx.fill();
  if (ring) {
    ctx.strokeStyle = ring;
    ctx.lineWidth = Math.max(1, r * 0.22);
    ctx.beginPath();
    ctx.arc(p.x, p.y, r * 0.62, 0, Math.PI * 2);
    ctx.stroke();
  }
}

const LIGHT = norm(v3(-0.35, -0.45, 0.82));

interface BoxOpts {
  glow?: string;
  edge?: string;
  alpha?: number;
}

/** Oriented box: draws only the faces turned to the camera. Returns item. */
function boxItem(
  ctx: Ctx,
  cam: Camera,
  c: V3,
  axes: [V3, V3, V3],
  half: [number, number, number],
  color: string,
  opts: BoxOpts = {}
): Item {
  return {
    d: project(cam, c).d,
    draw: () => {
      const [ax, ay, az] = axes;
      const corner = (sx: number, sy: number, sz: number) =>
        add(c, add(mul(ax, sx * half[0]), add(mul(ay, sy * half[1]), mul(az, sz * half[2]))));
      const faces: Array<{ n: V3; pts: V3[] }> = [
        { n: ax, pts: [corner(1, -1, -1), corner(1, 1, -1), corner(1, 1, 1), corner(1, -1, 1)] },
        { n: mul(ax, -1), pts: [corner(-1, 1, -1), corner(-1, -1, -1), corner(-1, -1, 1), corner(-1, 1, 1)] },
        { n: ay, pts: [corner(1, 1, -1), corner(-1, 1, -1), corner(-1, 1, 1), corner(1, 1, 1)] },
        { n: mul(ay, -1), pts: [corner(-1, -1, -1), corner(1, -1, -1), corner(1, -1, 1), corner(-1, -1, 1)] },
        { n: az, pts: [corner(-1, -1, 1), corner(1, -1, 1), corner(1, 1, 1), corner(-1, 1, 1)] },
        { n: mul(az, -1), pts: [corner(-1, -1, -1), corner(-1, 1, -1), corner(1, 1, -1), corner(1, -1, -1)] },
      ];
      ctx.save();
      if (opts.alpha !== undefined) ctx.globalAlpha *= opts.alpha;
      if (opts.glow) {
        ctx.shadowColor = opts.glow;
        ctx.shadowBlur = 14;
      }
      for (const face of faces) {
        const fc = mul(face.pts.reduce((s, p) => add(s, p), v3(0, 0, 0)), 0.25);
        if (dot(face.n, sub(cam.pos, fc)) <= 0) continue;
        const k = 0.42 + 0.58 * Math.max(0, dot(face.n, LIGHT));
        const pp = face.pts.map((p) => project(cam, p));
        ctx.beginPath();
        pp.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
        ctx.closePath();
        ctx.fillStyle = tone(color, (k - 0.72) * 1.25);
        ctx.fill();
        ctx.strokeStyle = opts.edge ?? "rgba(255,255,255,0.07)";
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.restore();
    },
  };
}

/** Vertical cylinder (pedestal style). */
function cylinderItem(ctx: Ctx, cam: Camera, base: V3, r: number, h: number, color: string, band?: string): Item {
  return {
    d: project(cam, add(base, v3(0, 0, h / 2))).d,
    draw: () => {
      const b = project(cam, base);
      const t = project(cam, add(base, v3(0, 0, h)));
      const rxB = r * b.s;
      const ryB = rxB * cam.sinPitch;
      const rxT = r * t.s;
      const ryT = rxT * cam.sinPitch;
      const g = ctx.createLinearGradient(b.x - rxB, 0, b.x + rxB, 0);
      g.addColorStop(0, tone(color, 0.25));
      g.addColorStop(0.35, tone(color, 0.1));
      g.addColorStop(0.7, color);
      g.addColorStop(1, tone(color, -0.6));
      ctx.beginPath();
      ctx.ellipse(b.x, b.y, rxB, ryB, 0, 0, Math.PI);
      ctx.lineTo(t.x - rxT, t.y);
      ctx.ellipse(t.x, t.y, rxT, ryT, 0, Math.PI, 0, true);
      ctx.closePath();
      ctx.fillStyle = g;
      ctx.fill();
      if (band) {
        const m = project(cam, add(base, v3(0, 0, h * 0.62)));
        const rx = r * m.s * 1.005;
        ctx.strokeStyle = band;
        ctx.lineWidth = Math.max(1.5, r * m.s * 0.12);
        ctx.beginPath();
        ctx.ellipse(m.x, m.y, rx, rx * cam.sinPitch, 0, 0, Math.PI);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.ellipse(t.x, t.y, rxT, ryT, 0, 0, Math.PI * 2);
      ctx.fillStyle = tone(color, 0.22);
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.12)";
      ctx.lineWidth = 1;
      ctx.stroke();
    },
  };
}

function floorShadow(ctx: Ctx, cam: Camera, c: V3, rx: number, ry: number, alpha = 0.5): void {
  const p = project(cam, v3(c.x, c.y, 0));
  const sx = rx * p.s;
  const sy = Math.max(2, ry * p.s * cam.sinPitch * 1.4);
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.scale(1, sy / sx);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, sx);
  g.addColorStop(0, `rgba(0,0,0,${alpha})`);
  g.addColorStop(0.6, `rgba(0,0,0,${alpha * 0.45})`);
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, sx, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function floorCirclePath(ctx: Ctx, cam: Camera, c: V3, r: number, n = 56): void {
  ctx.beginPath();
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    const p = project(cam, v3(c.x + Math.cos(a) * r, c.y + Math.sin(a) * r, c.z));
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  ctx.closePath();
}

function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

const FONT_SANS = "IBM Plex Sans, system-ui, sans-serif";
const FONT_MONO = "IBM Plex Mono, ui-monospace, monospace";

/** Glass pill with optional status dot. Returns width. */
function pill(
  ctx: Ctx,
  x: number,
  y: number,
  text: string,
  color: string,
  opts: { dot?: boolean; align?: "left" | "right"; bg?: string; size?: number } = {}
): number {
  const size = opts.size ?? 11;
  ctx.font = `600 ${size}px ${FONT_MONO}`;
  const tw = ctx.measureText(text).width;
  const padX = 10;
  const dotW = opts.dot ? 14 : 0;
  const w = tw + padX * 2 + dotW;
  const h = size + 12;
  const left = opts.align === "right" ? x - w : x;
  roundRect(ctx, left, y, w, h, h / 2);
  ctx.fillStyle = opts.bg ?? "rgba(8, 13, 20, 0.72)";
  ctx.fill();
  ctx.strokeStyle = rgba(color, 0.45);
  ctx.lineWidth = 1;
  ctx.stroke();
  if (opts.dot) {
    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = 8;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(left + padX + 3.5, y + h / 2, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.fillStyle = color;
  ctx.textBaseline = "middle";
  ctx.fillText(text, left + padX + dotW, y + h / 2 + 0.5);
  ctx.textBaseline = "alphabetic";
  return w;
}

// ─── IK helpers ────────────────────────────────────────────
function solveTwoBone(root: V3, target: V3, a: number, b: number, pole: V3): { mid: V3; end: V3 } {
  const d = sub(target, root);
  const dist = len(d);
  const dl = clamp(dist, Math.abs(a - b) + 0.02, (a + b) * 0.998);
  const dir = dist > 1e-6 ? mul(d, 1 / dist) : v3(0, 0, -1);
  const end = add(root, mul(dir, dl));
  const cosA = clamp((a * a + dl * dl - b * b) / (2 * a * dl), -1, 1);
  const sinA = Math.sqrt(1 - cosA * cosA);
  let pp = sub(pole, mul(dir, dot(pole, dir)));
  if (len(pp) < 1e-6) pp = Math.abs(dir.z) < 0.9 ? v3(0, 0, 1) : v3(1, 0, 0);
  pp = norm(pp);
  return { mid: add(root, add(mul(dir, a * cosA), mul(pp, a * sinA))), end };
}

const ARM_L = 0.25;
const ARM_SHOULDER_Z = 0.3;

/** Mirror of the sim's simplified planar IK, for when joints are not in the state. */
function armIk(p: V3): [number, number, number] {
  const yaw = Math.atan2(p.y, p.x);
  const r = Math.hypot(p.x, p.y);
  const zOff = p.z - ARM_SHOULDER_Z;
  const d = clamp(Math.hypot(r, zOff), 0.01, 2 * ARM_L - 0.01);
  const cosE = clamp((d * d - 2 * ARM_L * ARM_L) / (2 * ARM_L * ARM_L), -1, 1);
  const elbow = Math.acos(cosE);
  const alpha = Math.atan2(zOff, r);
  const beta = Math.acos(clamp(d / (2 * ARM_L), -1, 1));
  return [yaw, alpha + beta, -(Math.PI - elbow)];
}

// ─── Rig (humanoid robot + human) ──────────────────────────
interface RigStyle {
  human: boolean;
  shell: string;
  dark: string;
  limb: string;
  leg: string;
  accent: string;
  skin: string;
  hair: string;
  glow: number;
}
interface RigInput {
  base: V3;
  yaw: number;
  gait: number;
  gaitAmt: number;
  t: number;
  /** World target for the +y hand. */
  reachL: V3 | null;
  /** World target for the -y hand. */
  reachR: V3 | null;
  grip: number;
}
interface RigOut {
  head: V3;
  handL: V3;
  handR: V3;
}

function buildRig(ctx: Ctx, cam: Camera, items: Item[], inp: RigInput, st: RigStyle): RigOut {
  const { base, yaw, gait, gaitAmt, t } = inp;
  const W = (x: number, y: number, z: number): V3 => add(base, rotZ(v3(x, y, z), yaw));
  // Crouch when the hand target is below comfortable reach.
  let crouch = 0;
  if (!st.human && inp.reachL) {
    const need = len(sub(inp.reachL, W(0, 0.225, 1.37)));
    crouch = clamp((need - 0.6) * 0.8, 0, 0.28);
  }
  const bob = -0.016 * Math.cos(gait * 2) * gaitAmt + 0.004 * Math.sin(t * 1.7) - crouch;
  const P = (p: V3) => project(cam, p);
  const ax = rotZ(v3(1, 0, 0), yaw);
  const ay = rotZ(v3(0, 1, 0), yaw);
  const az = v3(0, 0, 1);
  const axes: [V3, V3, V3] = [ax, ay, az];
  const camSees = (n: V3, at: V3) => dot(n, sub(cam.pos, at)) > 0;

  const cap = (a: V3, b: V3, ra: number, rb: number, color: string) => {
    const pa = P(a);
    const pb = P(b);
    items.push({
      d: P(mix3(a, b, 0.5)).d,
      draw: () => capsule(ctx, pa, pb, ra * pa.s, rb * pb.s, color),
    });
  };
  const sph = (c: V3, r: number, color: string, ring?: string, bias = 0) => {
    const pc = P(c);
    items.push({ d: pc.d + bias, draw: () => ball(ctx, pc, r * pc.s, color, ring) });
  };

  // Shadow is pushed far so it draws first.
  items.push({
    d: 1e6 - 1,
    draw: () => floorShadow(ctx, cam, base, st.human ? 0.3 : 0.36, 0.22, 0.55),
  });

  // Legs
  const hipZ = 0.9 + bob;
  for (const side of [1, -1] as const) {
    const ph = gait + (side > 0 ? 0 : Math.PI);
    const footX = Math.sin(ph) * 0.17 * gaitAmt;
    const lift = Math.max(0, Math.cos(ph)) * 0.08 * gaitAmt;
    const hip = W(0, 0.1 * side, hipZ);
    const ankle = W(footX, 0.11 * side, 0.085 + lift);
    const seg = st.human ? 0.415 : 0.42;
    const { mid: knee } = solveTwoBone(hip, ankle, seg, seg, ax);
    const legCol = st.human ? st.leg : st.limb;
    cap(hip, knee, st.human ? 0.075 : 0.062, st.human ? 0.06 : 0.05, legCol);
    if (!st.human) sph(knee, 0.052, st.dark, rgba(st.accent, 0.5 * st.glow + 0.15), -0.001);
    cap(knee, ankle, st.human ? 0.058 : 0.05, st.human ? 0.045 : 0.04, legCol);
    const foot = add(ankle, add(mul(ax, 0.045), v3(0, 0, -0.04)));
    items.push(
      boxItem(ctx, cam, foot, axes, [0.105, 0.048, 0.036], st.human ? "#2a2f3a" : st.dark)
    );
  }

  // Pelvis + torso
  if (st.human) {
    cap(W(0, 0, 0.98 + bob), W(0, 0, 1.3 + bob), 0.125, 0.14, st.shell);
    cap(W(0, -0.15, 1.37 + bob), W(0, 0.15, 1.37 + bob), 0.06, 0.06, st.shell);
  } else {
    items.push(boxItem(ctx, cam, W(0, 0, 0.97 + bob), axes, [0.09, 0.14, 0.06], st.dark));
    cap(W(0, 0, 1.0 + bob), W(0, 0, 1.1 + bob), 0.06, 0.06, st.dark);
    const torsoC = W(0, 0, 1.25 + bob);
    items.push(boxItem(ctx, cam, torsoC, axes, [0.11, 0.17, 0.165], st.shell));
    // Chest light (only when the chest faces us)
    const chestC = W(0.114, 0, 1.28 + bob);
    if (camSees(ax, chestC)) {
      const chest = boxItem(ctx, cam, chestC, axes, [0.006, 0.07, 0.055], st.accent, {
        glow: rgba(st.accent, 0.9 * st.glow),
        alpha: 0.35 + 0.65 * st.glow,
      });
      items.push({ d: P(torsoC).d - 0.12, draw: chest.draw });
    }
  }

  // Neck + head
  const headC = W(0.01, 0, 1.585 + bob);
  if (st.human) {
    const neckA = W(0, 0, 1.4 + bob);
    const neckB = W(0.01, 0, 1.49 + bob);
    const pna = P(neckA);
    const pnb = P(neckB);
    items.push({ d: P(headC).d + 0.03, draw: () => capsule(ctx, pna, pnb, 0.042 * pna.s, 0.04 * pnb.s, st.skin) });
    const hairC = W(-0.018, 0, 1.6 + bob);
    const ph = P(headC);
    const phair = P(hairC);
    items.push({ d: ph.d + 0.02, draw: () => ball(ctx, phair, 0.1 * phair.s, st.hair) });
    items.push({
      d: ph.d,
      draw: () => {
        ball(ctx, ph, 0.106 * ph.s, st.skin);
        // Headset band (consumer-style wearable, not an implant)
        const r = 0.106 * ph.s;
        ctx.save();
        ctx.strokeStyle = rgba(st.accent, 0.55 + 0.45 * st.glow);
        ctx.shadowColor = st.accent;
        ctx.shadowBlur = 6 * st.glow;
        ctx.lineWidth = Math.max(1.5, r * 0.16);
        ctx.beginPath();
        ctx.ellipse(ph.x, ph.y - r * 0.12, r * 1.04, r * 0.62, 0, Math.PI * 1.02, Math.PI * 1.98);
        ctx.stroke();
        ctx.fillStyle = st.accent;
        ctx.beginPath();
        ctx.arc(ph.x - r * 0.98, ph.y - r * 0.1, r * 0.16, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      },
    });
  } else {
    cap(W(0, 0, 1.41 + bob), W(0, 0, 1.49 + bob), 0.038, 0.038, st.dark);
    items.push(boxItem(ctx, cam, headC, axes, [0.092, 0.084, 0.1], st.shell));
    const visorC = W(0.098, 0, 1.6 + bob);
    if (camSees(ax, visorC)) {
      const visor = boxItem(ctx, cam, visorC, axes, [0.006, 0.07, 0.026], st.accent, {
        glow: rgba(st.accent, st.glow),
        alpha: 0.45 + 0.55 * st.glow,
      });
      items.push({ d: P(headC).d - 0.11, draw: visor.draw });
    }
  }

  // Arms
  const hands: Record<string, V3> = {};
  for (const side of [1, -1] as const) {
    const sh = W(0, (st.human ? 0.2 : 0.225) * side, 1.37 + bob);
    const ph = gait + (side > 0 ? Math.PI : 0);
    const idle = W(-0.02 + Math.sin(ph) * 0.13 * gaitAmt, 0.26 * side, 0.7 + bob + Math.abs(Math.sin(ph)) * 0.03 * gaitAmt);
    const reach = side > 0 ? inp.reachL : inp.reachR;
    const target = reach ?? idle;
    const pole = add(mul(ax, -0.7), add(mul(ay, 0.45 * side), v3(0, 0, -0.6)));
    const seg = st.human ? 0.29 : 0.31;
    const { mid: elbow, end: hand } = solveTwoBone(sh, target, seg, seg, pole);
    hands[side > 0 ? "L" : "R"] = hand;
    if (st.human) {
      cap(sh, elbow, 0.055, 0.048, st.shell);
      cap(elbow, hand, 0.046, 0.038, st.shell);
      sph(hand, 0.042, st.skin, undefined, -0.002);
    } else {
      sph(sh, 0.07, st.shell, undefined, 0.002);
      cap(sh, elbow, 0.046, 0.04, st.limb);
      sph(elbow, 0.044, st.dark, rgba(st.accent, 0.5 * st.glow + 0.15), -0.001);
      cap(elbow, hand, 0.04, 0.034, st.limb);
      // Hand + fingers (gripper open drives spread)
      const fdir = norm(sub(hand, elbow));
      const grip = side > 0 ? inp.grip : 1;
      const closed = grip < 0.35;
      const handCol = closed ? COL.warn : st.dark;
      sph(hand, 0.042, handCol, undefined, -0.003);
      const sideV = norm(cross(fdir, v3(0, 0, 1)));
      for (let i = -1; i <= 1; i++) {
        const spread = lerp(0.006, 0.03, grip) * i;
        const tip = add(hand, add(mul(fdir, lerp(0.045, 0.075, grip)), mul(sideV, spread)));
        const tipC = add(tip, v3(0, 0, closed ? -0.02 : 0));
        cap(add(hand, mul(fdir, 0.02)), tipC, 0.012, 0.01, closed ? tone(COL.warn, -0.2) : st.limb);
      }
    }
  }

  return { head: headC, handL: hands.L ?? base, handR: hands.R ?? base };
}

// ─── Renderer ──────────────────────────────────────────────
interface Pulse {
  t0: number;
  ok: boolean;
  label: string;
}

const ARM_TABLES = [
  { c: v3(0.36, 0.08, 0), half: 0.11, top: 0.14, label: "pick" },
  { c: v3(-0.25, 0.12, 0), half: 0.1, top: 0.14, label: "place" },
];
const CUBE_HALF = 0.032;

export class RobotViz {
  private ctx: Ctx;
  private dpr = 1;
  private W = 900;
  private H = 470;
  private last = performance.now();
  /** Decorative animation clock (pulses, dashes, idle sway); frozen under reduced motion. */
  private t = 0;
  private reducedMotion = false;

  // Smoothed display state
  private joints: [number, number, number] | null = null;
  private ee: V3 | null = null;
  private base = v3(0, 0, 0);
  private yaw = 0;
  private grip = 1;
  private gait = 0;
  private gaitAmt = 0;
  private camX = 0.3;
  private trail: V3[] = [];

  // Props
  private cube = { p: v3(0.36, 0.08, 0.14 + CUBE_HALF), vz: 0, held: false };
  private human = { p: v3(1.5, 0.25, 0), target: v3(1.5, 0.25, 0), yaw: Math.PI, gait: 0, gaitAmt: 0, reach: 0 };
  private door = { x: 0, y: 0, open: 0, alpha: 0, active: false };
  private parcel = { alpha: 0, toHuman: 0 };
  private lastSkillKey = "";
  private pulses: Pulse[] = [];
  /** Last time each proximity capsule blocked a goal (performance.now). */
  private proxBlocked = new Map<string, number>();
  private backend: Backend = "simulated-arm";
  /** Drone display state: smoothed body tilt (from velocity) and rotor phase / speed. */
  private drone = { tilt: v3(0, 0, 0), rotor: 0, spin: 0 };
  private camZ = 0.7;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext("2d")!;
    this.resize();
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (mq) {
      this.reducedMotion = mq.matches;
      mq.addEventListener("change", (e) => (this.reducedMotion = e.matches));
    }
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.W = Math.max(320, rect.width || 900);
    this.H = Math.max(220, rect.height || 470);
    this.canvas.width = Math.round(this.W * this.dpr);
    this.canvas.height = Math.round(this.H * this.dpr);
  }

  /** Clear smoothed state and props (backend switch). */
  reset(backend: Backend): void {
    this.backend = backend;
    this.joints = null;
    this.ee = null;
    this.base = v3(0, 0, 0);
    this.yaw = 0;
    this.trail = [];
    this.cube = { p: v3(0.36, 0.08, 0.14 + CUBE_HALF), vz: 0, held: false };
    this.human.p = v3(1.5, 0.25, 0);
    this.human.target = v3(1.5, 0.25, 0);
    this.door = { x: 0, y: 0, open: 0, alpha: 0, active: false };
    this.parcel = { alpha: 0, toHuman: 0 };
    this.camX = 0.3;
    this.drone = { tilt: v3(0, 0, 0), rotor: 0, spin: 0 };
    if (backend === "simulated-drone") {
      // The operator stands outside the flight cage, matching the demo's proximity capsule.
      this.human.p = v3(-1.6, -1.2, 0);
      this.human.target = v3(-1.6, -1.2, 0);
    }
  }

  /** Flash a proximity capsule after the policy blocked a goal inside it. */
  proximityBlocked(id: string): void {
    this.proxBlocked.set(id, performance.now());
  }

  /** Visual intention pulse from the BCI side to the robot. */
  pulse(ok: boolean, label: string): void {
    const now = performance.now();
    const lastP = this.pulses[this.pulses.length - 1];
    if (!ok && lastP && lastP.ok && now - lastP.t0 < 120) {
      lastP.ok = false;
      lastP.label = label;
      return;
    }
    this.pulses.push({ t0: now, ok, label });
    if (this.pulses.length > 12) this.pulses.shift();
  }

  draw(state: RobotState, vc: VizContext, mode: VizMode): void {
    const now = performance.now();
    const dt = clamp((now - this.last) / 1000, 0, 0.1);
    this.last = now;
    // Robot motion still follows the sim; only decoration stops.
    if (!this.reducedMotion) this.t += dt;
    if (vc.backend !== this.backend) this.reset(vc.backend);
    this.integrate(state, vc, dt);

    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    if (mode === "schema") this.drawSchema(state, vc);
    else if (vc.backend === "simulated-arm") this.drawArmScene(state, vc);
    else if (vc.backend === "simulated-drone") this.drawDroneScene(state, vc);
    else this.drawHumanoidScene(state, vc);
    this.drawHud(state, vc, mode);
  }

  // ── State smoothing + prop logic ──
  private integrate(state: RobotState, vc: VizContext, dt: number): void {
    const k = 1 - Math.exp(-dt * 14);
    const arm = vc.backend === "simulated-arm";
    if (vc.backend === "simulated-drone") {
      this.integrateDrone(state, vc, dt, k);
      return;
    }
    const pose = state.pose?.position ?? (arm ? v3(0.35, 0, 0.35) : v3(0.3, 0.2, 1.0));
    const tgtBase = state.basePose?.position ?? v3(0, 0, 0);
    const prevBase = this.base;
    this.base = mix3(this.base, v3(tgtBase.x, tgtBase.y, 0), k);
    this.ee = this.ee ? mix3(this.ee, pose, k) : { ...pose };
    this.grip = lerp(this.grip, state.grippers?.[0]?.open ?? 1, k);

    if (arm) {
      const js = state.joints;
      const tj: [number, number, number] =
        js && js.length >= 3
          ? [js[0]!.position, js[1]!.position, js[2]!.position]
          : armIk(pose);
      this.joints = this.joints
        ? [angleLerp(this.joints[0], tj[0], k), lerp(this.joints[1], tj[1], k), lerp(this.joints[2], tj[2], k)]
        : tj;
    }

    // Gait from actual base travel
    const moved = Math.hypot(this.base.x - prevBase.x, this.base.y - prevBase.y);
    const speed = dt > 0 ? moved / dt : 0;
    this.gait += (moved / 0.3) * Math.PI;
    this.gaitAmt = lerp(this.gaitAmt, clamp(speed / 0.25, 0, 1), 1 - Math.exp(-dt * 8));
    // The sim turns the base toward its goal while walking, so its yaw is the heading.
    // Smooth with the same rate as base and hand so the body stays aligned with the hand.
    const simYaw = Number((state.meta as { baseYaw?: number } | undefined)?.baseYaw ?? 0);
    this.yaw = angleLerp(this.yaw, simYaw, k);
    this.camX = lerp(this.camX, this.base.x + 0.35, 1 - Math.exp(-dt * 2.5));

    // EE trail (world)
    const eeW = this.eeWorld();
    const lastT = this.trail[this.trail.length - 1];
    if (!lastT || len(sub(lastT, eeW)) > 0.008) {
      this.trail.push(eeW);
      if (this.trail.length > 70) this.trail.shift();
    }

    // Skill-driven props
    const sk = vc.skill;
    const key = sk ? `${sk.name}:${sk.status === "running" ? "run" : "end"}` : "";
    if (key !== this.lastSkillKey) {
      if (sk && sk.status === "running") {
        if (sk.name === "open_door") {
          const hw = add(this.base, rotZ(v3(0.47, 0, 0), this.yaw));
          this.door = { x: hw.x, y: hw.y, open: 0, alpha: this.door.alpha, active: true };
        }
        if (sk.name === "hand_over") {
          this.parcel = { alpha: this.parcel.alpha, toHuman: 0 };
          this.human.target = add(this.base, rotZ(v3(0.78, -0.08, 0), this.yaw));
        }
      }
      this.lastSkillKey = key;
    }
    if (vc.goal && sk?.name === "follow_me") {
      this.human.target = v3(vc.goal.x + 0.75, vc.goal.y - 0.2, 0);
    }
    const doorWant = this.door.active && sk?.name === "open_door" ? 1 : 0;
    if (sk?.name === "open_door") {
      const prog = sk.status === "running" ? sk.progress : 1;
      this.door.open = lerp(this.door.open, smoothstep(0.45, 1, prog) * 1.2, 1 - Math.exp(-dt * 3));
    }
    if (!doorWant) this.door.active = this.door.alpha > 0.01 && sk?.name === "open_door";
    this.door.alpha = lerp(this.door.alpha, doorWant, 1 - Math.exp(-dt * (doorWant ? 4 : 2.2)));

    const handOver = sk?.name === "hand_over";
    this.parcel.alpha = lerp(this.parcel.alpha, handOver ? 1 : 0, 1 - Math.exp(-dt * (handOver ? 5 : 0.7)));
    if (handOver) {
      const done = sk.status !== "running" || sk.progress >= 0.99;
      const give = done || (sk.progress > 0.45 && this.grip > 0.85);
      this.parcel.toHuman = lerp(this.parcel.toHuman, give ? 1 : 0, 1 - Math.exp(-dt * 6));
    }
    this.human.reach = lerp(this.human.reach, handOver && sk.progress > 0.3 ? 1 : 0, 1 - Math.exp(-dt * 3));

    // Human walk
    const h = this.human;
    const hp = h.p;
    const d = sub(h.target, hp);
    const dist = Math.hypot(d.x, d.y);
    const step = Math.min(dist, 0.55 * dt);
    if (dist > 0.01) h.p = add(hp, mul(v3(d.x, d.y, 0), step / dist));
    const hm = Math.hypot(h.p.x - hp.x, h.p.y - hp.y);
    h.gait += (hm / 0.3) * Math.PI;
    h.gaitAmt = lerp(h.gaitAmt, clamp(hm / Math.max(dt, 1e-3) / 0.25, 0, 1), 1 - Math.exp(-dt * 8));
    const faceRobot = Math.atan2(this.base.y - h.p.y, this.base.x - h.p.x);
    const hyaw = h.gaitAmt > 0.25 ? Math.atan2(d.y, d.x) : faceRobot;
    h.yaw = angleLerp(h.yaw, hyaw, 1 - Math.exp(-dt * 4));

    // Cube (arm): attach on close near cube, drop on release
    if (arm) {
      const holding = state.grippers?.[0]?.holding ?? (state.grippers?.[0]?.open ?? 1) < 0.3;
      const grasp = add(eeW, v3(0, 0, -0.05));
      if (holding && !this.cube.held && len(sub(grasp, this.cube.p)) < 0.12) this.cube.held = true;
      if (!holding) this.cube.held = false;
      if (this.cube.held) {
        this.cube.p = mix3(this.cube.p, grasp, 1 - Math.exp(-dt * 25));
        this.cube.vz = 0;
      } else {
        const rest = this.restZ(this.cube.p) + CUBE_HALF;
        if (this.cube.p.z > rest + 1e-4) {
          this.cube.vz -= 9.8 * dt;
          this.cube.p = v3(this.cube.p.x, this.cube.p.y, Math.max(rest, this.cube.p.z + this.cube.vz * dt));
          if (this.cube.p.z <= rest) this.cube.vz = 0;
        } else {
          this.cube.p = v3(this.cube.p.x, this.cube.p.y, rest);
        }
      }
    }
  }

  /** Drone: the airframe pose is both `pose` and `basePose`, z is altitude. */
  private integrateDrone(state: RobotState, vc: VizContext, dt: number, k: number): void {
    const t = droneOf(state);
    const p = state.pose?.position ?? v3(0, 0, 0);
    this.ee = this.ee ? mix3(this.ee, p, k) : { ...p };
    this.base = { ...this.ee };
    const simYaw = Number((state.meta as { baseYaw?: number } | undefined)?.baseYaw ?? 0);
    this.yaw = angleLerp(this.yaw, simYaw, k);
    this.camX = lerp(this.camX, this.ee.x * 0.55, 1 - Math.exp(-dt * 2));
    // Bank into the direction of travel (visual only).
    const v = t?.velocity ?? v3(0, 0, 0);
    const want = v3(clamp(v.x * 0.16, -0.3, 0.3), clamp(v.y * 0.16, -0.3, 0.3), 0);
    this.drone.tilt = mix3(this.drone.tilt, want, 1 - Math.exp(-dt * 6));
    // Rotors: idle spin when armed on the pad, full when airborne.
    const airborne = !!t && t.flightState !== "landed";
    const spinWant = !vc.connected || !t?.armed ? 0 : airborne ? 1 : 0.35;
    this.drone.spin = lerp(this.drone.spin, spinWant, 1 - Math.exp(-dt * 3));
    if (!this.reducedMotion) this.drone.rotor += dt * this.drone.spin * 40;

    const eeW = this.eeWorld();
    const lastT = this.trail[this.trail.length - 1];
    if (!lastT || len(sub(lastT, eeW)) > 0.03) {
      this.trail.push(eeW);
      if (this.trail.length > 90) this.trail.shift();
    }
    // Operator stands where the safety config's proximity capsule is, watching the drone.
    const h = this.human;
    const op = vc.proximity[0]?.center;
    if (op) h.p = v3(op.x, op.y, 0);
    const face = Math.atan2(this.ee.y - h.p.y, this.ee.x - h.p.x);
    h.yaw = angleLerp(h.yaw, face, 1 - Math.exp(-dt * 4));
  }

  private restZ(p: V3): number {
    for (const tb of ARM_TABLES) {
      if (Math.abs(p.x - tb.c.x) <= tb.half && Math.abs(p.y - tb.c.y) <= tb.half) return tb.top;
    }
    return 0;
  }

  /** EE in world. Both sims report `pose` in the world frame (the humanoid carries its hand as it walks). */
  private eeWorld(): V3 {
    return this.ee ?? v3(0.3, 0, 0.4);
  }

  private palette(vc: VizContext): { glow: number; estop: boolean; accent: string } {
    const estop = vc.estop;
    const active = vc.connected && vc.controlEnabled && !estop;
    const glow = !vc.connected ? 0.1 : active ? 0.75 + 0.25 * Math.sin(this.t * 3) : 0.35;
    return { glow, estop, accent: estop ? COL.danger : active ? COL.accent : COL.warn };
  }

  // ── Backdrop ──
  private drawBackdrop(cam: Camera, focus: V3, gridR: number): void {
    const { ctx, W, H } = this;
    const hz = project(cam, add(focus, mul(v3(cam.f.x, cam.f.y, 0), 400))).y;
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, "#070b12");
    sky.addColorStop(clamp(hz / H, 0.05, 0.95), "#0f1a27");
    sky.addColorStop(1, "#091019");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // Horizon glow
    const hg = ctx.createLinearGradient(0, hz - 40, 0, hz + 30);
    hg.addColorStop(0, "rgba(61,214,198,0)");
    hg.addColorStop(0.6, "rgba(61,214,198,0.07)");
    hg.addColorStop(1, "rgba(61,214,198,0)");
    ctx.fillStyle = hg;
    ctx.fillRect(0, hz - 40, W, 70);

    // Floor spotlight
    const fp = project(cam, v3(focus.x, focus.y, 0));
    ctx.save();
    ctx.translate(fp.x, fp.y);
    ctx.scale(1, cam.sinPitch * 1.6);
    const sp = ctx.createRadialGradient(0, 0, 0, 0, 0, gridR * fp.s);
    sp.addColorStop(0, "rgba(61,214,198,0.10)");
    sp.addColorStop(0.5, "rgba(40,90,120,0.06)");
    sp.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = sp;
    ctx.beginPath();
    ctx.arc(0, 0, gridR * fp.s, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Grid, faded by distance from the focus
    const step = 0.25;
    const x0 = Math.floor((focus.x - gridR) / step) * step;
    const y0 = Math.floor((focus.y - gridR) / step) * step;
    const n = Math.ceil((gridR * 2) / step);
    const seg = 10;
    ctx.lineWidth = 1;
    const line = (ax: number, ay: number, bx: number, by: number, major: boolean) => {
      for (let i = 0; i < seg; i++) {
        const t0 = i / seg;
        const t1 = (i + 1) / seg;
        const pa = v3(lerp(ax, bx, t0), lerp(ay, by, t0), 0);
        const pb = v3(lerp(ax, bx, t1), lerp(ay, by, t1), 0);
        const mid = mix3(pa, pb, 0.5);
        const fall = 1 - Math.hypot(mid.x - focus.x, mid.y - focus.y) / gridR;
        if (fall <= 0) continue;
        const A = project(cam, pa);
        const B = project(cam, pb);
        if (A.d < 0.3 || B.d < 0.3) continue;
        ctx.strokeStyle = `rgba(80, 140, 175, ${(major ? 0.32 : 0.14) * fall})`;
        ctx.beginPath();
        ctx.moveTo(A.x, A.y);
        ctx.lineTo(B.x, B.y);
        ctx.stroke();
      }
    };
    for (let i = 0; i <= n; i++) {
      const x = x0 + i * step;
      const y = y0 + i * step;
      line(x, y0, x, y0 + n * step, Math.abs(x % 1) < 1e-6);
      line(x0, y, x0 + n * step, y, Math.abs(y % 1) < 1e-6);
    }
  }

  /** Human proximity capsules: body proxy, hard block shell, soft slow shell. */
  private pushProximity(cam: Camera, items: Item[], vc: VizContext): void {
    const { ctx } = this;
    const ee = this.eeWorld();
    const now = performance.now();
    for (const z of vc.proximity.map(proxShells)) {
      const d = len(sub(ee, z.c));
      const inSoft = d < z.soft && d >= z.hard;
      const blockAge = (now - (this.proxBlocked.get(z.id) ?? -1e9)) / 1000;
      const blocked = blockAge < 1.6 ? 1 - blockAge / 1.6 : 0;
      const pc = project(cam, z.c);
      const floor = v3(z.c.x, z.c.y, 0.003);

      // Floor footprint + stem (drawn with the floor props)
      items.push({
        d: 1e6 - 3,
        draw: () => {
          ctx.save();
          floorCirclePath(ctx, cam, floor, z.soft);
          const fp = project(cam, floor);
          const g = ctx.createRadialGradient(fp.x, fp.y, 0, fp.x, fp.y, z.soft * fp.s);
          g.addColorStop(0, rgba(COL.warn, 0.06));
          g.addColorStop(1, rgba(COL.warn, 0.01));
          ctx.fillStyle = g;
          ctx.fill();
          ctx.setLineDash([5, 5]);
          ctx.lineDashOffset = this.t * 10;
          ctx.strokeStyle = rgba(COL.warn, inSoft ? 0.75 : 0.4);
          ctx.lineWidth = 1.2;
          ctx.stroke();
          ctx.setLineDash([]);
          floorCirclePath(ctx, cam, floor, z.hard);
          ctx.fillStyle = rgba("#ff7a59", 0.04 + 0.2 * blocked);
          ctx.fill();
          ctx.strokeStyle = rgba("#ff7a59", 0.35 + 0.5 * blocked);
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.strokeStyle = rgba(COL.warn, 0.35);
          ctx.setLineDash([2, 4]);
          ctx.beginPath();
          ctx.moveTo(fp.x, fp.y);
          ctx.lineTo(pc.x, pc.y);
          ctx.stroke();
          ctx.restore();
        },
      });

      // Volume: translucent shells around the proxy body
      items.push({
        d: pc.d,
        draw: () => {
          const rs = z.soft * pc.s;
          const rh = z.hard * pc.s;
          const rb = z.body * pc.s;
          ctx.save();
          // soft shell
          const gs = ctx.createRadialGradient(pc.x, pc.y, rs * 0.6, pc.x, pc.y, rs);
          gs.addColorStop(0, rgba(COL.warn, 0));
          gs.addColorStop(0.85, rgba(COL.warn, 0));
          gs.addColorStop(1, rgba(COL.warn, inSoft ? 0.12 : 0.04));
          ctx.fillStyle = gs;
          ctx.beginPath();
          ctx.arc(pc.x, pc.y, rs, 0, Math.PI * 2);
          ctx.fill();
          ctx.setLineDash([4, 6]);
          ctx.lineDashOffset = -this.t * 8;
          ctx.strokeStyle = rgba(COL.warn, inSoft ? 0.75 : 0.28);
          ctx.lineWidth = 1.2;
          ctx.stroke();
          ctx.beginPath();
          ctx.ellipse(pc.x, pc.y, rs, rs * cam.sinPitch, 0, 0, Math.PI * 2);
          ctx.strokeStyle = rgba(COL.warn, 0.12);
          ctx.stroke();
          ctx.setLineDash([]);
          // hard shell
          const pulse = blocked > 0 ? 1 + 0.12 * Math.sin(blockAge * 30) * blocked : 1;
          const gh = ctx.createRadialGradient(pc.x, pc.y, rh * 0.5, pc.x, pc.y, rh * pulse);
          gh.addColorStop(0, rgba("#ff7a59", 0.0));
          gh.addColorStop(0.7, rgba("#ff7a59", 0.02 + 0.1 * blocked));
          gh.addColorStop(1, rgba("#ff7a59", 0.1 + 0.35 * blocked));
          ctx.fillStyle = gh;
          ctx.beginPath();
          ctx.arc(pc.x, pc.y, rh * pulse, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = rgba(blocked > 0 ? COL.danger : "#ff7a59", 0.45 + 0.55 * blocked);
          ctx.lineWidth = 1.2 + 1.8 * blocked;
          ctx.stroke();
          ctx.beginPath();
          ctx.ellipse(pc.x, pc.y, rh * pulse, rh * pulse * cam.sinPitch, 0, 0, Math.PI * 2);
          ctx.strokeStyle = rgba("#ff7a59", 0.25);
          ctx.lineWidth = 1;
          ctx.stroke();
          // body proxy: glassy sphere with a person glyph
          const gb = ctx.createRadialGradient(pc.x - rb * 0.35, pc.y - rb * 0.4, rb * 0.1, pc.x, pc.y, rb);
          gb.addColorStop(0, "rgba(201,191,255,0.35)");
          gb.addColorStop(1, "rgba(91,79,168,0.18)");
          ctx.fillStyle = gb;
          ctx.beginPath();
          ctx.arc(pc.x, pc.y, rb, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = "rgba(201,191,255,0.45)";
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = "rgba(231,226,255,0.75)";
          ctx.beginPath();
          ctx.arc(pc.x, pc.y - rb * 0.32, rb * 0.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.beginPath();
          ctx.ellipse(pc.x, pc.y + rb * 0.32, rb * 0.42, rb * 0.3, 0, Math.PI, 0);
          ctx.closePath();
          ctx.fill();
          // label
          ctx.font = `600 10px ${FONT_MONO}`;
          ctx.textAlign = "center";
          // Above the soft shell, or above the hard shell when that runs off the top.
          const ly = pc.y - rs - 8 > 70 ? pc.y - rs - 8 : Math.max(70, pc.y - rh - 10);
          if (blocked > 0) {
            ctx.fillStyle = rgba(COL.danger, 0.4 + 0.6 * blocked);
            ctx.fillText("GOAL BLOCKED · too close", pc.x, ly - 13);
          } else if (inSoft) {
            ctx.fillStyle = COL.warn;
            ctx.fillText(`SPEED CLAMPED ≤ ${z.maxSpeed}×`, pc.x, ly - 13);
          }
          ctx.fillStyle = "rgba(255,200,150,0.85)";
          ctx.fillText(`${z.id.toUpperCase()} · block ${z.hard.toFixed(2)} m · slow ${z.maxSpeed}×`, pc.x, ly);
          ctx.textAlign = "left";
          ctx.restore();
        },
      });
    }
  }

  private drawKeepOut(cam: Camera, vc: VizContext): void {
    // Drone keep-out is a 3D volume; draw the fence up to its real top.
    const full = vc.backend === "simulated-drone";
    for (const zone of vc.keepOut) this.drawKeepOutZone(cam, zone, full ? zone.max.z : undefined);
  }

  private drawKeepOutZone(cam: Camera, zone: Zone3, height?: number): void {
    const { ctx } = this;
    const z = 0.002;
    const c = [
      v3(zone.min.x, zone.min.y, z),
      v3(zone.max.x, zone.min.y, z),
      v3(zone.max.x, zone.max.y, z),
      v3(zone.min.x, zone.max.y, z),
    ];
    const pts = c.map((p) => project(cam, p));
    if (pts.some((p) => p.d < 0.3)) return;
    ctx.save();
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.fillStyle = "rgba(255, 93, 108, 0.07)";
    ctx.fill();
    // hatch
    ctx.clip();
    ctx.strokeStyle = "rgba(255, 93, 108, 0.13)";
    ctx.lineWidth = 1;
    for (let i = -10; i <= 20; i++) {
      const a = project(cam, v3(zone.min.x + i * 0.09, zone.min.y, z));
      const b = project(cam, v3(zone.min.x + i * 0.09 - 0.65, zone.max.y, z));
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.restore();

    // Virtual fence posts + top rail
    const h = height ?? 0.32;
    ctx.save();
    ctx.strokeStyle = "rgba(255, 93, 108, 0.55)";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 5]);
    ctx.lineDashOffset = -this.t * 12;
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);
    const tops = c.map((p) => project(cam, v3(p.x, p.y, h)));
    ctx.strokeStyle = "rgba(255, 93, 108, 0.28)";
    ctx.beginPath();
    tops.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.stroke();
    for (let i = 0; i < 4; i++) {
      const a = pts[i]!;
      const b = tops[i]!;
      const g = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
      g.addColorStop(0, "rgba(255,93,108,0.7)");
      g.addColorStop(1, "rgba(255,93,108,0.05)");
      ctx.strokeStyle = g;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    const lp = project(cam, v3((zone.min.x + zone.max.x) / 2, (zone.min.y + zone.max.y) / 2, 0));
    ctx.font = `600 10px ${FONT_MONO}`;
    ctx.fillStyle = "rgba(255, 138, 149, 0.85)";
    ctx.textAlign = "center";
    ctx.fillText("KEEP-OUT", lp.x, lp.y);
    ctx.textAlign = "left";
    ctx.restore();
  }

  private drawTrail(cam: Camera, color: string): void {
    const { ctx } = this;
    const n = this.trail.length;
    if (n < 2) return;
    ctx.save();
    ctx.lineCap = "round";
    for (let i = 1; i < n; i++) {
      const a = project(cam, this.trail[i - 1]!);
      const b = project(cam, this.trail[i]!);
      ctx.strokeStyle = rgba(color, (i / n) * 0.55);
      ctx.lineWidth = 1 + (i / n) * 2;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawGoal(cam: Camera, g: { x: number; y: number }, pending: boolean): void {
    const { ctx } = this;
    const color = pending ? COL.warn : COL.accent;
    const c = v3(g.x, g.y, 0.003);
    const pulse = (this.t * 0.8) % 1;
    ctx.save();
    // Path from base
    const from = project(cam, v3(this.base.x, this.base.y, 0.003));
    const to = project(cam, c);
    ctx.strokeStyle = rgba(color, 0.55);
    ctx.setLineDash([5, 6]);
    ctx.lineDashOffset = -this.t * 20;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.setLineDash([]);
    floorCirclePath(ctx, cam, c, 0.16);
    ctx.fillStyle = rgba(color, 0.12);
    ctx.fill();
    ctx.strokeStyle = rgba(color, 0.85);
    ctx.lineWidth = 2;
    ctx.stroke();
    floorCirclePath(ctx, cam, c, 0.16 + pulse * 0.22);
    ctx.strokeStyle = rgba(color, 0.5 * (1 - pulse));
    ctx.lineWidth = 1.5;
    ctx.stroke();
    floorCirclePath(ctx, cam, c, 0.04);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.font = `600 10px ${FONT_MONO}`;
    ctx.fillStyle = color;
    ctx.textAlign = "center";
    ctx.fillText(pending ? "GOAL · awaiting confirm" : "GOAL", to.x, to.y + 0.3 * to.s * cam.sinPitch + 16);
    ctx.textAlign = "left";
    ctx.restore();
  }

  private drawPulses(src: P2, dst: P2): void {
    const { ctx } = this;
    const now = performance.now();
    this.pulses = this.pulses.filter((p) => now - p.t0 < 1400);
    for (const p of this.pulses) {
      const age = (now - p.t0) / 1000;
      const travel = 0.55;
      const color = p.ok ? COL.accent : COL.danger;
      const cx = (src.x + dst.x) / 2;
      const cy = Math.min(src.y, dst.y) - 70;
      const at = (u: number) => ({
        x: (1 - u) * (1 - u) * src.x + 2 * (1 - u) * u * cx + u * u * dst.x,
        y: (1 - u) * (1 - u) * src.y + 2 * (1 - u) * u * cy + u * u * dst.y,
      });
      const stopAt = p.ok ? 1 : 0.55;
      const u = Math.min(stopAt, age / travel) ;
      ctx.save();
      // comet
      for (let i = 0; i < 8; i++) {
        const uu = u - i * 0.025;
        if (uu < 0) break;
        const q = at(uu);
        const fade = Math.max(0, 1 - Math.max(0, age - travel * stopAt) * 2.2);
        ctx.fillStyle = rgba(color, (1 - i / 8) * 0.9 * fade);
        ctx.beginPath();
        ctx.arc(q.x, q.y, 4 - i * 0.4, 0, Math.PI * 2);
        ctx.fill();
      }
      // arrival burst
      const arrive = age - travel * stopAt;
      if (arrive > 0 && arrive < 0.6) {
        const q = at(stopAt);
        const k = arrive / 0.6;
        ctx.strokeStyle = rgba(color, 0.8 * (1 - k));
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(q.x, q.y, 6 + k * 26, 0, Math.PI * 2);
        ctx.stroke();
        if (!p.ok) {
          ctx.lineWidth = 2.5;
          const s = 7;
          ctx.beginPath();
          ctx.moveTo(q.x - s, q.y - s);
          ctx.lineTo(q.x + s, q.y + s);
          ctx.moveTo(q.x + s, q.y - s);
          ctx.lineTo(q.x - s, q.y + s);
          ctx.stroke();
        }
      }
      // label near source (newest pulse only)
      if (p !== this.pulses[this.pulses.length - 1]) {
        ctx.restore();
        continue;
      }
      const la = Math.max(0, 1 - age / 1.4);
      ctx.font = `600 10px ${FONT_MONO}`;
      ctx.fillStyle = rgba(color, la);
      ctx.textAlign = "center";
      const label = `${p.label}${p.ok ? "" : " ✕ rejected"}`;
      const half = ctx.measureText(label).width / 2 + 8;
      ctx.fillText(label, clamp(src.x, half, this.W - half), src.y - 34 - age * 14);
      ctx.textAlign = "left";
      ctx.restore();
    }
  }

  // ── Arm scene ──
  private drawArmScene(state: RobotState, vc: VizContext): void {
    const { ctx, W, H } = this;
    const cam = makeCamera(v3(0.2, 0.14, 0.24), 64, 26, 2.3, H * 1.7, W * 0.5, H * 0.5);
    this.drawBackdrop(cam, v3(0.2, 0.1, 0), 1.7);
    this.drawKeepOut(cam, vc);
    const pal = this.palette(vc);

    // Reach envelope
    ctx.save();
    floorCirclePath(ctx, cam, v3(0, 0, 0.002), 2 * ARM_L);
    ctx.strokeStyle = rgba(COL.accent, 0.22);
    ctx.setLineDash([3, 6]);
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Table pads labels
    const items: Item[] = [];
    for (const tb of ARM_TABLES) {
      const ax: [V3, V3, V3] = [v3(1, 0, 0), v3(0, 1, 0), v3(0, 0, 1)];
      items.push({ d: 1e6 - 2, draw: () => floorShadow(ctx, cam, tb.c, tb.half * 1.5, tb.half * 1.4, 0.45) });
      items.push(boxItem(ctx, cam, v3(tb.c.x, tb.c.y, tb.top - 0.012), ax, [tb.half, tb.half, 0.012], "#3a4a5e"));
      for (const [sx, sy] of [
        [1, 1],
        [1, -1],
        [-1, 1],
        [-1, -1],
      ] as const) {
        items.push(
          boxItem(
            ctx,
            cam,
            v3(tb.c.x + sx * (tb.half - 0.015), tb.c.y + sy * (tb.half - 0.015), (tb.top - 0.024) / 2),
            ax,
            [0.008, 0.008, (tb.top - 0.024) / 2],
            "#1d2733"
          )
        );
      }
      const lp = project(cam, v3(tb.c.x, tb.c.y, tb.top));
      items.push({
        d: lp.d + 0.5,
        draw: () => {
          ctx.font = `600 9px ${FONT_MONO}`;
          ctx.fillStyle = "rgba(138,160,184,0.7)";
          ctx.textAlign = "center";
          ctx.fillText(tb.label.toUpperCase(), lp.x, lp.y + 0.13 * lp.s * cam.sinPitch + 22);
          ctx.textAlign = "left";
        },
      });
    }

    // Arm geometry from smoothed joints
    const [yaw, s1, s2] = this.joints ?? armIk(this.ee ?? v3(0.35, 0, 0.35));
    const dir = v3(Math.cos(yaw), Math.sin(yaw), 0);
    const S = v3(0, 0, ARM_SHOULDER_Z);
    const E = add(S, add(mul(dir, ARM_L * Math.cos(s1)), v3(0, 0, ARM_L * Math.sin(s1))));
    const Wr = add(E, add(mul(dir, ARM_L * Math.cos(s1 + s2)), v3(0, 0, ARM_L * Math.sin(s1 + s2))));
    const side = v3(-Math.sin(yaw), Math.cos(yaw), 0);

    const shell = pal.estop ? mixHex("#d5dde7", COL.danger, 0.35) : "#d5dde7";
    const dark = "#27323f";
    const accent = pal.accent;
    const P = (p: V3) => project(cam, p);

    items.push({ d: 1e6 - 1, draw: () => floorShadow(ctx, cam, v3(Wr.x * 0.5, Wr.y * 0.5, 0), 0.28, 0.2, 0.5) });
    items.push(cylinderItem(ctx, cam, v3(0, 0, 0), 0.13, 0.04, "#1a232e"));
    items.push(cylinderItem(ctx, cam, v3(0, 0, 0.04), 0.095, 0.16, dark, rgba(accent, 0.35 + 0.5 * pal.glow)));
    const turret = cylinderItem(ctx, cam, v3(0, 0, 0.2), 0.08, 0.075, shell);
    items.push({ d: turret.d - 0.001, draw: turret.draw });

    const push = (d: number, draw: () => void) => items.push({ d, draw });
    const pS = P(S);
    const pE = P(E);
    const pW = P(Wr);
    push(pS.d - 0.002, () => ball(ctx, pS, 0.068 * pS.s, dark, rgba(accent, 0.3 + 0.6 * pal.glow)));
    push(P(mix3(S, E, 0.5)).d, () => {
      capsule(ctx, pS, pE, 0.05 * pS.s, 0.04 * pE.s, shell);
      // accent stripe
      const a = P(mix3(S, E, 0.3));
      const b = P(mix3(S, E, 0.7));
      ctx.strokeStyle = rgba(accent, 0.4 + 0.5 * pal.glow);
      ctx.lineWidth = Math.max(1.5, 0.008 * a.s);
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    });
    push(pE.d - 0.001, () => ball(ctx, pE, 0.05 * pE.s, dark, rgba(accent, 0.3 + 0.6 * pal.glow)));
    push(P(mix3(E, Wr, 0.5)).d, () => capsule(ctx, pE, pW, 0.038 * pE.s, 0.03 * pW.s, shell));

    // Wrist + gripper (top-down grasp)
    const flange = add(Wr, v3(0, 0, 0.0));
    const palmC = add(Wr, v3(0, 0, -0.018));
    const pf = P(flange);
    push(pf.d - 0.002, () => ball(ctx, pf, 0.034 * pf.s, dark));
    const gOpen = this.grip;
    const closed = gOpen < 0.35;
    const fingerCol = closed ? COL.warn : "#9fb0c2";
    const a = add(palmC, mul(side, -0.05));
    const b = add(palmC, mul(side, 0.05));
    push(P(palmC).d - 0.003, () => capsule(ctx, P(a), P(b), 0.016 * P(a).s, 0.016 * P(b).s, dark));
    for (const sgn of [-1, 1]) {
      const off = 0.014 + 0.032 * gOpen;
      const top = add(palmC, mul(side, sgn * off));
      const tip = add(top, v3(0, 0, -0.07));
      const pt = P(top);
      const pp = P(tip);
      push(P(mix3(top, tip, 0.5)).d - 0.004, () => capsule(ctx, pt, pp, 0.012 * pt.s, 0.009 * pp.s, fingerCol));
    }

    // Cube
    const cubeAxes: [V3, V3, V3] = this.cube.held
      ? [dir, side, v3(0, 0, 1)]
      : [v3(1, 0, 0), v3(0, 1, 0), v3(0, 0, 1)];
    items.push({ d: 1e6 - 1.5, draw: () => floorShadow(ctx, cam, this.cube.p, 0.05, 0.05, 0.4) });
    const cubeItem = boxItem(ctx, cam, this.cube.p, cubeAxes, [CUBE_HALF, CUBE_HALF, CUBE_HALF], "#f2a541", {
      glow: this.cube.held ? "rgba(240,180,41,0.6)" : undefined,
    });
    items.push(this.cube.held ? { d: P(palmC).d - 0.0035, draw: cubeItem.draw } : cubeItem);

    this.pushProximity(cam, items, vc);
    items.sort((x, y) => y.d - x.d);
    for (const it of items) it.draw();

    this.drawTrail(cam, COL.ok);

    // EE readout tag
    const tag = P(add(Wr, v3(0, 0, 0.09)));
    ctx.font = `500 10px ${FONT_MONO}`;
    ctx.fillStyle = "rgba(231,238,247,0.75)";
    const e = state.pose?.position;
    if (e) ctx.fillText(`ee ${e.x.toFixed(2)} ${e.y.toFixed(2)} ${e.z.toFixed(2)}`, tag.x + 10, tag.y);

    // BCI intent source node + link
    const src = { x: 48, y: 112, s: 1, d: 1 };
    const dst = P(v3(0, 0, 0.28));
    this.drawIntentNode(src.x, src.y, pal.glow, vc);
    if (vc.connected) this.drawLink(src, dst, vc);
    this.drawPulses(src, dst);
    if (vc.pending) this.drawPendingRing(pW);
  }

  private drawIntentNode(x: number, y: number, glow: number, vc: VizContext): void {
    const { ctx } = this;
    ctx.save();
    const r = 16;
    ctx.shadowColor = COL.violet;
    ctx.shadowBlur = 16 * glow;
    const g = ctx.createRadialGradient(x - 4, y - 4, 2, x, y, r);
    g.addColorStop(0, "#c9bfff");
    g.addColorStop(1, "#4a3f8f");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    // waveform glyph
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let i = 0; i <= 16; i++) {
      const px = x - 9 + (i / 16) * 18;
      const py = y + Math.sin(i * 0.9 + this.t * (vc.connected ? 6 : 1)) * (i % 4 === 2 ? 5 : 2.2);
      if (i) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
    }
    ctx.stroke();
    ctx.font = `600 9px ${FONT_MONO}`;
    ctx.fillStyle = "rgba(201,191,255,0.85)";
    ctx.textAlign = "center";
    ctx.fillText("INTENT", x, y + r + 13);
    ctx.textAlign = "left";
    ctx.restore();
  }

  private drawLink(src: { x: number; y: number }, dst: { x: number; y: number }, vc: VizContext): void {
    const { ctx } = this;
    const active = vc.controlEnabled && !vc.estop;
    const color = vc.estop ? COL.danger : active ? COL.violet : COL.dim;
    const cx = (src.x + dst.x) / 2;
    const cy = Math.min(src.y, dst.y) - 70;
    ctx.save();
    ctx.strokeStyle = rgba(color, active ? 0.35 : 0.2);
    ctx.lineWidth = 1.5;
    ctx.setLineDash([2, 7]);
    ctx.lineDashOffset = -this.t * (active ? 24 : 4);
    ctx.beginPath();
    ctx.moveTo(src.x, src.y);
    ctx.quadraticCurveTo(cx, cy, dst.x, dst.y);
    ctx.stroke();
    ctx.restore();
  }

  private drawPendingRing(p: P2): void {
    const { ctx } = this;
    const k = (this.t * 1.2) % 1;
    ctx.save();
    ctx.strokeStyle = rgba(COL.warn, 0.9 * (1 - k));
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 12 + k * 22, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // ── Humanoid scene ──
  private drawHumanoidScene(state: RobotState, vc: VizContext): void {
    const { ctx, W, H } = this;
    const focus = v3(this.camX, this.base.y * 0.6 + 0.15, 0.8);
    const cam = makeCamera(focus, 108, 12, 6.4, H * 2.25, W * 0.5, H * 0.52);
    this.drawBackdrop(cam, v3(focus.x, focus.y, 0), 3.2);
    this.drawKeepOut(cam, vc);
    const pal = this.palette(vc);

    if (vc.goal) this.drawGoal(cam, vc.goal, !!vc.pending);
    this.drawTrail(cam, COL.ok);

    const items: Item[] = [];
    const robotStyle: RigStyle = {
      human: false,
      shell: pal.estop ? mixHex("#cfd8e3", COL.danger, 0.35) : "#cfd8e3",
      dark: "#263140",
      limb: pal.estop ? mixHex("#8a9bb0", COL.danger, 0.3) : "#8a9bb0",
      leg: "#8a9bb0",
      accent: pal.accent,
      skin: "#000",
      hair: "#000",
      glow: pal.glow,
    };
    const eeW = this.eeWorld();
    const robot = buildRig(ctx, cam, items, {
      base: this.base,
      yaw: this.yaw,
      gait: this.gait,
      gaitAmt: this.gaitAmt,
      t: this.t,
      reachL: eeW,
      reachR: null,
      grip: this.grip,
    }, robotStyle);

    // Human operator
    const h = this.human;
    const humanStyle: RigStyle = {
      human: true,
      shell: "#5b4fa8",
      dark: "#2a2f3a",
      limb: "#5b4fa8",
      leg: "#2c3550",
      accent: COL.violet,
      skin: "#c9a88e",
      hair: "#2b2326",
      glow: vc.connected ? 0.6 + 0.4 * Math.sin(this.t * 4) : 0.15,
    };
    const humanReach = h.reach > 0.02 ? mix3(add(h.p, rotZ(v3(0.05, -0.2, 0.75), h.yaw)), robot.handL, h.reach * 0.92) : null;
    const human = buildRig(ctx, cam, items, {
      base: h.p,
      yaw: h.yaw,
      gait: h.gait,
      gaitAmt: h.gaitAmt,
      t: this.t + 1.3,
      reachL: null,
      reachR: humanReach,
      grip: 1,
    }, humanStyle);

    // Door (open_door)
    if (this.door.alpha > 0.01) this.pushDoor(cam, items);

    // Parcel (hand_over)
    if (this.parcel.alpha > 0.01) {
      const at = mix3(add(robot.handL, v3(0, 0, -0.05)), add(human.handR, v3(0, 0, -0.04)), this.parcel.toHuman);
      const pb = boxItem(ctx, cam, at, [rotZ(v3(1, 0, 0), this.yaw), rotZ(v3(0, 1, 0), this.yaw), v3(0, 0, 1)], [0.06, 0.08, 0.05], "#d9a35b", {
        alpha: this.parcel.alpha,
      });
      items.push({ d: pb.d - 0.05, draw: pb.draw });
    }

    this.pushProximity(cam, items, vc);
    items.sort((a, b) => b.d - a.d);
    for (const it of items) it.draw();

    // Hand target marker
    const pe = project(cam, eeW);
    ctx.save();
    ctx.strokeStyle = rgba(COL.ok, 0.6);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(pe.x, pe.y, 9, 0, Math.PI * 2);
    ctx.moveTo(pe.x - 14, pe.y);
    ctx.lineTo(pe.x - 5, pe.y);
    ctx.moveTo(pe.x + 5, pe.y);
    ctx.lineTo(pe.x + 14, pe.y);
    ctx.stroke();
    ctx.restore();

    // Labels
    if (W >= 560) this.drawRigLabels(cam, human.head, robot.head, pal.accent);
    const src = project(cam, add(human.head, v3(0, 0, 0.08)));
    const dst = project(cam, add(robot.head, v3(0, 0, 0.08)));
    if (vc.connected) this.drawLink(src, dst, vc);
    this.drawPulses(src, dst);
    if (vc.pending && !vc.goal) this.drawPendingRing(pe);
  }

  // ── Drone scene ──
  private drawDroneScene(state: RobotState, vc: VizContext): void {
    const { ctx, W, H } = this;
    const t = droneOf(state);
    const env = vc.droneEnvelope ?? null;
    const p = this.eeWorld();
    // Frame the cage, and rise with the drone so a high hover stays in view.
    this.camZ = lerp(this.camZ, 0.7 + 0.4 * Math.max(0, p.z), 0.08);
    const focus = v3(this.camX, p.y * 0.45 + 0.1, this.camZ);
    const cam = makeCamera(focus, 112, 16, 7.8, H * 2.35, W * 0.5, H * 0.55);
    this.drawBackdrop(cam, v3(focus.x, focus.y, 0), 4.2);
    const pal = this.palette(vc);

    if (env) this.drawFenceFloor(cam, env);
    this.drawPad(cam, t?.home ?? v3(0, 0, 0), pal.accent);
    this.drawKeepOut(cam, vc);
    if (vc.goal) this.drawGoal(cam, vc.goal, !!vc.pending);

    // Flight target (3D) from telemetry, e.g. a move or the take-off altitude.
    if (t?.target) this.drawFlightTarget(cam, p, t.target);

    this.drawTrail(cam, COL.ok);

    // Shadow + altitude stem
    const alt = Math.max(0, p.z);
    floorShadow(ctx, cam, p, 0.34 + alt * 0.06, 0.34 + alt * 0.06, 0.55 / (1 + alt * 0.8));
    if (alt > 0.04) this.drawAltitudeStem(cam, p, alt, env);

    const items: Item[] = [];
    // Operator (sim) — source of the intention pulses.
    const h = this.human;
    const human = buildRig(ctx, cam, items, {
      base: h.p,
      yaw: h.yaw,
      gait: 0,
      gaitAmt: 0,
      t: this.t + 1.3,
      reachL: null,
      reachR: null,
      grip: 1,
    }, {
      human: true,
      shell: "#5b4fa8",
      dark: "#2a2f3a",
      limb: "#5b4fa8",
      leg: "#2c3550",
      accent: COL.violet,
      skin: "#c9a88e",
      hair: "#2b2326",
      glow: vc.connected ? 0.6 + 0.4 * Math.sin(this.t * 4) : 0.15,
    });

    this.pushDrone(cam, items, p, t, vc);
    this.pushProximity(cam, items, vc);
    items.sort((a, b) => b.d - a.d);
    for (const it of items) it.draw();

    if (env) this.drawFenceCage(cam, env);

    // Labels + intention link
    const top = project(cam, add(p, v3(0, 0, 0.3)));
    if (W >= 560) {
      const hl = project(cam, add(human.head, v3(0, 0, 0.24)));
      ctx.font = `600 10px ${FONT_MONO}`;
      ctx.textAlign = "center";
      ctx.fillStyle = "rgba(201,191,255,0.85)";
      ctx.fillText("OPERATOR (sim)", hl.x, hl.y);
      ctx.fillStyle = rgba(pal.accent, 0.85);
      ctx.fillText("DRONE (sim)", top.x, top.y - 4);
      ctx.textAlign = "left";
    }
    const src = project(cam, add(human.head, v3(0, 0, 0.08)));
    const dst = project(cam, add(p, v3(0, 0, 0.1)));
    if (vc.connected) this.drawLink(src, dst, vc);
    this.drawPulses(src, dst);
    if (vc.pending && !vc.goal) this.drawPendingRing(dst);
  }

  /** Quadrotor: body, four arms, motors, rotor discs, skids, nav lights. */
  private pushDrone(cam: Camera, items: Item[], p: V3, t: DroneTelemetry | null, vc: VizContext): void {
    const { ctx } = this;
    const pal = this.palette(vc);
    const up = norm(v3(this.drone.tilt.x, this.drone.tilt.y, 1));
    const f0 = rotZ(v3(1, 0, 0), this.yaw);
    const fwd = norm(sub(f0, mul(up, dot(f0, up))));
    const left = cross(up, fwd);
    const at = (x: number, y: number, z: number): V3 => add(p, add(mul(fwd, x), add(mul(left, y), mul(up, z))));
    const lift = 0.1; // body center above the skids
    const c = at(0, 0, lift);
    const shell = pal.estop ? mixHex("#cfd8e3", COL.danger, 0.35) : "#cfd8e3";
    const failsafe = t?.failsafe ?? null;

    // Skids
    for (const side of [-1, 1]) {
      const a = project(cam, at(-0.13, side * 0.1, 0.005));
      const b = project(cam, at(0.13, side * 0.1, 0.005));
      const s1 = project(cam, at(-0.05, side * 0.07, lift - 0.03));
      const s2 = project(cam, at(0.05, side * 0.07, lift - 0.03));
      const sa = project(cam, at(-0.05, side * 0.1, 0.005));
      const sb = project(cam, at(0.05, side * 0.1, 0.005));
      items.push({
        d: (a.d + b.d) / 2 + 0.02,
        draw: () => {
          capsule(ctx, a, b, 0.012 * a.s, 0.012 * b.s, "#3a4656");
          capsule(ctx, s1, sa, 0.009 * s1.s, 0.009 * sa.s, "#3a4656");
          capsule(ctx, s2, sb, 0.009 * s2.s, 0.009 * sb.s, "#3a4656");
        },
      });
    }

    // Arms, motors, rotors
    const armLen = 0.27;
    for (let i = 0; i < 4; i++) {
      const ang = Math.PI / 4 + (i * Math.PI) / 2;
      const hub = at(Math.cos(ang) * armLen, Math.sin(ang) * armLen, lift + 0.015);
      const root = at(Math.cos(ang) * 0.08, Math.sin(ang) * 0.05, lift);
      const front = Math.cos(ang) > 0;
      const A = project(cam, root);
      const B = project(cam, hub);
      items.push({
        d: B.d,
        draw: () => {
          capsule(ctx, A, B, 0.02 * A.s, 0.017 * B.s, shell);
          ball(ctx, B, Math.max(2.5, 0.036 * B.s), "#27323f", rgba(pal.accent, 0.35));
          // nav light: green/teal front, red rear; strobes when armed
          const blink = t?.armed ? (Math.sin(this.t * 9 + i) > 0.2 ? 1 : 0.35) : 0.5;
          const lc = front ? pal.accent : COL.danger;
          const L = project(cam, add(hub, mul(up, -0.03)));
          ctx.save();
          ctx.shadowColor = lc;
          ctx.shadowBlur = 10 * blink;
          ctx.fillStyle = rgba(lc, 0.4 + 0.6 * blink);
          ctx.beginPath();
          ctx.arc(L.x, L.y, Math.max(1.5, 0.012 * L.s), 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        },
      });
      // Rotor disc in the body plane, drawn just above the hub
      const rc = add(hub, mul(up, 0.035));
      const R = project(cam, rc);
      const dir = i % 2 === 0 ? 1 : -1;
      items.push({
        d: R.d - 0.03,
        draw: () => this.drawRotor(cam, rc, fwd, left, 0.13, dir, pal.accent),
      });
    }

    // Body + canopy
    const body = boxItem(ctx, cam, c, [fwd, left, up], [0.12, 0.085, 0.04], shell, {
      glow: failsafe ? rgba(COL.danger, 0.5) : undefined,
    });
    items.push(body);
    const canopy = boxItem(ctx, cam, add(c, mul(up, 0.05)), [fwd, left, up], [0.075, 0.055, 0.014], "#263140", {
      glow: rgba(pal.accent, 0.25 + 0.5 * pal.glow),
    });
    items.push({ d: canopy.d - 0.01, draw: canopy.draw });
    // Camera / sensor nose
    const nose = project(cam, at(0.13, 0, lift - 0.01));
    items.push({
      d: nose.d - 0.005,
      draw: () => ball(ctx, nose, Math.max(2, 0.028 * nose.s), "#0d1520", rgba(pal.accent, 0.8)),
    });
  }

  private drawRotor(cam: Camera, c: V3, fwd: V3, left: V3, r: number, dir: number, accent: string): void {
    const { ctx } = this;
    const spin = this.drone.spin;
    const n = 28;
    const ring: P2[] = [];
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      ring.push(project(cam, add(c, add(mul(fwd, Math.cos(a) * r), mul(left, Math.sin(a) * r)))));
    }
    ctx.save();
    ctx.beginPath();
    ring.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
    ctx.closePath();
    ctx.fillStyle = rgba("#9fb4c8", 0.05 + 0.16 * spin);
    ctx.fill();
    ctx.strokeStyle = rgba(accent, 0.12 + 0.3 * spin);
    ctx.lineWidth = 1;
    ctx.stroke();
    // Blades: crisp when idle, motion-blurred streaks when spinning.
    const phase = this.drone.rotor * dir;
    const blades = spin > 0.5 ? 3 : 1;
    for (let b = 0; b < blades; b++) {
      for (const k of [0, Math.PI]) {
        const a = phase + k + b * 0.35 * dir;
        const tip = project(cam, add(c, add(mul(fwd, Math.cos(a) * r * 0.96), mul(left, Math.sin(a) * r * 0.96))));
        const hub = project(cam, c);
        ctx.strokeStyle = rgba("#dbe6f2", spin > 0.5 ? 0.22 - b * 0.06 : 0.85);
        ctx.lineWidth = Math.max(1.2, 0.016 * hub.s);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(hub.x, hub.y);
        ctx.lineTo(tip.x, tip.y);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  /** Launch pad: ring + "H" on the floor at home. */
  private drawPad(cam: Camera, home: { x: number; y: number }, accent: string): void {
    const { ctx } = this;
    const c = v3(home.x, home.y, 0.003);
    ctx.save();
    floorCirclePath(ctx, cam, c, 0.38);
    ctx.fillStyle = "rgba(30,44,60,0.55)";
    ctx.fill();
    ctx.strokeStyle = rgba(accent, 0.55);
    ctx.lineWidth = 2;
    ctx.stroke();
    floorCirclePath(ctx, cam, c, 0.3);
    ctx.strokeStyle = "rgba(231,238,247,0.18)";
    ctx.lineWidth = 1;
    ctx.stroke();
    const P = (x: number, y: number) => project(cam, v3(c.x + x, c.y + y, 0.004));
    ctx.strokeStyle = "rgba(231,238,247,0.55)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (const [a, b] of [
      [P(-0.1, -0.12), P(0.1, -0.12)],
      [P(-0.1, 0.12), P(0.1, 0.12)],
      [P(0, -0.12), P(0, 0.12)],
    ] as const) {
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();
    ctx.restore();
  }

  /** Geofence footprint on the floor. */
  private drawFenceFloor(cam: Camera, env: DroneEnvelope): void {
    const { ctx } = this;
    const f = env.fence;
    const pts = [
      v3(f.min.x, f.min.y, 0.002),
      v3(f.max.x, f.min.y, 0.002),
      v3(f.max.x, f.max.y, 0.002),
      v3(f.min.x, f.max.y, 0.002),
    ].map((q) => project(cam, q));
    if (pts.some((q) => q.d < 0.3)) return;
    ctx.save();
    ctx.beginPath();
    pts.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
    ctx.closePath();
    ctx.fillStyle = "rgba(61,214,198,0.035)";
    ctx.fill();
    ctx.setLineDash([7, 6]);
    ctx.lineDashOffset = -this.t * 10;
    ctx.strokeStyle = "rgba(61,214,198,0.55)";
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();
  }

  /** Geofence cage: corner posts up to the ceiling, ceiling frame, labels. */
  private drawFenceCage(cam: Camera, env: DroneEnvelope): void {
    const { ctx } = this;
    const f = env.fence;
    const top = Math.min(env.maxAltitude, f.max.z);
    const corners = [
      v3(f.min.x, f.min.y, 0),
      v3(f.max.x, f.min.y, 0),
      v3(f.max.x, f.max.y, 0),
      v3(f.min.x, f.max.y, 0),
    ];
    const base = corners.map((q) => project(cam, q));
    const roof = corners.map((q) => project(cam, v3(q.x, q.y, top)));
    if (base.some((q) => q.d < 0.3)) return;
    ctx.save();
    for (let i = 0; i < 4; i++) {
      const g = ctx.createLinearGradient(base[i]!.x, base[i]!.y, roof[i]!.x, roof[i]!.y);
      g.addColorStop(0, "rgba(61,214,198,0.45)");
      g.addColorStop(1, "rgba(61,214,198,0.08)");
      ctx.strokeStyle = g;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(base[i]!.x, base[i]!.y);
      ctx.lineTo(roof[i]!.x, roof[i]!.y);
      ctx.stroke();
    }
    ctx.setLineDash([3, 6]);
    ctx.strokeStyle = "rgba(61,214,198,0.22)";
    ctx.beginPath();
    roof.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = `600 10px ${FONT_MONO}`;
    ctx.fillStyle = "rgba(61,214,198,0.75)";
    const lab = roof[3]!;
    ctx.fillText(`CEILING ${top.toFixed(1)} m`, lab.x + 6, lab.y - 4);
    const fl = base[0]!;
    ctx.fillText(`GEOFENCE "${f.id}"`, fl.x + 6, fl.y + 14);
    ctx.restore();
  }

  /** Dashed vertical from the drone to the floor, with height and floor tick. */
  private drawAltitudeStem(cam: Camera, p: V3, alt: number, env: DroneEnvelope | null): void {
    const { ctx } = this;
    const a = project(cam, v3(p.x, p.y, 0.003));
    const b = project(cam, v3(p.x, p.y, p.z));
    ctx.save();
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = "rgba(231,238,247,0.35)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);
    if (env) {
      const fz = project(cam, v3(p.x, p.y, env.minAltitude));
      ctx.strokeStyle = rgba(COL.warn, 0.7);
      ctx.beginPath();
      ctx.moveTo(fz.x - 6, fz.y);
      ctx.lineTo(fz.x + 6, fz.y);
      ctx.stroke();
    }
    const m = project(cam, v3(p.x, p.y, p.z / 2));
    ctx.font = `600 10px ${FONT_MONO}`;
    ctx.fillStyle = "rgba(231,238,247,0.75)";
    ctx.fillText(`${alt.toFixed(2)} m`, m.x + 7, m.y + 3);
    ctx.restore();
  }

  /** Crosshair at a 3D flight target with a dashed path from the drone. */
  private drawFlightTarget(cam: Camera, from: V3, to: V3): void {
    const { ctx } = this;
    const A = project(cam, from);
    const B = project(cam, to);
    const F = project(cam, v3(to.x, to.y, 0.003));
    ctx.save();
    ctx.setLineDash([5, 6]);
    ctx.lineDashOffset = -this.t * 20;
    ctx.strokeStyle = rgba(COL.accent, 0.6);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(A.x, A.y);
    ctx.lineTo(B.x, B.y);
    ctx.stroke();
    ctx.strokeStyle = rgba(COL.accent, 0.25);
    ctx.beginPath();
    ctx.moveTo(B.x, B.y);
    ctx.lineTo(F.x, F.y);
    ctx.stroke();
    ctx.setLineDash([]);
    const r = Math.max(5, 0.09 * B.s);
    ctx.strokeStyle = rgba(COL.accent, 0.9);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(B.x, B.y, r, 0, Math.PI * 2);
    ctx.moveTo(B.x - r - 5, B.y);
    ctx.lineTo(B.x - r + 3, B.y);
    ctx.moveTo(B.x + r - 3, B.y);
    ctx.lineTo(B.x + r + 5, B.y);
    ctx.stroke();
    ctx.restore();
  }

  private drawRigLabels(cam: Camera, humanHead: V3, robotHead: V3, accent: string): void {
    const { ctx } = this;
    const hl = project(cam, add(humanHead, v3(0, 0, 0.24)));
    const rl = project(cam, add(robotHead, v3(0, 0, 0.24)));
    ctx.font = `600 10px ${FONT_MONO}`;
    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(201,191,255,0.85)";
    ctx.fillText("OPERATOR (sim)", hl.x, hl.y);
    ctx.fillStyle = rgba(accent, 0.85);
    ctx.fillText("HUMANOID (sim)", rl.x, rl.y);
    ctx.textAlign = "left";
  }

  private pushDoor(cam: Camera, items: Item[]): void {
    const { ctx } = this;
    const d = this.door;
    const a = d.alpha;
    const Z = v3(0, 0, 1);
    // Doorway set at an angle so its face reads from the camera; robot side is +n.
    const n = norm(v3(-0.6, -0.8, 0));
    const t = v3(-n.y, n.x, 0);
    const width = 0.8;
    const hgt = 2.0;
    const handleXY = v3(d.x, d.y, 0);
    const hinge = add(sub(handleXY, mul(n, 0.035)), mul(t, width - 0.08));
    const free = sub(hinge, mul(t, width));
    const wallAxes: [V3, V3, V3] = [n, t, Z];
    const wall = "#1f2a37";
    items.push(boxItem(ctx, cam, add(add(hinge, mul(t, 0.3)), v3(0, 0, hgt / 2 + 0.1)), wallAxes, [0.04, 0.3, hgt / 2 + 0.1], wall, { alpha: a }));
    items.push(boxItem(ctx, cam, add(sub(free, mul(t, 0.3)), v3(0, 0, hgt / 2 + 0.1)), wallAxes, [0.04, 0.3, hgt / 2 + 0.1], wall, { alpha: a }));
    items.push(boxItem(ctx, cam, add(mix3(hinge, free, 0.5), v3(0, 0, hgt + 0.1)), wallAxes, [0.045, width / 2 + 0.02, 0.1], "#3b4b5f", { alpha: a }));
    // Panel swings about the hinge toward the robot
    const th = d.open;
    const along = add(mul(t, -Math.cos(th)), mul(n, Math.sin(th)));
    const normal = v3(-along.y, along.x, 0);
    const c = add(hinge, add(mul(along, width / 2), v3(0, 0, hgt / 2)));
    items.push(boxItem(ctx, cam, c, [normal, along, Z], [0.022, width / 2, hgt / 2], "#7a6248", { alpha: a }));
    // Panel inset lines + handle
    const handle = add(hinge, add(mul(along, width - 0.08), add(mul(normal, 0.035), v3(0, 0, 0.92))));
    const ph = project(cam, handle);
    const panelD = project(cam, c).d;
    items.push({
      d: panelD - 0.05,
      draw: () => {
        ctx.save();
        ctx.globalAlpha *= a;
        if (dot(normal, sub(cam.pos, c)) > 0) {
          ctx.strokeStyle = "rgba(0,0,0,0.25)";
          ctx.lineWidth = 1.2;
          for (const [z0, z1] of [
            [0.15, 0.8],
            [1.05, 1.85],
          ] as const) {
            const q = [
              add(hinge, add(mul(along, 0.12), add(mul(normal, 0.023), v3(0, 0, z0)))),
              add(hinge, add(mul(along, width - 0.16), add(mul(normal, 0.023), v3(0, 0, z0)))),
              add(hinge, add(mul(along, width - 0.16), add(mul(normal, 0.023), v3(0, 0, z1)))),
              add(hinge, add(mul(along, 0.12), add(mul(normal, 0.023), v3(0, 0, z1)))),
            ].map((p) => project(cam, p));
            ctx.beginPath();
            q.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
            ctx.closePath();
            ctx.stroke();
          }
        }
        ball(ctx, ph, 0.03 * ph.s, "#e8c47a");
        ctx.restore();
      },
    });
  }

  // ── Top-down schema ──
  private drawSchema(state: RobotState, vc: VizContext): void {
    const { ctx, W, H } = this;
    const arm = vc.backend === "simulated-arm";
    const droneMode = vc.backend === "simulated-drone";
    const env = vc.droneEnvelope ?? null;
    const fenceSpan = env
      ? Math.max(env.fence.max.x - env.fence.min.x, env.fence.max.y - env.fence.min.y)
      : 5;
    const scale = arm ? H / 1.55 : droneMode ? Math.min(H, W * 0.8) / (fenceSpan + 1.4) : H / 3.2;
    const cx0 = arm ? 0.25 : droneMode && env ? (env.fence.min.x + env.fence.max.x) / 2 : this.camX - 0.1;
    const cy0 = arm ? 0.15 : droneMode && env ? (env.fence.min.y + env.fence.max.y) / 2 : this.base.y + 0.2;
    const X = (x: number) => W / 2 + (x - cx0) * scale;
    const Y = (y: number) => H / 2 - (y - cy0) * scale;

    const bg = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, W * 0.7);
    bg.addColorStop(0, "#0e1824");
    bg.addColorStop(1, "#070b11");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Grid
    const step = droneMode ? 0.5 : 0.1;
    const xMin = cx0 - W / 2 / scale;
    const xMax = cx0 + W / 2 / scale;
    const yMin = cy0 - H / 2 / scale;
    const yMax = cy0 + H / 2 / scale;
    for (let x = Math.floor(xMin / step) * step; x <= xMax; x += step) {
      const major = Math.abs(Math.round(x / step) % (droneMode ? 2 : 5)) === 0;
      ctx.strokeStyle = major ? "rgba(80,140,175,0.22)" : "rgba(80,140,175,0.08)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(X(x), 0);
      ctx.lineTo(X(x), H);
      ctx.stroke();
    }
    for (let y = Math.floor(yMin / step) * step; y <= yMax; y += step) {
      const major = Math.abs(Math.round(y / step) % (droneMode ? 2 : 5)) === 0;
      ctx.strokeStyle = major ? "rgba(80,140,175,0.22)" : "rgba(80,140,175,0.08)";
      ctx.beginPath();
      ctx.moveTo(0, Y(y));
      ctx.lineTo(W, Y(y));
      ctx.stroke();
    }
    // Axes
    ctx.strokeStyle = "rgba(231,238,247,0.35)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(X(0), Y(0));
    ctx.lineTo(X(0.25), Y(0));
    ctx.moveTo(X(0), Y(0));
    ctx.lineTo(X(0), Y(0.25));
    ctx.stroke();
    ctx.font = `600 10px ${FONT_MONO}`;
    ctx.fillStyle = "rgba(255,138,149,0.8)";
    ctx.fillText("+x", X(0.26), Y(0) + 4);
    ctx.fillStyle = "rgba(93,222,160,0.8)";
    ctx.fillText("+y", X(0) - 8, Y(0.27));

    // Drone geofence + launch pad
    if (droneMode && env) {
      const f = env.fence;
      ctx.save();
      ctx.fillStyle = "rgba(61,214,198,0.04)";
      ctx.fillRect(X(f.min.x), Y(f.max.y), (f.max.x - f.min.x) * scale, (f.max.y - f.min.y) * scale);
      ctx.setLineDash([8, 5]);
      ctx.strokeStyle = "rgba(61,214,198,0.7)";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(X(f.min.x), Y(f.max.y), (f.max.x - f.min.x) * scale, (f.max.y - f.min.y) * scale);
      ctx.setLineDash([]);
      ctx.font = `600 10px ${FONT_MONO}`;
      ctx.fillStyle = "rgba(61,214,198,0.85)";
      ctx.fillText(`GEOFENCE "${f.id}" · ${env.minAltitude}–${env.maxAltitude} m`, X(f.min.x) + 6, Y(f.max.y) + 14);
      const home = droneOf(state)?.home ?? v3(0, 0, 0);
      ctx.strokeStyle = "rgba(231,238,247,0.45)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(X(home.x), Y(home.y), 0.38 * scale, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = "rgba(231,238,247,0.55)";
      ctx.textAlign = "center";
      ctx.fillText("H", X(home.x), Y(home.y) + 4);
      ctx.textAlign = "left";
      ctx.restore();
    }

    // Keep-out
    for (const zone of vc.keepOut) {
      const kx = X(zone.min.x);
      const ky = Y(zone.max.y);
      const kw = (zone.max.x - zone.min.x) * scale;
      const kh = (zone.max.y - zone.min.y) * scale;
      ctx.save();
      ctx.fillStyle = "rgba(255,93,108,0.07)";
      ctx.fillRect(kx, ky, kw, kh);
      ctx.beginPath();
      ctx.rect(kx, ky, kw, kh);
      ctx.clip();
      ctx.strokeStyle = "rgba(255,93,108,0.16)";
      for (let i = -kh; i < kw; i += 10) {
        ctx.beginPath();
        ctx.moveTo(kx + i, ky + kh);
        ctx.lineTo(kx + i + kh, ky);
        ctx.stroke();
      }
      ctx.restore();
      ctx.strokeStyle = "rgba(255,93,108,0.6)";
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(kx, ky, kw, kh);
      ctx.setLineDash([]);
      ctx.fillStyle = "rgba(255,138,149,0.85)";
      ctx.fillText(droneMode ? `KEEP-OUT · 0–${zone.max.z.toFixed(1)} m` : "KEEP-OUT", kx + 6, ky + 14);
    }

    const pal = this.palette(vc);
    const ee = this.eeWorld();

    // Human proximity (top-down slice through the shells)
    const now = performance.now();
    for (const z of vc.proximity.map(proxShells)) {
      const zx = X(z.c.x);
      const zy = Y(z.c.y);
      const age = (now - (this.proxBlocked.get(z.id) ?? -1e9)) / 1000;
      const blocked = age < 1.6 ? 1 - age / 1.6 : 0;
      const inSoft = len(sub(ee, z.c)) < z.soft;
      ctx.save();
      ctx.beginPath();
      ctx.arc(zx, zy, z.soft * scale, 0, Math.PI * 2);
      ctx.fillStyle = rgba(COL.warn, inSoft ? 0.1 : 0.05);
      ctx.fill();
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = rgba(COL.warn, inSoft ? 0.8 : 0.45);
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(zx, zy, z.hard * scale, 0, Math.PI * 2);
      ctx.fillStyle = rgba("#ff7a59", 0.1 + 0.3 * blocked);
      ctx.fill();
      ctx.strokeStyle = rgba(blocked > 0 ? COL.danger : "#ff7a59", 0.65 + 0.35 * blocked);
      ctx.lineWidth = 1.5 + 1.5 * blocked;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(zx, zy, z.body * scale, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(91,79,168,0.35)";
      ctx.fill();
      ctx.strokeStyle = "rgba(201,191,255,0.5)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.font = `600 9px ${FONT_MONO}`;
      ctx.textAlign = "center";
      ctx.fillStyle = "rgba(255,200,150,0.9)";
      ctx.fillText(`${z.id.toUpperCase()} · z ${z.c.z.toFixed(2)}`, zx, zy - z.soft * scale - 6);
      if (blocked > 0) {
        ctx.fillStyle = rgba(COL.danger, 0.4 + 0.6 * blocked);
        ctx.fillText("GOAL BLOCKED", zx, zy + z.soft * scale + 14);
      } else if (inSoft) {
        ctx.fillStyle = COL.warn;
        ctx.fillText(`SLOW ≤ ${z.maxSpeed}×`, zx, zy + z.soft * scale + 14);
      }
      ctx.textAlign = "left";
      ctx.restore();
    }

    if (droneMode) {
      const t = droneOf(state);
      if (vc.goal) {
        ctx.strokeStyle = rgba(vc.pending ? COL.warn : COL.accent, 0.8);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(X(vc.goal.x), Y(vc.goal.y), 12, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (t?.target) {
        ctx.save();
        ctx.setLineDash([5, 5]);
        ctx.strokeStyle = rgba(COL.accent, 0.7);
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(X(ee.x), Y(ee.y));
        ctx.lineTo(X(t.target.x), Y(t.target.y));
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(X(t.target.x), Y(t.target.y), 7, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      const hx = X(this.human.p.x);
      const hy = Y(this.human.p.y);
      ball(ctx, { x: hx, y: hy, s: 1, d: 1 }, 10, "#5b4fa8");
      ctx.fillStyle = "rgba(201,191,255,0.85)";
      ctx.font = `600 9px ${FONT_MONO}`;
      ctx.fillText("OPERATOR", hx + 14, hy + 3);
    } else if (arm) {
      for (const tb of ARM_TABLES) {
        ctx.fillStyle = "rgba(58,74,94,0.5)";
        ctx.strokeStyle = "rgba(138,160,184,0.35)";
        ctx.fillRect(X(tb.c.x - tb.half), Y(tb.c.y + tb.half), tb.half * 2 * scale, tb.half * 2 * scale);
        ctx.strokeRect(X(tb.c.x - tb.half), Y(tb.c.y + tb.half), tb.half * 2 * scale, tb.half * 2 * scale);
        ctx.fillStyle = "rgba(138,160,184,0.7)";
        ctx.font = `600 9px ${FONT_MONO}`;
        ctx.fillText(tb.label.toUpperCase(), X(tb.c.x - tb.half) + 4, Y(tb.c.y - tb.half) - 4);
      }
      // reach
      ctx.strokeStyle = rgba(COL.accent, 0.25);
      ctx.setLineDash([3, 6]);
      ctx.beginPath();
      ctx.arc(X(0), Y(0), 2 * ARM_L * scale, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      // cube
      ctx.fillStyle = "#f2a541";
      const cs = CUBE_HALF * 2 * scale;
      ctx.fillRect(X(this.cube.p.x) - cs / 2, Y(this.cube.p.y) - cs / 2, cs, cs);
      // links (top-down)
      const [yaw, s1, s2] = this.joints ?? armIk(this.ee ?? v3(0.35, 0, 0.35));
      const r1 = ARM_L * Math.cos(s1);
      const r2 = r1 + ARM_L * Math.cos(s1 + s2);
      const ex = r1 * Math.cos(yaw);
      const ey = r1 * Math.sin(yaw);
      const wx = r2 * Math.cos(yaw);
      const wy = r2 * Math.sin(yaw);
      ctx.lineCap = "round";
      ctx.strokeStyle = "#cfd8e3";
      ctx.lineWidth = 9;
      ctx.beginPath();
      ctx.moveTo(X(0), Y(0));
      ctx.lineTo(X(ex), Y(ey));
      ctx.lineTo(X(wx), Y(wy));
      ctx.stroke();
      ball(ctx, { x: X(0), y: Y(0), s: 1, d: 1 }, 14, "#27323f", rgba(pal.accent, 0.8));
      ball(ctx, { x: X(ex), y: Y(ey), s: 1, d: 1 }, 7, "#27323f", rgba(pal.accent, 0.7));
    } else {
      if (vc.goal) {
        ctx.strokeStyle = rgba(vc.pending ? COL.warn : COL.accent, 0.8);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(X(vc.goal.x), Y(vc.goal.y), 12, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.moveTo(X(this.base.x), Y(this.base.y));
        ctx.lineTo(X(vc.goal.x), Y(vc.goal.y));
        ctx.stroke();
        ctx.setLineDash([]);
      }
      // human
      const hx = X(this.human.p.x);
      const hy = Y(this.human.p.y);
      ball(ctx, { x: hx, y: hy, s: 1, d: 1 }, 10, "#5b4fa8");
      ctx.fillStyle = "rgba(201,191,255,0.85)";
      ctx.font = `600 9px ${FONT_MONO}`;
      ctx.fillText("OPERATOR", hx + 14, hy + 3);
      // robot base with heading
      const bx = X(this.base.x);
      const by = Y(this.base.y);
      ctx.save();
      ctx.translate(bx, by);
      ctx.rotate(-this.yaw);
      ctx.fillStyle = "#cfd8e3";
      roundRect(ctx, -12, -18, 24, 36, 8);
      ctx.fill();
      ctx.fillStyle = pal.accent;
      ctx.beginPath();
      ctx.moveTo(22, 0);
      ctx.lineTo(13, -7);
      ctx.lineTo(13, 7);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      ctx.strokeStyle = rgba(COL.accent, 0.5);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(X(ee.x), Y(ee.y));
      ctx.stroke();
    }

    // trail
    const n = this.trail.length;
    for (let i = 1; i < n; i++) {
      const a = this.trail[i - 1]!;
      const b = this.trail[i]!;
      ctx.strokeStyle = rgba(COL.ok, (i / n) * 0.6);
      ctx.lineWidth = 1 + (i / n) * 2;
      ctx.beginPath();
      ctx.moveTo(X(a.x), Y(a.y));
      ctx.lineTo(X(b.x), Y(b.y));
      ctx.stroke();
    }

    // EE marker: size + halo from height
    const closed = this.grip < 0.35 && !droneMode;
    const exs = X(ee.x);
    const eys = Y(ee.y);
    if (droneMode) this.drawDroneTopDown(exs, eys, scale, pal.accent, droneOf(state));
    ctx.save();
    if (droneMode) ctx.globalAlpha = 0;
    ctx.shadowColor = closed ? COL.warn : COL.ok;
    ctx.shadowBlur = 14;
    ctx.fillStyle = closed ? COL.warn : COL.ok;
    ctx.beginPath();
    ctx.arc(exs, eys, 6 + ee.z * 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    if (!droneMode) {
      ctx.strokeStyle = rgba(closed ? COL.warn : COL.ok, 0.4);
      ctx.beginPath();
      ctx.arc(exs, eys, 14 + ee.z * 10, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (vc.pending) this.drawPendingRing({ x: exs, y: eys, s: 1, d: 1 });

    // Height gauge
    const gx = W - 34;
    const gy0 = 70;
    const gh = H - 150;
    const zMax = arm ? 0.8 : droneMode ? (env?.maxAltitude ?? 3) + 0.5 : 1.8;
    roundRect(ctx, gx - 5, gy0, 10, gh, 5);
    ctx.fillStyle = "rgba(14,21,32,0.9)";
    ctx.fill();
    ctx.strokeStyle = "rgba(138,160,184,0.3)";
    ctx.stroke();
    const zf = clamp(ee.z / zMax, 0, 1);
    const zg = ctx.createLinearGradient(0, gy0 + gh, 0, gy0);
    zg.addColorStop(0, "#1a8a7e");
    zg.addColorStop(1, COL.ok);
    roundRect(ctx, gx - 5, gy0 + gh * (1 - zf), 10, gh * zf, 5);
    ctx.fillStyle = zg;
    ctx.fill();
    ctx.font = `600 9px ${FONT_MONO}`;
    ctx.fillStyle = COL.muted;
    ctx.textAlign = "center";
    ctx.fillText(droneMode ? "alt" : "z", gx, gy0 - 8);
    ctx.fillText(ee.z.toFixed(2), gx, gy0 + gh + 14);
    if (droneMode && env) {
      // Floor and ceiling ticks on the gauge
      for (const [zv, col, label] of [
        [env.maxAltitude, COL.danger, "ceil"],
        [env.minAltitude, COL.warn, "floor"],
      ] as const) {
        const yy = gy0 + gh * (1 - clamp(zv / zMax, 0, 1));
        ctx.strokeStyle = col;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(gx - 9, yy);
        ctx.lineTo(gx + 9, yy);
        ctx.stroke();
        ctx.textAlign = "right";
        ctx.fillStyle = col;
        ctx.fillText(label, gx - 12, yy + 3);
      }
    }
    ctx.textAlign = "left";

    // Scale bar
    const sbx = 18;
    const sby = 74;
    ctx.strokeStyle = "rgba(231,238,247,0.6)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(sbx, sby);
    const sbm = droneMode ? 1 : 0.5;
    ctx.lineTo(sbx + sbm * scale, sby);
    ctx.moveTo(sbx, sby - 4);
    ctx.lineTo(sbx, sby + 4);
    ctx.moveTo(sbx + sbm * scale, sby - 4);
    ctx.lineTo(sbx + sbm * scale, sby + 4);
    ctx.stroke();
    ctx.fillStyle = "rgba(231,238,247,0.7)";
    ctx.fillText(`${sbm} m`, sbx + 4, sby - 7);
  }

  /** Top-down quadrotor glyph: X frame, rotor circles, heading arrow, altitude halo. */
  private drawDroneTopDown(x: number, y: number, scale: number, accent: string, t: DroneTelemetry | null): void {
    const { ctx } = this;
    const alt = t?.altitude ?? 0;
    const arm = 0.27 * scale;
    ctx.save();
    // Altitude halo (bigger when higher)
    ctx.strokeStyle = rgba(COL.ok, 0.35);
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.arc(x, y, arm + 8 + alt * 8, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.translate(x, y);
    ctx.rotate(-this.yaw);
    ctx.strokeStyle = "#cfd8e3";
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    for (let i = 0; i < 4; i++) {
      const a = Math.PI / 4 + (i * Math.PI) / 2;
      const hx = Math.cos(a) * arm;
      const hy = -Math.sin(a) * arm;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(hx, hy);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(hx, hy, 0.13 * scale, 0, Math.PI * 2);
      ctx.fillStyle = rgba("#9fb4c8", 0.08 + 0.18 * this.drone.spin);
      ctx.fill();
      ctx.strokeStyle = rgba(Math.cos(a) > 0 ? accent : COL.danger, 0.7);
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.strokeStyle = "#cfd8e3";
      ctx.lineWidth = 4;
    }
    ctx.fillStyle = "#cfd8e3";
    roundRect(ctx, -0.12 * scale, -0.085 * scale, 0.24 * scale, 0.17 * scale, 4);
    ctx.fill();
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.moveTo(0.2 * scale + 6, 0);
    ctx.lineTo(0.2 * scale - 2, -6);
    ctx.lineTo(0.2 * scale - 2, 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // ── HUD ──
  private drawHud(state: RobotState, vc: VizContext, mode: VizMode): void {
    const { ctx, W, H } = this;
    const pal = this.palette(vc);
    const arm = vc.backend === "simulated-arm";
    const droneMode = vc.backend === "simulated-drone";
    const drone = droneMode ? droneOf(state) : null;
    const compact = W < 560;

    // Vignette
    const vg = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
    vg.addColorStop(0, "rgba(0,0,0,0)");
    vg.addColorStop(1, "rgba(0,0,0,0.45)");
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, W, H);

    // Top-left title
    const title = compact
      ? `${arm ? "ARM" : droneMode ? "DRONE" : "HUMANOID"} · ${mode === "schema" ? "TOP" : "2.5D"}`
      : `${arm ? "SIM ARM · 6-DOF" : droneMode ? "SIM DRONE · QUADROTOR" : "SIM HUMANOID"} · ${mode === "schema" ? "TOP-DOWN" : "2.5D"}`;
    pill(ctx, 10, 10, title, COL.text, { dot: true, size: compact ? 9 : 10 });
    ctx.font = `400 10px ${FONT_SANS}`;
    ctx.fillStyle = "rgba(138,160,184,0.55)";
    ctx.textAlign = "center";
    if (!compact) ctx.fillText("Generic simulated robot · not a commercial design", W / 2, H - 12);
    ctx.textAlign = "left";

    // Top-right mode + control
    const modeCol =
      state.mode === "estop" || vc.estop
        ? COL.danger
        : state.mode === "moving" || state.mode === "executing_task"
          ? COL.accent
          : state.mode === "grasping"
            ? COL.warn
            : state.mode === "disconnected"
              ? COL.dim
              : COL.ok;
    const modeText = drone ? (drone.failsafe ? `${drone.failsafe} landing` : drone.flightState.replace("_", " ")) : state.mode;
    const w1 = pill(ctx, W - 10, 10, (vc.estop ? "ESTOP" : modeText).toUpperCase(), drone?.failsafe ? COL.danger : modeCol, {
      dot: true,
      align: "right",
      size: compact ? 9 : 10,
    });
    if (!compact) {
      pill(ctx, W - 18 - w1, 10, vc.controlEnabled ? "CONTROL ON" : "CONTROL OFF", vc.controlEnabled ? COL.accent : COL.warn, {
        align: "right",
        size: 10,
      });
    }

    // Bottom readout panel
    const p = state.pose?.position;
    const b = state.basePose?.position;
    const lines: Array<[string, string]> = [
      [droneMode ? "POS" : "EE", p ? `${p.x.toFixed(2)}  ${p.y.toFixed(2)}  ${p.z.toFixed(2)}` : "—"],
    ];
    if (drone) {
      const v = drone.velocity;
      lines.push(["ALT", `${drone.altitude.toFixed(2)} m  ${((this.yaw * 180) / Math.PI).toFixed(0)}°  ${Math.hypot(v.x, v.y, v.z).toFixed(1)} m/s`]);
      lines.push(["STATE", `${drone.flightState.replace("_", " ")}${drone.armed ? " · armed" : " · disarmed"}`]);
    } else if (!arm) lines.push(["BASE", b ? `${b.x.toFixed(2)}  ${b.y.toFixed(2)}  ${((this.yaw * 180) / Math.PI).toFixed(0)}°` : "—"]);
    if (compact) lines.length = 1;
    const ph = 26 + lines.length * 16 + 18;
    const px = 10;
    const py = H - ph - 10;
    const pw = compact ? 170 : 210;
    roundRect(ctx, px, py, pw, ph, 10);
    ctx.fillStyle = "rgba(8,13,20,0.72)";
    ctx.fill();
    ctx.strokeStyle = "rgba(138,160,184,0.2)";
    ctx.stroke();
    ctx.font = `500 10px ${FONT_MONO}`;
    lines.forEach(([k, v], i) => {
      ctx.fillStyle = COL.dim;
      ctx.fillText(k, px + 12, py + 20 + i * 16);
      ctx.fillStyle = COL.text;
      ctx.fillText(v, px + 52, py + 20 + i * 16);
    });
    const gy = py + 20 + lines.length * 16 + 2;
    ctx.fillStyle = COL.dim;
    ctx.fillText(drone ? "BATT" : "GRIP", px + 12, gy + 4);
    roundRect(ctx, px + 52, gy - 3, pw - 64, 8, 4);
    ctx.fillStyle = "rgba(36,48,65,0.9)";
    ctx.fill();
    const level = drone ? clamp(drone.battery / 100, 0, 1) : clamp(this.grip, 0, 1);
    const gc = drone
      ? drone.battery <= 12
        ? COL.danger
        : drone.lowBattery
          ? COL.warn
          : COL.ok
      : this.grip < 0.35
        ? COL.warn
        : COL.ok;
    roundRect(ctx, px + 52, gy - 3, Math.max(8, (pw - 64) * level), 8, 4);
    ctx.fillStyle = gc;
    ctx.fill();
    if (drone && !compact) {
      ctx.fillStyle = gc;
      ctx.textAlign = "right";
      ctx.fillText(`${drone.battery.toFixed(0)}%`, px + pw - 12, gy - 7);
      ctx.textAlign = "left";
    }

    // Bottom-right skill / confirm
    const sk = vc.skill;
    if (vc.pending || sk) {
      const sw = compact ? Math.min(150, W - 200) : 230;
      const sh = 50;
      const sx = W - sw - 10;
      const sy = H - sh - 10;
      roundRect(ctx, sx, sy, sw, sh, 10);
      ctx.fillStyle = "rgba(8,13,20,0.72)";
      ctx.fill();
      const pending = !!vc.pending;
      const blink = 0.55 + 0.45 * Math.sin(this.t * 6);
      ctx.strokeStyle = pending ? rgba(COL.warn, 0.4 + 0.5 * blink) : "rgba(138,160,184,0.2)";
      ctx.stroke();
      ctx.font = `600 10px ${FONT_MONO}`;
      if (pending) {
        ctx.fillStyle = COL.warn;
        ctx.fillText("AWAITING CONFIRM", sx + 12, sy + 20);
        ctx.fillStyle = COL.text;
        ctx.font = `500 11px ${FONT_MONO}`;
        ctx.fillText(vc.pending!.task, sx + 12, sy + 37);
      } else if (sk) {
        const col =
          sk.status === "failed" || sk.status === "needs_help"
            ? COL.danger
            : sk.status === "succeeded"
              ? COL.ok
              : COL.accent;
        ctx.fillStyle = col;
        ctx.fillText(`${sk.name}`, sx + 12, sy + 20);
        ctx.fillStyle = COL.muted;
        ctx.textAlign = "right";
        ctx.fillText(`${sk.status} · ${Math.min(sk.step + 1, sk.steps)}/${sk.steps}`, sx + sw - 12, sy + 20);
        ctx.textAlign = "left";
        roundRect(ctx, sx + 12, sy + 31, sw - 24, 7, 3.5);
        ctx.fillStyle = "rgba(36,48,65,0.9)";
        ctx.fill();
        const g = ctx.createLinearGradient(sx + 12, 0, sx + sw - 12, 0);
        g.addColorStop(0, tone(col, -0.4));
        g.addColorStop(1, col);
        roundRect(ctx, sx + 12, sy + 31, Math.max(7, (sw - 24) * clamp(sk.progress, 0, 1)), 7, 3.5);
        ctx.fillStyle = g;
        ctx.fill();
      }
    }

    // Control off notice
    if (vc.connected && !vc.controlEnabled && !vc.estop && !compact) {
      ctx.font = `500 11px ${FONT_SANS}`;
      const text = "Control disabled · robot holds still";
      const tw = ctx.measureText(text).width;
      roundRect(ctx, W / 2 - tw / 2 - 12, 14, tw + 24, 24, 12);
      ctx.fillStyle = "rgba(240,180,41,0.12)";
      ctx.fill();
      ctx.strokeStyle = "rgba(240,180,41,0.45)";
      ctx.stroke();
      ctx.fillStyle = "#ffe7b0";
      ctx.textAlign = "center";
      ctx.fillText(text, W / 2, 30);
      ctx.textAlign = "left";
    }

    // E-stop overlay
    if (vc.estop || state.mode === "estop") {
      const k = 0.5 + 0.5 * Math.sin(this.t * 5);
      const eg = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.max(W, H) * 0.7);
      eg.addColorStop(0, "rgba(255,93,108,0)");
      eg.addColorStop(1, `rgba(255,93,108,${0.18 + 0.12 * k})`);
      ctx.fillStyle = eg;
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = rgba(COL.danger, 0.5 + 0.4 * k);
      ctx.lineWidth = 3;
      roundRect(ctx, 1.5, 1.5, W - 3, H - 3, 10);
      ctx.stroke();
      // hazard plate
      const pw2 = Math.min(300, W - 24);
      const ph2 = 44;
      const x = W / 2 - pw2 / 2;
      const y = 58;
      ctx.save();
      roundRect(ctx, x, y, pw2, ph2, 8);
      ctx.clip();
      ctx.fillStyle = "#2a0d13";
      ctx.fillRect(x, y, pw2, ph2);
      ctx.fillStyle = "rgba(255,93,108,0.25)";
      for (let i = -ph2; i < pw2; i += 18) {
        ctx.beginPath();
        ctx.moveTo(x + i, y + ph2);
        ctx.lineTo(x + i + 9, y + ph2);
        ctx.lineTo(x + i + 9 + ph2, y);
        ctx.lineTo(x + i + ph2, y);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
      ctx.strokeStyle = COL.danger;
      ctx.lineWidth = 1.5;
      roundRect(ctx, x, y, pw2, ph2, 8);
      ctx.stroke();
      ctx.font = `700 15px ${FONT_SANS}`;
      ctx.fillStyle = "#ffd5da";
      ctx.textAlign = "center";
      ctx.font = `700 ${compact ? 12 : 15}px ${FONT_SANS}`;
      ctx.fillText(
        compact
          ? "EMERGENCY STOP"
          : droneMode
            ? drone && drone.flightState !== "landed"
              ? "EMERGENCY STOP · landing under control"
              : "EMERGENCY STOP · landed, disarmed"
            : "EMERGENCY STOP · motion inhibited",
        W / 2,
        y + 27
      );
      ctx.textAlign = "left";
    }

    // Disconnected overlay
    if (!vc.connected) {
      ctx.fillStyle = "rgba(6,10,15,0.5)";
      ctx.fillRect(0, 0, W, H);
      const cw = Math.min(300, W - 24);
      const ch = 76;
      const x = W / 2 - cw / 2;
      const y = H / 2 - ch / 2;
      roundRect(ctx, x, y, cw, ch, 14);
      ctx.fillStyle = "rgba(14,21,32,0.92)";
      ctx.fill();
      ctx.strokeStyle = "rgba(61,214,198,0.35)";
      ctx.stroke();
      ctx.textAlign = "center";
      ctx.font = `600 15px ${FONT_SANS}`;
      ctx.fillStyle = COL.text;
      ctx.fillText("Simulator idle", W / 2, y + 31);
      ctx.font = `400 12px ${FONT_SANS}`;
      ctx.fillStyle = COL.muted;
      ctx.fillText(compact ? "Connect, then Enable control" : "Connect, then Enable control to drive it", W / 2, y + 53);
      ctx.textAlign = "left";
    }
  }
}
