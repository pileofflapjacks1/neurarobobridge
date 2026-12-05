import { describe, it, expect, beforeEach } from "vitest";
import {
  NeuraRoboBridge,
  LslIntentionBackend,
  InMemoryLslTransport,
  DecodedIntentStreamBackend,
  mapLslSampleToIntention,
  parseMotorCortexSample,
  registerBuiltinSkills,
  clearSkills,
} from "../src/index.js";

describe("LSL + decoded intent stream", () => {
  beforeEach(() => {
    clearSkills();
    registerBuiltinSkills();
  });

  it("maps MI markers to relative moves", () => {
    const left = mapLslSampleToIntention("MI_LEFT");
    expect(left?.kind).toBe("move");
    expect(left?.payload).toMatchObject({ relative: true });

    const withConf = mapLslSampleToIntention("GRASP:0.95");
    expect(withConf?.kind).toBe("grasp");
    expect(withConf?.confidence).toBe(0.95);
  });

  it("parses motor-cortex goal samples", () => {
    const sample = parseMotorCortexSample({
      confidence: 0.91,
      handGoal: { x: 0.3, y: 0.1, z: 0.4 },
      quality: 0.8,
    });
    expect(sample?.handGoal?.x).toBe(0.3);

    const mapped = mapLslSampleToIntention(sample as unknown as Record<string, unknown>);
    expect(mapped?.kind).toBe("move");
    expect(mapped?.meta).toMatchObject({ goalMode: "absolute" });
  });

  it("LSL backend emits intentions into the safety pipeline", async () => {
    const transport = new InMemoryLslTransport("test");
    const bci = new LslIntentionBackend({ transport });
    const bridge = new NeuraRoboBridge({
      bciBackend: "lsl",
      robotBackend: "null",
      backends: { bci },
      logLevel: "silent",
      safety: { minCommandIntervalMs: 0, minConfidence: 0.5 },
      skills: { enabled: false },
      recording: true,
    });

    const seen: string[] = [];
    bridge.on("intention", (i) => seen.push(i.kind));

    await bridge.connect();
    await bridge.enableControl("supervised");
    transport.emit("HOME");
    transport.emit("STOP");

    expect(seen).toEqual(["home", "stop"]);
    await bridge.disconnect();
    bridge.dispose();
  });

  it("decoded-intent-stream accepts motor-cortex and intention JSON", async () => {
    const bci = new DecodedIntentStreamBackend();
    const bridge = new NeuraRoboBridge({
      backends: { bci },
      robotBackend: "null",
      logLevel: "silent",
      safety: { minCommandIntervalMs: 0 },
      skills: { enabled: false },
    });

    const kinds: string[] = [];
    bridge.on("intention", (i) => kinds.push(i.kind));

    await bridge.connect();
    await bridge.enableControl();
    bci.pushSample({ confidence: 0.9, click: true });
    bci.pushSample({ kind: "stop", confidence: 0.99 });
    bci.pushSample({
      confidence: 0.88,
      handVelocity: { x: 1, y: 0, z: 0 },
    });

    expect(kinds).toContain("confirm");
    expect(kinds).toContain("stop");
    expect(kinds).toContain("move");
    await bridge.disconnect();
    bridge.dispose();
  });
});
