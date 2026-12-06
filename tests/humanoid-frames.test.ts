import { describe, it, expect, afterEach, vi } from "vitest";
import {
  NeuraRoboBridge,
  SimulatedHumanoidBackend,
  baseToWorld,
  basePoseOf,
  resolveCommandFrame,
  worldToBase,
} from "../src/index.js";
import type { Vec3 } from "../src/types/intention.js";
import type { RobotState } from "../src/types/robot.js";
import type { SafetyEvent } from "../src/types/safety.js";

const HAND_REST: Vec3 = { x: 0.3, y: 0.2, z: 1.0 };

function dist(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function yawOf(s: RobotState): number {
  return basePoseOf(s).yaw;
}

function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return Math.abs(d);
}

function humanoidBridge(policies: NonNullable<ConstructorParameters<typeof NeuraRoboBridge>[0]>["policies"] = {}) {
  return new NeuraRoboBridge({
    bciBackend: "manual",
    robotBackend: "simulated-humanoid",
    logLevel: "silent",
    safety: {
      watchdogTimeoutMs: 0,
      minCommandIntervalMs: 0,
      confirmTasks: [],
      confirmNavigate: false,
    },
    skills: { enabled: true, defaultStepDelayMs: 0 },
    policies: { noFreeMoveDuringSkill: false, ...policies },
    simulatedHumanoid: { maxBaseSpeed: 1.2, tickHz: 50 },
  });
}

async function goTo(bridge: NeuraRoboBridge, goal: Vec3): Promise<void> {
  bridge.injectIntention({
    kind: "task",
    confidence: 0.95,
    payload: { task: "go_to", position: goal, requireConfirm: false },
  });
  await vi.waitFor(
    () => {
      expect(bridge.getActiveSkill()?.skillName).toBe("go_to");
      expect(bridge.getActiveSkill()?.status).toBe("succeeded");
    },
    { timeout: 6000, interval: 20 }
  );
}

describe("frame helpers", () => {
  it("round-trips base ↔ world with yaw", () => {
    const base = { position: { x: 1, y: 2, z: 0 }, yaw: Math.PI / 2 };
    const w = baseToWorld({ x: 0.5, y: 0, z: 0.9 }, base);
    expect(w.x).toBeCloseTo(1);
    expect(w.y).toBeCloseTo(2.5);
    expect(w.z).toBeCloseTo(0.9);
    const b = worldToBase(w, base);
    expect(b.x).toBeCloseTo(0.5);
    expect(b.y).toBeCloseTo(0);
  });

  it("resolves base-frame move_to and move_delta to world", () => {
    const state: RobotState = {
      mode: "ready",
      timestamp: 0,
      pose: { position: { x: 1, y: 1.3, z: 1 } },
      basePose: {
        position: { x: 1, y: 1, z: 0 },
        orientation: { w: Math.cos(Math.PI / 4), x: 0, y: 0, z: Math.sin(Math.PI / 4) },
      },
    };
    const to = resolveCommandFrame(
      { id: "c1", kind: "move_to", frame: "base", pose: { position: { x: 0.45, y: 0, z: 0.9 } }, timestamp: 0 },
      state
    );
    expect(to.frame).toBe("world");
    expect(to.pose!.position.x).toBeCloseTo(1);
    expect(to.pose!.position.y).toBeCloseTo(1.45);

    // Pull "toward the body" (−x in base) while facing +y means −y in world.
    const pull = resolveCommandFrame(
      { id: "c2", kind: "move_delta", frame: "base", pose: { position: { x: -0.15, y: 0, z: 0 } }, timestamp: 0 },
      state
    );
    expect(pull.kind).toBe("move_to");
    expect(pull.pose!.position.x).toBeCloseTo(1);
    expect(pull.pose!.position.y).toBeCloseTo(1.15);

    const world = { id: "c3", kind: "move_to" as const, pose: { position: { x: 9, y: 9, z: 9 } }, timestamp: 0 };
    expect(resolveCommandFrame(world, state)).toBe(world);
  });
});

describe("SimulatedHumanoidBackend frames", () => {
  let robot: SimulatedHumanoidBackend;

  afterEach(() => {
    robot?.dispose();
  });

  it("turns toward the goal when navigate has no yaw", async () => {
    robot = new SimulatedHumanoidBackend({ maxBaseSpeed: 1.2, tickHz: 50 });
    await robot.connect();
    expect(yawOf(robot.getState())).toBeCloseTo(0);

    // Goal behind the robot: it should end up facing −x, not still +x.
    const goal = { x: -1, y: 0, z: 0 };
    const yaws: number[] = [];
    const off = robot.onState((s) => yaws.push(yawOf(s)));
    await robot.execute({ id: "n1", kind: "navigate", goal, timestamp: Date.now() });
    off();

    const s = robot.getState();
    expect(dist(s.basePose!.position, goal)).toBeLessThan(0.03);
    expect(angleDiff(yawOf(s), Math.PI)).toBeLessThan(0.03);
    // Heading changed during the walk, not only at the end.
    expect(yaws.some((y) => angleDiff(y, 0) > 0.3 && angleDiff(y, Math.PI) > 0.3)).toBe(true);
  });

  it("keeps an explicit navigate yaw", async () => {
    robot = new SimulatedHumanoidBackend({ maxBaseSpeed: 1.2, tickHz: 50 });
    await robot.connect();
    await robot.execute({
      id: "n1",
      kind: "navigate",
      goal: { x: 0, y: 0.5, z: 0 },
      yaw: 0,
      timestamp: Date.now(),
    });
    expect(angleDiff(yawOf(robot.getState()), 0)).toBeLessThan(0.03);
  });

  it("carries the hand with the base when it walks and turns", async () => {
    robot = new SimulatedHumanoidBackend({ maxBaseSpeed: 1.2, tickHz: 50 });
    await robot.connect();
    const goal = { x: 0, y: 1, z: 0 };
    await robot.execute({ id: "n1", kind: "navigate", goal, timestamp: Date.now() });
    const s = robot.getState();
    const base = basePoseOf(s);
    expect(angleDiff(base.yaw, Math.PI / 2)).toBeLessThan(0.03);
    const expected = baseToWorld(HAND_REST, base);
    expect(dist(s.pose!.position, expected)).toBeLessThan(0.02);
  });
});

