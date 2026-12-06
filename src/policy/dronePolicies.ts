/**
 * Drone safety envelope policies.
 *
 * All of them pass through commands for robots that publish no drone telemetry
 * (`RobotState.meta.drone`), so they are safe to install alongside other
 * backends. Each rejects rather than clamps a bad flight goal: under
 * uncertainty a drone holds its hover instead of flying somewhere else.
 *
 * Landing is never blocked by altitude, geofence or airspace checks. Keeping a
 * drone in the air is never the safer choice.
 */

import type { SafetyPolicy, PolicyContext, PolicyResult, Zone3, ProximityCapsule } from "./types.js";
import type { Vec3 } from "../types/intention.js";
import type { DroneSafetyConfig } from "../types/config.js";
import {
  droneIntentOf,
  droneTelemetryOf,
  type DroneIntent,
  type DroneTelemetry,
} from "../robot/drone.js";

/** Resolved drone safety defaults. */
export const DEFAULT_DRONE_SAFETY = {
  minAltitude: 0.5,
  maxAltitude: 4,
  maxSpeedMs: 1.5,
  humanClearance: 1,
  lowBatteryPercent: 25,
} as const;

/** Geofence used when neither `drone.geofence` nor `homeGeofence` is set. */
export function defaultDroneGeofence(maxAltitude: number = DEFAULT_DRONE_SAFETY.maxAltitude): Zone3 {
  return {
    id: "drone_default_fence",
    min: { x: -5, y: -5, z: 0 },
    max: { x: 5, y: 5, z: maxAltitude },
  };
}

interface DroneCtx {
  t: DroneTelemetry;
  intent: DroneIntent;
}

/** Telemetry + resolved intent, or null when the policy does not apply. */
function droneCtx(ctx: PolicyContext): DroneCtx | null {
  const t = droneTelemetryOf(ctx.robotState);
  if (!t || !ctx.command) return null;
  return { t, intent: droneIntentOf(ctx.command, t) };
}

function deny(message: string): PolicyResult {
  return { allow: false, reason: "policy_violation", severity: "warning", message };
}

/** Goal the drone would climb or fly to (not landing). */
function flightGoal(intent: DroneIntent): Vec3 | null {
  if (intent.type === "fly" || intent.type === "take_off") return intent.goal;
  return null;
}

/** Would this goal end farther (horizontally) from home than the drone is now? */
function outbound(t: DroneTelemetry, goal: Vec3): boolean {
  const from = Math.hypot(t.position.x - t.home.x, t.position.y - t.home.y);
  const to = Math.hypot(goal.x - t.home.x, goal.y - t.home.y);
  return to > from + 0.05;
}

const fmt = (v: Vec3) => `(${v.x.toFixed(2)}, ${v.y.toFixed(2)}, ${v.z.toFixed(2)})`;

/**
 * Flight-state sequencing and battery gates.
 * - arm: on the ground, battery above low.
 * - take-off: armed, on the ground, battery above low.
 * - fly / return home: only while flying; at low battery no flight that ends
 *   farther from home than the drone is now (return home and land still work).
 * - disarm: only on the ground. land: only in the air.
 * - during a fail-safe descent nothing but stop / cancel is accepted.
 */
export function createDroneFlightStatePolicy(cfg: DroneSafetyConfig = {}): SafetyPolicy {
  const low = cfg.lowBatteryPercent ?? DEFAULT_DRONE_SAFETY.lowBatteryPercent;
  return {
    id: "drone_flight_state",
    name: "Drone flight state + battery",
    evaluate(ctx) {
      const d = droneCtx(ctx);
      if (!d) return { allow: true };
      const { t, intent } = d;
      if (t.failsafe && intent.type !== "hover") {
        return deny(`Fail-safe landing (${t.failsafe}) in progress — wait for touchdown`);
      }
      const onGround = t.flightState === "landed";
      const batt = `${t.battery.toFixed(0)}%`;
      switch (intent.type) {
        case "arm":
          if (!onGround) return deny("Already airborne");
          if (t.battery <= low) return deny(`Battery ${batt} too low to arm`);
          return { allow: true };
        case "disarm":
          return onGround ? { allow: true } : deny("Cannot disarm in the air — land first");
        case "take_off":
          if (!onGround) return deny("Already airborne");
          if (!t.armed) return deny("Arm the drone before take-off");
          if (t.battery <= low) return deny(`Battery ${batt} too low for take-off`);
          return { allow: true };
        case "land":
          return onGround ? deny("Already on the ground") : { allow: true };
        case "fly":
          if (t.flightState !== "flying") {
            return deny(`Drone is ${t.flightState} — take off before flying`);
          }
          if (t.battery <= low && !intent.returnHome && outbound(t, intent.goal)) {
            return deny(`Low battery (${batt}) — only return home or land`);
          }
          return { allow: true };
        default:
          return { allow: true };
      }
    },
  };
}

/** Altitude floor and ceiling for take-off and flight goals. */
export function createDroneAltitudePolicy(cfg: DroneSafetyConfig = {}): SafetyPolicy {
  const floor = cfg.minAltitude ?? DEFAULT_DRONE_SAFETY.minAltitude;
  const ceiling = cfg.maxAltitude ?? DEFAULT_DRONE_SAFETY.maxAltitude;
  return {
    id: "drone_altitude",
    name: "Drone altitude floor / ceiling",
    evaluate(ctx) {
      const d = droneCtx(ctx);
      const goal = d && flightGoal(d.intent);
      if (!goal) return { allow: true };
      if (goal.z > ceiling) {
        return deny(`Altitude ${goal.z.toFixed(2)} m above ceiling ${ceiling} m`);
      }
      if (goal.z < floor) {
        return deny(`Altitude ${goal.z.toFixed(2)} m below floor ${floor} m — use land to descend`);
      }
      return { allow: true };
    },
  };
}

