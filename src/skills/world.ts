/**
 * Lightweight world / affordance context for skill planning.
 * Sim-first: apps push known objects; no vision stack required.
 */

import type { Vec3 } from "../types/intention.js";

/** A manipulable or navigable entity in the workspace. */
export interface WorldObject {
  id: string;
  /** Semantic label (cup, door_handle, button, …). */
  label: string;
  /** Primary interaction pose / position. */
  position: Vec3;
  /** Optional size hint (meters). */
  size?: Vec3;
  /** Free-form tags: graspable, pressable, pourable, … */
  tags?: string[];
  /** Affordance hints used by skill preconditions. */
  affordances?: Array<"grasp" | "press" | "pour" | "open" | "place" | string>;
  meta?: Record<string, unknown>;
}

/** Snapshot the skill runtime can reason over. */
export interface WorldContext {
  /** Named objects in the scene. */
  objects: WorldObject[];
  /** Optional keep-out / furniture labels for narration. */
  zones?: Array<{ id: string; label?: string }>;
  /** Holding state override (else robot grippers). */
  holdingObjectId?: string | null;
  /** Opaque app state. */
  meta?: Record<string, unknown>;
}

export function emptyWorld(): WorldContext {
  return { objects: [] };
}

/** Find object by id or label (case-insensitive label match). */
export function findWorldObject(
  world: WorldContext | null | undefined,
  idOrLabel: string
): WorldObject | undefined {
  if (!world?.objects?.length) return undefined;
  const key = idOrLabel.toLowerCase();
  return (
    world.objects.find((o) => o.id === idOrLabel) ??
    world.objects.find((o) => o.label.toLowerCase() === key)
  );
}

/** Resolve a skill target position from explicit pose or world lookup. */
export function resolveTargetPosition(
  world: WorldContext | null | undefined,
  target: string | undefined,
  fallback: Vec3 | undefined,
  defaultPos: Vec3
): Vec3 {
  if (fallback) return fallback;
  if (target) {
    const obj = findWorldObject(world, target);
    if (obj) return { ...obj.position };
  }
  return defaultPos;
}

/** True if world object has an affordance (or no affordances listed). */
export function hasAffordance(
  obj: WorldObject | undefined,
  need: string
): boolean {
  if (!obj) return false;
  if (!obj.affordances?.length) return true;
  return obj.affordances.includes(need);
}
