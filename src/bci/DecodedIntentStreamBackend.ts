/**
 * Decoded intent stream backend — computer-side “motor cortex API” consumer.
 *
 * Ready for a future vendor computer-side stream that emits high-level hand /
 * arm intents (goal, velocity, click, grasp). Today: push samples via
 * `pushSample()` / `inject()` or an injectable transport. Does NOT connect to
 * any implant.
 */

import type { BciBackend, BciBackendStatus } from "./types.js";
import type { NeuralIntention, IntentionInput } from "../types/intention.js";
import { createId } from "../core/id.js";
import type { Logger } from "../core/Logger.js";
import {
  parseMotorCortexSample,
  type MotorCortexSample,
} from "./motorCortexSchema.js";
import { mapLslSampleToIntention } from "./lslMap.js";

export interface DecodedIntentTransport {
  /** Start receiving samples; return stop handle. */
  start(onSample: (sample: unknown) => void): () => void;
}

export interface DecodedIntentStreamConfig {
  /** Optional transport (WebSocket, LSL bridge, mock). */
  transport?: DecodedIntentTransport;
  /** Drop samples below this confidence. Default 0 (let SafetyEngine gate). */
  minConfidence?: number;
  /** Label written into intention.source / meta. */
  sourceLabel?: string;
}

type IntentionHandler = (i: NeuralIntention) => void;

export class DecodedIntentStreamBackend implements BciBackend {
  readonly id = "decoded-intent-stream";
  readonly name = "Decoded Intent Stream (motor-cortex shape)";

  private connected = false;
  private handlers = new Set<IntentionHandler>();
  private statusHandlers = new Set<(s: BciBackendStatus, m?: string) => void>();
  private stopTransport: (() => void) | null = null;
  private readonly minConfidence: number;
  private readonly sourceLabel: string;
  private readonly transport?: DecodedIntentTransport;

  constructor(
    config: DecodedIntentStreamConfig = {},
    private log?: Logger
  ) {
    this.minConfidence = config.minConfidence ?? 0;
    this.sourceLabel = config.sourceLabel ?? "decoded-intent-stream";
    this.transport = config.transport;
  }

  async connect(): Promise<void> {
    this.connected = true;
    if (this.transport) {
      this.stopTransport = this.transport.start((sample) => {
        this.acceptRaw(sample);
      });
    }
    this.statusHandlers.forEach((h) => h("connected", "awaiting decoded samples"));
    this.log?.info(
      "Decoded intent stream connected (computer-side only — no implant link)"
    );
  }

  async disconnect(): Promise<void> {
    this.stopTransport?.();
    this.stopTransport = null;
    this.connected = false;
    this.statusHandlers.forEach((h) => h("disconnected"));
  }

  isConnected(): boolean {
    return this.connected;
  }

  onIntention(handler: IntentionHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  onStatus(handler: (s: BciBackendStatus, m?: string) => void): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  /** Push a MotorCortexSample or IntentionInput-shaped object. */
  pushSample(sample: MotorCortexSample | IntentionInput | unknown): void {
    this.acceptRaw(sample);
  }

  inject(
    partial: Omit<NeuralIntention, "id" | "timestamp"> &
      Partial<Pick<NeuralIntention, "id" | "timestamp">>
  ): void {
    if (!this.connected) return;
    this.emitIntention({
      id: partial.id ?? createId("int"),
      kind: partial.kind,
      payload: partial.payload,
      confidence: partial.confidence,
      quality: partial.quality,
      timestamp: partial.timestamp ?? Date.now(),
      source: this.sourceLabel,
      meta: { ...(partial.meta ?? {}), via: "inject" },
    });
  }

  dispose(): void {
    void this.disconnect();
    this.handlers.clear();
    this.statusHandlers.clear();
  }

  private acceptRaw(raw: unknown): void {
    if (!this.connected) return;

    // Intention-shaped objects first (kind + confidence)
    if (raw && typeof raw === "object" && "kind" in raw) {
      const mapped = mapLslSampleToIntention(
        raw as Record<string, unknown>
      );
      if (mapped) {
        this.emitFromInput(mapped);
        return;
      }
    }

    const mc = parseMotorCortexSample(raw);
    if (mc) {
      const mapped = mapLslSampleToIntention(
        mc as unknown as Record<string, unknown>
      );
      if (mapped) this.emitFromInput(mapped);
      return;
    }

    if (typeof raw === "string") {
      const mapped = mapLslSampleToIntention(raw);
      if (mapped) this.emitFromInput(mapped);
    }
  }

  private emitFromInput(input: IntentionInput): void {
    if (input.confidence < this.minConfidence) {
      this.log?.debug("Dropping low-confidence decoded sample", input.confidence);
      return;
    }
    this.emitIntention({
      id: createId("int"),
      kind: input.kind,
      payload: input.payload,
      confidence: input.confidence,
      quality: input.quality,
      timestamp: Date.now(),
      source: this.sourceLabel,
      meta: {
        ...(input.meta ?? {}),
        schema: "motor-cortex-shaped",
        note: "Not a vendor implant connection",
      },
    });
    this.statusHandlers.forEach((h) => h("streaming"));
  }

  private emitIntention(intention: NeuralIntention): void {
    for (const h of this.handlers) h(intention);
  }
}