function inZone(p: Vec3, z: Zone3): boolean {
  return (
    p.x >= z.min.x && p.x <= z.max.x &&
    p.y >= z.min.y && p.y <= z.max.y &&
    p.z >= z.min.z && p.z <= z.max.z
  );
}

/** 3D geofence: take-off and flight goals must stay inside the fence box. */
export function createDroneGeofencePolicy(fence: Zone3): SafetyPolicy {
  return {
    id: "drone_geofence",
    name: "Drone geofence (3D)",
    evaluate(ctx) {
      const d = droneCtx(ctx);
      const goal = d && flightGoal(d.intent);
      if (!goal) return { allow: true };
      if (!inZone(goal, fence)) {
        return deny(`Flight goal ${fmt(goal)} outside geofence "${fence.id}"`);
      }
      return { allow: true };
    },
  };
}

/**
 * Does the segment a→b pass through the box? (slab test)
 * Exported for tests and UIs.
 */
export function segmentIntersectsBox(a: Vec3, b: Vec3, box: { min: Vec3; max: Vec3 }): boolean {
  let t0 = 0;
  let t1 = 1;
  for (const k of ["x", "y", "z"] as const) {
    const d = b[k] - a[k];
    if (Math.abs(d) < 1e-12) {
      if (a[k] < box.min[k] || a[k] > box.max[k]) return false;
      continue;
    }
    let ta = (box.min[k] - a[k]) / d;
    let tb = (box.max[k] - a[k]) / d;
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta);
    t1 = Math.min(t1, tb);
    if (t0 > t1) return false;
  }
  return true;
}

/** Closest distance from point p to segment a→b. Exported for tests and UIs. */
export function segmentPointDistance(a: Vec3, b: Vec3, p: Vec3): number {
  const ab = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  const len2 = ab.x * ab.x + ab.y * ab.y + ab.z * ab.z;
  let t = 0;
  if (len2 > 1e-12) {
    t = ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y + (p.z - a.z) * ab.z) / len2;
    t = Math.min(1, Math.max(0, t));
  }
  const c = { x: a.x + ab.x * t, y: a.y + ab.y * t, z: a.z + ab.z * t };
  return Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z);
}

/**
 * 3D airspace: the straight flight path from the current position to the
 * goal must not cross a keep-out box or come within a person's clearance.
 * Checks the whole path, not just the end point.
 */
export function createDroneAirspacePolicy(
  keepOut: Zone3[],
  humans: ProximityCapsule[],
  cfg: DroneSafetyConfig = {}
): SafetyPolicy {
  const extra = cfg.humanClearance ?? DEFAULT_DRONE_SAFETY.humanClearance;
  return {
    id: "drone_airspace",
    name: "Drone airspace (3D keep-out + people)",
    evaluate(ctx) {
      const d = droneCtx(ctx);
      const goal = d && flightGoal(d.intent);
      if (!d || !goal) return { allow: true };
      const from = d.t.position;
      for (const z of keepOut) {
        if (segmentIntersectsBox(from, goal, z)) {
          return deny(`Flight path ${fmt(from)} → ${fmt(goal)} crosses keep-out zone "${z.id}"`);
        }
      }
      for (const c of humans) {
        const hard = (c.radius ?? 0.3) + Math.max(c.minClearance ?? 0.15, extra);
        const dist = segmentPointDistance(from, goal, c.center);
        if (dist < hard) {
          return deny(
            `Flight path passes ${dist.toFixed(2)} m from "${c.id}" (needs ${hard.toFixed(2)} m)`
          );
        }
      }
      return { allow: true };
    },
  };
}

/**
 * Speed cap in m/s: scales the command's speed so the drone's top speed
 * (capabilities.maxBaseSpeedMs) times the scale stays under the cap.
 */
export function createDroneSpeedCapPolicy(cfg: DroneSafetyConfig = {}): SafetyPolicy {
  const capMs = cfg.maxSpeedMs ?? DEFAULT_DRONE_SAFETY.maxSpeedMs;
  return {
    id: "drone_speed_cap",
    name: "Drone speed cap",
    evaluate(ctx) {
      const d = droneCtx(ctx);
      if (!d || !flightGoal(d.intent) || !ctx.command) return { allow: true };
      const top = ctx.capabilities?.maxBaseSpeedMs ?? 2;
      const scale = Math.min(1, capMs / top);
      const current = ctx.command.speed ?? 1;
      if (current <= scale) return { allow: true };
      return {
        allow: true,
        severity: "info",
        message: `Speed capped to ${capMs} m/s`,
        patchCommand: { speed: Math.round(scale * 1000) / 1000 },
      };
    },
  };
}

/**
 * The full drone envelope, in evaluation order. `shared` supplies the
 * bridge-wide keep-out zones, people and home geofence.
 */
export function createDronePolicies(
  cfg: DroneSafetyConfig = {},
  shared: { keepOutZones?: Zone3[]; humanProximity?: ProximityCapsule[]; homeGeofence?: Zone3 } = {}
): SafetyPolicy[] {
  const ceiling = cfg.maxAltitude ?? DEFAULT_DRONE_SAFETY.maxAltitude;
  const fence = cfg.geofence ?? shared.homeGeofence ?? defaultDroneGeofence(ceiling);
  return [
    createDroneFlightStatePolicy(cfg),
    createDroneAltitudePolicy(cfg),
    createDroneGeofencePolicy(fence),
    createDroneAirspacePolicy(shared.keepOutZones ?? [], shared.humanProximity ?? [], cfg),
    createDroneSpeedCapPolicy(cfg),
  ];
}
