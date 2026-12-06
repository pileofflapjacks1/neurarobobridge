/**
 * Coordinate frames for robot commands and state.
 *
 * Convention (see docs/architecture.md, "Coordinate frames"):
 * - "world": fixed scene frame. `RobotState.pose`, `RobotState.basePose`,
 *   navigation goals, world objects, and safety-policy zones all use it.
 * - "base": the robot's mobile base. Origin at `basePose.position`, rotated by
 *   the base yaw about +z. +x is forward, +y is left, z is height above floor.
 *
 * For a fixed-base arm the base sits at the world origin with zero yaw, so the
 * two frames coincide and nothing changes. For the humanoid, the bridge
 * converts base-frame skill targets to world before policies see them and
 * before the backend executes them.
 */

import type { Pose, Quat, Vec3 } from "../types/intention.js";
import type { RobotCommand, RobotState } from "../types/robot.js";

export type CommandFrame = "world" | "base";

/** Yaw (rad, about +z) from a quaternion. Missing orientation → 0. */
export function yawFromQuat(q: Quat | undefined): number {
  if (!q) return 0;
  return Math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z));
}

/** Quaternion for a pure yaw rotation about +z. */
export function quatFromYaw(yaw: number): Quat {
  return { w: Math.cos(yaw / 2), x: 0, y: 0, z: Math.sin(yaw / 2) };
}

/** Rotate a vector about +z. */
export function rotateYaw(v: Vec3, yaw: number): Vec3 {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return { x: c * v.x - s * v.y, y: s * v.x + c * v.y, z: v.z };
}

/** Base pose (position + yaw) from robot state; identity when absent. */
export function basePoseOf(state: RobotState | null | undefined): {
  position: Vec3;
  yaw: number;
} {
  const b: Pose | undefined = state?.basePose;
  return {
    position: b?.position ? { ...b.position } : { x: 0, y: 0, z: 0 },
    yaw: yawFromQuat(b?.orientation),
  };
}

/** Convert a base-frame point to world. */
export function baseToWorld(p: Vec3, base: { position: Vec3; yaw: number }): Vec3 {
  const r = rotateYaw(p, base.yaw);
  return {
    x: base.position.x + r.x,
    y: base.position.y + r.y,
    z: base.position.z + r.z,
  };
}

/** Convert a world point into the base frame. */
export function worldToBase(p: Vec3, base: { position: Vec3; yaw: number }): Vec3 {
  return rotateYaw(
    {
      x: p.x - base.position.x,
      y: p.y - base.position.y,
      z: p.z - base.position.z,
    },
    -base.yaw
  );
}

/**
 * Resolve a command whose pose is in the base frame to a world-frame command.
 *
 * - `move_to` (base): target point → world point.
 * - `move_delta` (base): delta is rotated into world, then added to the current
 *   world hand pose so policies see the absolute goal; emitted as `move_to`.
 *   If the state has no hand pose, it stays a world-frame `move_delta`.
 *
 * Commands without `frame: "base"` are returned unchanged.
 */
export function resolveCommandFrame(
  command: RobotCommand,
  state: RobotState | null | undefined
): RobotCommand {
  if (command.frame !== "base" || !command.pose) return command;
  const base = basePoseOf(state);
  const p = command.pose.position;
  if (command.kind === "move_to") {
    return {
      ...command,
      frame: "world",
      pose: { ...command.pose, position: baseToWorld(p, base) },
    };
  }
  if (command.kind === "move_delta") {
    const d = rotateYaw(p, base.yaw);
    const ee = state?.pose?.position;
    if (ee) {
      return {
        ...command,
        kind: "move_to",
        frame: "world",
        pose: {
          ...command.pose,
          position: { x: ee.x + d.x, y: ee.y + d.y, z: ee.z + d.z },
        },
      };
    }
    return { ...command, frame: "world", pose: { ...command.pose, position: d } };
  }
  return { ...command, frame: "world" };
}
