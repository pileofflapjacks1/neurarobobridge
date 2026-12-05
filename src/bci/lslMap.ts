/**
 * Map Lab Streaming Layer (LSL) markers / samples → NeuralIntention inputs.
 *
 * Research stacks (OpenBCI → BrainFlow → LSL → OpenViBE / custom decoder)
 * commonly emit string markers or small JSON blobs. We never decode raw EEG
 * here — only high-level markers / already-decoded intents.
 */

import type { IntentionInput } from "../types/intention.js";
import { parseMotorCortexSample } from "./motorCortexSchema.js";

export interface LslMarkerMap {
  /** Marker string → intention template (confidence filled by backend). */
  [marker: string]: IntentionInput | ((marker: string, value?: number) => IntentionInput | null);
}

/** Default motor-imagery / assistive-control markers used in lab demos. */
export const DEFAULT_LSL_MARKER_MAP: LslMarkerMap = {
  MI_LEFT: { kind: "move", confidence: 0.8, payload: { target: { x: -0.05, y: 0, z: 0 }, relative: true } },
  MI_RIGHT: { kind: "move", confidence: 0.8, payload: { target: { x: 0.05, y: 0, z: 0 }, relative: true } },
  MI_FORWARD: { kind: "move", confidence: 0.8, payload: { target: { x: 0, y: 0.05, z: 0 }, relative: true } },
  MI_BACK: { kind: "move", confidence: 0.8, payload: { target: { x: 0, y: -0.05, z: 0 }, relative: true } },
  GRASP: { kind: "grasp", confidence: 0.85, payload: { force: 0.7 } },
  RELEASE: { kind: "release", confidence: 0.85 },
  STOP: { kind: "stop", confidence: 0.99 },
  HOME: { kind: "home", confidence: 0.9 },
  CONFIRM: { kind: "confirm", confidence: 0.9 },
  CANCEL: { kind: "cancel", confidence: 0.9 },
  CLICK: { kind: "confirm", confidence: 0.9 },
  PICK: {
    kind: "task",
    confidence: 0.88,
    payload: { task: "pick_object" },
  },
  PLACE: {
    kind: "task",
    confidence: 0.88,
    payload: { task: "place_object" },
  },
  GO_TO: {
    kind: "task",
    confidence: 0.88,
    payload: { task: "go_to" },
  },
};

/**
 * Parse an LSL sample into an IntentionInput.
 * Accepts: plain marker strings, "MARKER:0.91", or JSON (MotorCortex / intention).
 */
export function mapLslSampleToIntention(
  sample: string | Record<string, unknown>,
  markerMap: LslMarkerMap = DEFAULT_LSL_MARKER_MAP,
  defaultConfidence = 0.85
): IntentionInput | null {
  if (typeof sample === "object" && sample !== null) {
    return mapObjectSample(sample, defaultConfidence);
  }

  const text = String(sample).trim();
  if (!text) return null;

  // JSON blob
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === "object") {
        return mapObjectSample(parsed as Record<string, unknown>, defaultConfidence);
      }
    } catch {
      return null;
    }
  }

  // MARKER or MARKER:confidence
  const parts = text.split(":");
  const rawMarker = parts[0] ?? "";
  const rawConf = parts[1];
  const marker = rawMarker.trim().toUpperCase();
  const mapped = markerMap[marker] ?? markerMap[rawMarker.trim()];
  if (!mapped) return null;

  let conf = defaultConfidence;
  if (rawConf !== undefined) {
    const c = Number(rawConf);
    if (Number.isFinite(c)) conf = Math.min(1, Math.max(0, c));
  }

  if (typeof mapped === "function") {
    return mapped(marker, conf);
  }

  return {
    ...mapped,
    // Colon suffix overrides the marker map default when present
    confidence: rawConf !== undefined ? conf : (mapped.confidence ?? conf),
    meta: {
      ...(mapped.meta ?? {}),
      lslMarker: marker,
    },
  };
}

function mapObjectSample(
  o: Record<string, unknown>,
  defaultConfidence: number
): IntentionInput | null {
  // Already an intention-shaped object
  if (typeof o.kind === "string" && o.confidence !== undefined) {
    return {
      kind: o.kind as IntentionInput["kind"],
      confidence: Number(o.confidence),
      quality: o.quality !== undefined ? Number(o.quality) : undefined,
      payload: o.payload as IntentionInput["payload"],
      meta: (o.meta as Record<string, unknown>) ?? { sourceFormat: "lsl-json" },
    };
  }

  const mc = parseMotorCortexSample(o);
  if (!mc) return null;

  // Prefer explicit task
  if (mc.task) {
    return {
      kind: "task",
      confidence: mc.confidence || defaultConfidence,
      quality: mc.quality,
      payload: {
        task: mc.task,
        target: mc.target,
        position: mc.handGoal,
      },
      meta: { ...(mc.meta ?? {}), sourceFormat: "motor-cortex" },
    };
  }

  if (mc.click) {
    return {
      kind: "confirm",
      confidence: mc.confidence || defaultConfidence,
      quality: mc.quality,
      meta: { ...(mc.meta ?? {}), sourceFormat: "motor-cortex" },
    };
  }

  if (mc.graspAperture !== undefined) {
    if (mc.graspAperture < 0.35) {
      return {
        kind: "grasp",
        confidence: mc.confidence || defaultConfidence,
        quality: mc.quality,
        payload: { force: 1 - mc.graspAperture },
        meta: { ...(mc.meta ?? {}), sourceFormat: "motor-cortex" },
      };
    }
    if (mc.graspAperture > 0.65) {
      return {
        kind: "release",
        confidence: mc.confidence || defaultConfidence,
        quality: mc.quality,
        meta: { ...(mc.meta ?? {}), sourceFormat: "motor-cortex" },
      };
    }
  }

  if (mc.handGoal) {
    return {
      kind: "move",
      confidence: mc.confidence || defaultConfidence,
      quality: mc.quality,
      payload: { target: mc.handGoal, relative: false },
      meta: {
        ...(mc.meta ?? {}),
        sourceFormat: "motor-cortex",
        goalMode: "absolute",
      },
    };
  }

  if (mc.handVelocity) {
    // Scale velocity into a small relative delta for one tick
    const scale = 0.05;
    return {
      kind: "move",
      confidence: mc.confidence || defaultConfidence,
      quality: mc.quality,
      payload: {
        target: {
          x: mc.handVelocity.x * scale,
          y: mc.handVelocity.y * scale,
          z: mc.handVelocity.z * scale,
        },
        relative: true,
      },
      meta: {
        ...(mc.meta ?? {}),
        sourceFormat: "motor-cortex",
        goalMode: "velocity",
      },
    };
  }

  return null;
}
