import { describe, it, expect } from "vitest";
import {
  NeuraRoboBridge,
  createHumanProximityPolicy,
  runGoldenScenario,
  getGoldenScenario,
} from "../src/index.js";

describe("human proximity + latency SLO", () => {
  it("createHumanProximityPolicy hard-blocks and soft-clamps", () => {
    const policy = createHumanProximityPolicy([
      {
        id: "person",
        center: { x: 0, y: 0, z: 0 },
        radius: 0.2,
        minClearance: 0.1,
        softRadius: 0.8,
        maxSpeed: 0.3,
      },
    ]);

    const hard = policy.evaluate({
      intention: {
        id: "i1",
        kind: "move",
        confidence: 0.9,
        timestamp: Date.now(),
        payload: { target: { x: 0.05, y: 0, z: 0 } },
      },
      command: {
        id: "c1",
        kind: "move_to",
        timestamp: Date.now(),
        pose: { position: { x: 0.05, y: 0, z: 0 } },
        speed: 1,
      },
      robotState: { mode: "ready", timestamp: Date.now() },
      controlMode: "supervised",
      capabilities: null,
      activeTask: null,
      holding: false,
    });
    expect(hard.allow).toBe(false);

    const soft = policy.evaluate({
      intention: {
        id: "i2",
        kind: "move",
        confidence: 0.9,
        timestamp: Date.now(),
        payload: { target: { x: 0.5, y: 0, z: 0 } },
      },
      command: {
        id: "c2",
        kind: "move_to",
        timestamp: Date.now(),
        pose: { position: { x: 0.5, y: 0, z: 0 } },
        speed: 1,
      },
      robotState: { mode: "ready", timestamp: Date.now() },
      controlMode: "supervised",
      capabilities: null,
      activeTask: null,
      holding: false,
    });
    expect(soft.allow).toBe(true);
    expect(soft.patchCommand?.speed).toBe(0.3);
  });

  it("bridge emits latency_slo safety when budgets are tiny", async () => {
    const bridge = new NeuraRoboBridge({
      bciBackend: "manual",
      robotBackend: "null",
      logLevel: "silent",
      safety: {
        minCommandIntervalMs: 0,
        latencySlo: {
          maxGateMs: -1, // any real gateMs breaches
          emitFeedback: true,
          emitSafetyEvent: true,
        },
      },
      skills: { enabled: false },
      policies: { noFreeMoveDuringSkill: false },
    });

    const reasons: string[] = [];
    const feedback: string[] = [];
    bridge.on("safetyEvent", (e) => reasons.push(e.reason));
    bridge.on("feedback", (f) => feedback.push(f.kind));

    await bridge.connect();
    await bridge.enableControl();
    bridge.injectIntention({ kind: "home", confidence: 0.95 });
    await new Promise((r) => setTimeout(r, 30));

    expect(reasons).toContain("latency_slo");
    expect(feedback).toContain("latency");
    await bridge.disconnect();
    bridge.dispose();
  });

  it("golden scenarios for proximity and latency pass", async () => {
    const prox = getGoldenScenario("human-proximity-blocks-goal")!;
    const lat = getGoldenScenario("accepted-move-meets-latency-slo")!;
    const a = await runGoldenScenario(prox);
    const b = await runGoldenScenario(lat);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
  });
});
