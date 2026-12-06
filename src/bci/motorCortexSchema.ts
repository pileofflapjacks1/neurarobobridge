/**
 * Computer-side “motor cortex API” shape — research / future-facing.
 *
 * Inspired by publicly described BCI directions (shared hand-intention decoder,
 * goal/position prediction, assistive robotic-arm control) — NOT a vendor SDK
 * and NOT affiliated with Neuralink or any implant maker.
 *
 * When a vendor publishes a real computer-side intent stream, map it into
 * `MotorCortexSample` (or straight into `NeuralIntention`) via a plugin backend.
 */

import type { Vec3 } from "../types/intention.js";

/**
 * High-level decoded motor intent sample.
 * Calibrate-once / reuse-across-apps is the design target vendors describe;
 * this schema is what NeuraRoboBridge is ready to consume on the PC side.
 */
export interface MotorCortexSample {
  /** Wall-clock ms when the decoder emitted this sample. */
  timestamp?: number;
  /** Decoder confidence in [0, 1]. */
  confidence: number;
  /** Optional signal quality / SNR proxy in [0, 1]. */
  quality?: number;
  /**
   * Absolute hand / EE goal in meters (supports “teleportation”-style
   * destination prediction when a decoder provides target position).
   */
  handGoal?: Vec3;
  /** Relative hand velocity (m/s-ish scale); used when no absolute goal. */
  handVelocity?: Vec3;
  /** Discrete click / select / confirm from the decoder. */
  click?: boolean;
  /** Grasp aperture 0 = closed, 1 = open. */
  graspAperture?: number;
  /** Semantic task label when the decoder emits one. */
  task?: string;
  /** Optional object / place label. */
  target?: string;
  /** Free-form decoder metadata (channel counts, model id, …). */
  meta?: Record<string, unknown>;
}

/** Validate and normalize a loose JSON object into a MotorCortexSample. */
export function parseMotorCortexSample(raw: unknown): MotorCortexSample | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const confidence = Number(o.confidence);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    return null;
  }

  const sample: MotorCortexSample = { confidence };

  if (o.timestamp !== undefined) {
    const t = Number(o.timestamp);
    if (Number.isFinite(t)) sample.timestamp = t;
  }
  if (o.quality !== undefined) {
    const q = Number(o.quality);
    if (Number.isFinite(q)) sample.quality = clamp01(q);
  }
  const goal = asVec3(o.handGoal ?? o.goal ?? o.position);
  if (goal) sample.handGoal = goal;
  const vel = asVec3(o.handVelocity ?? o.velocity);
  if (vel) sample.handVelocity = vel;
  if (typeof o.click === "boolean") sample.click = o.click;
  if (o.graspAperture !== undefined) {
    const g = Number(o.graspAperture);
    if (Number.isFinite(g)) sample.graspAperture = clamp01(g);
  }
  if (typeof o.task === "string" && o.task) sample.task = o.task;
  if (typeof o.target === "string") sample.target = o.target;
  if (o.meta && typeof o.meta === "object") {
    sample.meta = o.meta as Record<string, unknown>;
  }

  return sample;
}

function asVec3(v: unknown): Vec3 | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const x = Number(o.x);
  const y = Number(o.y);
  const z = Number(o.z);
  if (![x, y, z].every(Number.isFinite)) return null;
  return { x, y, z };
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}