describe("Humanoid skills use world-frame hand goals", () => {
  let bridge: NeuraRoboBridge;

  afterEach(() => {
    bridge?.dispose();
  });

  it("hand follows the base after go_to", async () => {
    bridge = humanoidBridge();
    await bridge.connect();
    await bridge.enableControl();

    const goal = { x: 1, y: 0.5, z: 0 };
    await goTo(bridge, goal);

    const s = bridge.getRobotBackend().getState();
    const base = basePoseOf(s);
    expect(dist(base.position, goal)).toBeLessThan(0.03);
    expect(angleDiff(base.yaw, Math.atan2(0.5, 1))).toBeLessThan(0.05);
    expect(dist(s.pose!.position, baseToWorld(HAND_REST, base))).toBeLessThan(0.03);
  });

  it("checks a body-relative hand target against world keep-out zones after walking", async () => {
    // After walking to (0, 1) facing +y, hand_over's default present pose
    // (0.35 forward, 0.55 up) lands at world (0, 1.35, 0.55) — inside this zone.
    const zone = {
      id: "shelf",
      min: { x: -0.2, y: 1.2, z: 0 },
      max: { x: 0.2, y: 1.6, z: 0.8 },
    };
    bridge = humanoidBridge({ keepOutZones: [zone] });
    const events: SafetyEvent[] = [];
    bridge.on("safetyEvent", (e) => events.push(e));
    await bridge.connect();
    await bridge.enableControl();

    await goTo(bridge, { x: 0, y: 1, z: 0 });

    bridge.injectIntention({
      kind: "task",
      confidence: 0.95,
      payload: { task: "hand_over", requireConfirm: false },
    });
    await vi.waitFor(
      () => {
        expect(bridge.getActiveSkill()?.skillName).toBe("hand_over");
        expect(["needs_help", "failed"]).toContain(bridge.getActiveSkill()?.status);
      },
      { timeout: 4000, interval: 20 }
    );

    const blocked = events.find(
      (e) => e.reason === "policy_violation" && e.message.includes("shelf")
    );
    expect(blocked).toBeDefined();
    const hand = bridge.getRobotBackend().getState().pose!.position;
    const inZone =
      hand.x >= zone.min.x && hand.x <= zone.max.x &&
      hand.y >= zone.min.y && hand.y <= zone.max.y &&
      hand.z >= zone.min.z && hand.z <= zone.max.z;
    expect(inZone).toBe(false);
  });

  it("allows the same body-relative target before walking (zone is world-fixed)", async () => {
    bridge = humanoidBridge({
      keepOutZones: [{ id: "shelf", min: { x: -0.2, y: 1.2, z: 0 }, max: { x: 0.2, y: 1.6, z: 0.8 } }],
    });
    await bridge.connect();
    await bridge.enableControl();

    bridge.injectIntention({
      kind: "task",
      confidence: 0.95,
      payload: { task: "hand_over", requireConfirm: false },
    });
    await vi.waitFor(
      () => {
        expect(bridge.getActiveSkill()?.status).toBe("succeeded");
      },
      { timeout: 4000, interval: 20 }
    );
    const hand = bridge.getRobotBackend().getState().pose!.position;
    expect(dist(hand, { x: 0.35, y: 0, z: 0.55 })).toBeLessThan(0.03);
  });

  it("checks a body-relative hand target against human proximity after walking", async () => {
    bridge = humanoidBridge({
      humanProximity: [
        { id: "caregiver", center: { x: 0, y: 1.4, z: 0.55 }, radius: 0.2, minClearance: 0.1 },
      ],
    });
    const events: SafetyEvent[] = [];
    bridge.on("safetyEvent", (e) => events.push(e));
    await bridge.connect();
    await bridge.enableControl();

    await goTo(bridge, { x: 0, y: 1, z: 0 });

    bridge.injectIntention({
      kind: "task",
      confidence: 0.95,
      payload: { task: "hand_over", requireConfirm: false },
    });
    await vi.waitFor(
      () => {
        expect(bridge.getActiveSkill()?.skillName).toBe("hand_over");
        expect(["needs_help", "failed"]).toContain(bridge.getActiveSkill()?.status);
      },
      { timeout: 4000, interval: 20 }
    );
    expect(
      events.some((e) => e.reason === "policy_violation" && e.message.includes("caregiver"))
    ).toBe(true);
  });
});
