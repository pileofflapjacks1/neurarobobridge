/**
 * Drone telemetry shared by the simulated drone backend, drone policies and UIs.
 *
 * The backend publishes it as `RobotState.meta.drone`. Policies read it to gate
 * arm / take-off / flight by flight state and battery. Nothing here talks to a
 * real flight controller: a real backend would map its own telemetry into this
 * shape from a plugin.
 */

import type { Vec3 } from "../types/intention.js";
import type { RobotCommand, RobotState } from "../types/robot.js";

/** Phase of flight. "landed" covers both armed and disarmed on the ground. */
export type DroneFlightState = "landed" | "taking_off" | "flying" | "landing";

/** Why the drone is flying itself down (no human command accepted until landed). */
export type DroneFailsafeReason = "estop" | "watchdog" | "low_battery";

export interface DroneTelemetry {
  flightState: DroneFlightState;
  /** Motors armed (props spinning). Always true while airborne. */
  armed: boolean;
  /** Battery percent 0–100. */
  battery: number;
  /** Height above ground (m). Same as position.z. */
  altitude: number;
  position: Vec3;
  velocity: Vec3;
  /** Heading (rad, about +z). */
  yaw: number;
  /** Launch pad (ground). */
  home: Vec3;
  /** Active fail-safe descent, or null. */
  failsafe: DroneFailsafeReason | null;
  /** Current flight goal, or null when holding position. */
  target: Vec3 | null;
  /** Battery at or below the backend's low threshold. */
  lowBattery: boolean;
  /** Altitude a take-off without an explicit altitude climbs to (m). */
  takeoffAltitude: number;
}

/** Drone telemetry from a robot state, or null when the robot is not a drone. */
export function droneTelemetryOf(
  state: RobotState | null | undefined
): DroneTelemetry | null {
  const d = state?.meta?.drone;
  if (!d || typeof d !== "object") return null;
  const t = d as Partial<DroneTelemetry>;
  if (typeof t.flightState !== "string" || typeof t.battery !== "number") {
    return null;
  }
  return t as DroneTelemetry;
}

/** True while off the ground (taking off, flying or landing). */
export function isAirborne(t: DroneTelemetry | null): boolean {
  return !!t && t.flightState !== "landed";
}

/** Custom command names the simulated drone accepts. */
export const DRONE_CUSTOM_COMMANDS = [
  "arm",
  "disarm",
  "take_off",
  "land",
  "hover",
] as const;
export type DroneCustomCommand = (typeof DRONE_CUSTOM_COMMANDS)[number];

/** What a drone command asks for, after resolving defaults against telemetry. */
export type DroneIntent =
  | { type: "arm" }
  | { type: "disarm" }
  | { type: "take_off"; goal: Vec3 }
  | { type: "land"; goal: Vec3 }
  | { type: "hover" }
  /** Fly to a 3D point. `returnHome` lands after arrival. */
  | { type: "fly"; goal: Vec3; returnHome?: boolean }
  | { type: "other" };

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/**
 * Resolve a drone command to its flight meaning.
 *
 * - `move_to` → fly to the pose; `move_delta` → current position + delta.
 * - `navigate` / task `go_to` → fly to goal (x, y); goal.z > 0 sets the
 *   altitude, otherwise the current altitude is held.
 * - `home` / task `return_home` → fly to home (x, y) at the current altitude,
 *   then land.
 * - custom or task `take_off` → climb to params.altitude (default
 *   telemetry.takeoffAltitude); `land` → descend in place.
 */
export function droneIntentOf(command: RobotCommand, t: DroneTelemetry): DroneIntent {
  const here = t.position;
  const holdAlt = (g: Vec3): Vec3 => ({
    x: g.x,
    y: g.y,
    z: g.z > 0 ? g.z : here.z,
  });
  const named = (name: string, params?: Record<string, unknown>, position?: Vec3): DroneIntent => {
    switch (name) {
      case "arm":
        return { type: "arm" };
      case "disarm":
        return { type: "disarm" };
      case "take_off": {
        const alt = num(params?.altitude) ?? t.takeoffAltitude;
        return { type: "take_off", goal: { x: here.x, y: here.y, z: alt } };
      }
      case "land":
        return { type: "land", goal: { x: here.x, y: here.y, z: 0 } };
      case "hover":
        return { type: "hover" };
      case "go_to":
        return position ? { type: "fly", goal: holdAlt(position) } : { type: "other" };
      case "return_home":
        return {
          type: "fly",
          goal: { x: t.home.x, y: t.home.y, z: here.z },
          returnHome: true,
        };
      default:
        return { type: "other" };
    }
  };

  switch (command.kind) {
    case "move_to":
      return command.pose ? { type: "fly", goal: { ...command.pose.position } } : { type: "other" };
    case "move_delta": {
      const d = command.pose?.position;
      if (!d) return { type: "other" };
      return { type: "fly", goal: { x: here.x + d.x, y: here.y + d.y, z: here.z + d.z } };
    }
    case "navigate":
      return command.goal ? { type: "fly", goal: holdAlt(command.goal) } : { type: "other" };
    case "home":
      return named("return_home");
    case "custom":
      return command.custom ? named(command.custom.command, command.custom.params) : { type: "other" };
    case "execute_task":
      return command.task
        ? named(command.task.name, command.task.params, command.task.position)
        : { type: "other" };
    case "stop":
    case "cancel_task":
      return { type: "hover" };
    default:
      return { type: "other" };
  }
}
