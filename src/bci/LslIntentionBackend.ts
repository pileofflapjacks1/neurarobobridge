/**
 * LSL intention backend — consumes Lab Streaming Layer markers / decoded JSON.
 *
 * Zero native deps: provide an `LslTransport` (in-memory for tests, or a Node
 * bridge that wraps pylsl / labrecorder outlet elsewhere). Core never links
 * against LSL natives so the package stays browser-safe.
 */

import type { BciBackend, BciBackendStatus } from "./types.js";
import type { NeuralIntention, IntentionInput } from "../types/intention.js";
import { createId } from "../core/id.js";
import type { Logger } from "../core/Logger.js";
import {
  DEFAULT_LSL_MARKER_MAP,
  mapLslSampleToIntention,
  type LslMarkerMap,
} from "./lslMap.js";

/** One LSL-like sample (string marker or JSON object). */
export type LslSample = string | Record<string, unknown>;

export interface LslTransport {
  /**
   * Begin delivering samples. Return an unsubscribe / stop function.
   * Implementations may wrap pylsl, a WebSocket, or an in-memory mock.
   */
  start(onSample: (sample: LslSample, timestamp?: number) => void): () => void;
  readonly streamName?: string;
}

/** In-memory transport for tests and demos — push via `emit()`. */
export class InMemoryLslTransport implements LslTransport {
  readonly streamName: string;
  private handler: ((sample: LslSample, timestamp?: number) => void) | null =
    null;

  constructor(streamName = "NRBIntentions") {
    this.streamName = streamName;
  }

  start(
    onSample: (sample: LslSample, timestamp?: number) => void
  ): () => void {
    this.handler = onSample;
    return () => {
      this.handler = null;
    };
  }

  emit(sample: LslSample, timestamp?: number): void {
    this.handler?.(sample, timestamp);
  }

  isListening(): boolean {
    return this.handler !== null;
  }
}

export interface LslIntentionBackendConfig {
  transport?: LslTransport;
  markerMap?: LslMarkerMap;
  /** Default confidence when marker omits it. Default 0.85. */
  defaultConfidence?: number;
  /** Drop below this before SafetyEngine. Default 0. */
  minConfidence?: number;
  streamName?: string;
}

type IntentionHandler = (i: NeuralIntention) => void;

export class LslIntentionBackend implements BciBackend {
  readonly id = "lsl";
  readonly name = "LSL Intention Stream";

  private connected = false;
  private handlers = new Set<IntentionHandler>();
  private statusHandlers = new Set<(s: BciBackendStatus, m?: string) => void>();
  private stopTransport: (() => void) | null = null;
  private readonly transport: LslTransport;
  private readonly markerMap: LslMarkerMap;
  private readonly defaultConfidence: number;
  private readonly minConfidence: number;
  /** Expose in-memory transport when we created one. */
  readonly memoryTransport: InMemoryLslTransport | null;

  constructor(
    config: LslIntentionBackendConfig = {},
    private log?: Logger
  ) {
    if (config.transport) {
      this.transport = config.transport;
      this.memoryTransport =
        config.transport instanceof InMemoryLslTransport
          ? config.transport
          : null;
    } else {
      this.memoryTransport = new InMemoryLslTransport(
        config.streamName ?? "NRBIntentions"
      );
      this.transport = this.memoryTransport;
    }
    this.markerMap = config.markerMap ?? DEFAULT_LSL_MARKER_MAP;
    this.defaultConfidence = config.defaultConfidence ?? 0.85;
    this.minConfidence = config.minConfidence ?? 0;
  }

  async connect(): Promise<void> {
    this.connected = true;
    this.stopTransport = this.transport.start((sample, ts) => {
      this.onSample(sample, ts);
    });
    const name = this.transport.streamName ?? "LSL";
    this.statusHandlers.forEach((h) =>
      h("connected", `listening for markers on ${name}`)
    );
    this.log?.info(`LSL intention backend connected (${name})`);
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

  /** Push a marker string or JSON sample (also works via memoryTransport.emit). */
  pushMarker(sample: LslSample): void {
    this.onSample(sample);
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
      source: this.id,
      meta: partial.meta,
    });
  }

  dispose(): void {
    void this.disconnect();
    this.handlers.clear();
    this.statusHandlers.clear();
  }

  private onSample(sample: LslSample, timestamp?: number): void {
    if (!this.connected) return;
    const mapped = mapLslSampleToIntention(
      sample,
      this.markerMap,
      this.defaultConfidence
    );
    if (!mapped) {
      this.log?.debug("LSL sample dropped (unmapped)", sample);
      return;
    }
    if (mapped.confidence < this.minConfidence) return;
    this.emitFromInput(mapped, timestamp);
    this.statusHandlers.forEach((h) => h("streaming"));
  }

  private emitFromInput(input: IntentionInput, timestamp?: number): void {
    this.emitIntention({
      id: createId("int"),
      kind: input.kind,
      payload: input.payload,
      confidence: input.confidence,
      quality: input.quality,
      timestamp: timestamp ?? Date.now(),
      source: this.id,
      meta: {
        ...(input.meta ?? {}),
        transport: "lsl",
        streamName: this.transport.streamName,
      },
    });
  }

  private emitIntention(intention: NeuralIntention): void {
    for (const h of this.handlers) h(intention);
  }
}
