/**
 * Drone skills for the simulated quadrotor (shared autonomy: the person picks
 * the goal, the skill flies the steps). Every step goes through the drone
 * policies before it reaches the backend.
 *
 * These skills refuse to build for robots that publish no drone telemetry.
 * The generic `go_to` skill also flies a drone: its navigate goal holds the
 * current altitude unless the goal sets z > 0.
 */

import type { SkillContext, SkillDefinition, SkillStep } from "./types.js";
import { droneTelemetryOf, type DroneTelemetry } from "../robot/drone.js";

function telemetry(ctx: SkillContext): DroneTelemetry {
  const t = droneTelemetryOf(ctx.robotState);
  if (!t) throw new Error(`Skill "${ctx.task}" needs a drone backend`);
  return t;
}

function speed(ctx: SkillContext, base: number): number {
  return Math.min(1, Math.max(0.05, base * ctx.modulation.speed));
}

function finite(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/** Climb to params.altitude (or position.z, or the backend default) and hover. */
export const takeOffSkill: SkillDefinition = {
  name: "take_off",
  description: "Drone: climb from the pad to a hover altitude",
  requiresLocomotion: true,
  build(ctx): SkillStep[] {
    const t = telemetry(ctx);
    const altitude =
      finite(ctx.params?.altitude) ?? (ctx.position && ctx.position.z > 0 ? ctx.position.z : t.takeoffAltitude);
    return [
      {
        id: "take_off",
        label: `Take off to ${altitude.toFixed(1)} m`,
        timeoutMs: 20_000,
        command: {
          kind: "custom",
          custom: { command: "take_off", params: { altitude } },
          speed: speed(ctx, 0.6),
        },
      },
    ];
  },
};

/** Controlled descent in place, then disarm. */
export const landSkill: SkillDefinition = {
  name: "land",
  description: "Drone: descend in place and disarm",
  requiresLocomotion: true,
  build(ctx): SkillStep[] {
    telemetry(ctx);
    return [
      {
        id: "land",
        label: "Land",
        timeoutMs: 30_000,
        command: { kind: "custom", custom: { command: "land" } },
      },
    ];
  },
};

/** Brake and hold position for params.durationMs (default 1000). */
export const hoverSkill: SkillDefinition = {
  name: "hover",
  description: "Drone: brake and hold position",
  requiresLocomotion: true,
  build(ctx): SkillStep[] {
    telemetry(ctx);
    const ms = finite(ctx.params?.durationMs) ?? 1000;
    return [
      { id: "hover", label: "Hover", command: { kind: "stop" } },
      { id: "hover_end", label: "Hover complete", delayMs: ms, command: { kind: "stop" } },
    ];
  },
};

/** Fly back over the pad at the current altitude, then land. */
export const returnHomeSkill: SkillDefinition = {
  name: "return_home",
  description: "Drone: fly home at the current altitude, then land",
  requiresLocomotion: true,
  build(ctx): SkillStep[] {
    const t = telemetry(ctx);
    return [
      {
        id: "fly_home",
        label: "Fly home",
        timeoutMs: 30_000,
        command: {
          kind: "navigate",
          goal: { x: t.home.x, y: t.home.y, z: 0 },
          speed: speed(ctx, 0.6),
        },
      },
      {
        id: "land",
        label: "Land on the pad",
        delayMs: 200,
        timeoutMs: 30_000,
        command: { kind: "custom", custom: { command: "land" } },
      },
    ];
  },
};

export const DRONE_SKILLS: SkillDefinition[] = [
  takeOffSkill,
  landSkill,
  hoverSkill,
  returnHomeSkill,
];
