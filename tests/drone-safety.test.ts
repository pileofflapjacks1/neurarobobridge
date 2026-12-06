/**
 * Drone safety envelope: policy units + full bridge integration
 * (confirm-to-take-off, geofence, altitude, 3D airspace, speed cap,
 * e-stop / watchdog / battery landings).
 */
import { describe, it, expect, afterEach } from "vitest";
import { NeuraRoboBridge } from "../src/core/NeuraRoboBridge.js";
import { SimulatedDroneBackend } from "../src/robot/SimulatedDroneBackend.js";
import {
  createDroneFlightStatePolicy,
  createDroneAltitudePolicy,
  createDroneGeofencePolicy,
  createDroneAirspacePolicy,
  createDroneSpeedCapPolicy,
  createDronePolicies,
  segmentIntersectsBox,
  segmentPointDistance,
} from "../src/policy/dronePolicies.js";
import type { PolicyContext } from "../src/policy/types.js";
import type { DroneTelemetry } from "../src/robot/drone.js";
import type { RobotCommand, RobotState } from "../src/types/robot.js";
import type { Vec3 } from "../src/types/intention.js";
import type { NeuraRoboBridgeConfig } from "../src/types/config.js";
import { droneCapabilities } from "../src/types/capabilities.js";

// ─── Policy unit tests ─────────────────────────────────────

function telemetry(p: Partial<DroneTelemetry> = {}): DroneTelemetry {
  const position = p.position ?? { x: 0, y: 0, z: 2 };
  return {
    flightState: "flying",
    armed: true,
    battery: 80,
    altitude: position.z,
    position,
    velocity: { x: 0, y: 0, z: 0 },
    yaw: 0,
    home: { x: 0, y: 0, z: 0 },
    failsafe: null,
    target: null,
    lowBattery: false,
    takeoffAltitude: 1.5,
    ...p,
  };
}

function ctx(command: Partial<RobotCommand>, t: DroneTelemetry | null = telemetry()): PolicyContext {
  const robotState: RobotState = {
    mode: "ready",
    pose: t ? { position: t.position } : undefined,
    timestamp: Date.now(),
    meta: t ? { drone: t } : undefined,
  };
  return {
    intention: { id: "i", kind: "move", confidence: 1, timestamp: Date.now() },
    command: { id: "c", timestamp: Date.now(), kind: "move_to", ...command } as RobotCommand,
    robotState,
    controlMode: "supervised",
    capabilities: droneCapabilities("simulated-drone", { maxBaseSpeedMs: 3 }),
    activeTask: null,
    holding: false,
  };
}
const moveTo = (position: Vec3): Partial<RobotCommand> => ({ kind: "move_to", pose: { position } });
const custom = (command: string, params?: Record<string, unknown>): Partial<RobotCommand> => ({
  kind: "custom",
  custom: { command, params },
});

describe("drone policies", () => {
  it("pass through robots without drone telemetry", () => {
    for (const p of createDronePolicies()) {
      expect(p.evaluate(ctx(moveTo({ x: 99, y: 99, z: 99 }), null)).allow).toBe(true);
    }
  });

  it("flight state: arm / take-off / fly / disarm sequencing", () => {
    const p = createDroneFlightStatePolicy();
    const landed = telemetry({ flightState: "landed", armed: false, position: { x: 0, y: 0, z: 0 } });
    expect(p.evaluate(ctx(custom("take_off"), landed)).allow).toBe(false);
    expect(p.evaluate(ctx(custom("arm"), landed)).allow).toBe(true);
    expect(p.evaluate(ctx(custom("take_off"), { ...landed, armed: true })).allow).toBe(true);
    expect(p.evaluate(ctx(moveTo({ x: 1, y: 0, z: 1 }), landed)).allow).toBe(false);
    expect(p.evaluate(ctx(custom("land"), landed)).allow).toBe(false);
    expect(p.evaluate(ctx(custom("disarm"))).allow).toBe(false); // flying
    expect(p.evaluate(ctx(moveTo({ x: 1, y: 0, z: 2 }))).allow).toBe(true);
    // task form is gated the same way
    expect(
      p.evaluate(ctx({ kind: "execute_task", task: { name: "take_off" } }, landed)).allow
    ).toBe(false);
  });

  it("flight state: low battery allows only return home / land; fail-safe blocks all but stop", () => {
    const p = createDroneFlightStatePolicy({ lowBatteryPercent: 25 });
    const low = telemetry({ battery: 20 });
    expect(p.evaluate(ctx(moveTo({ x: 2, y: 0, z: 2 }), low)).allow).toBe(false);
    expect(p.evaluate(ctx({ kind: "home" }, low)).allow).toBe(true);
    expect(p.evaluate(ctx(custom("land"), low)).allow).toBe(true);
    const landedLow = telemetry({ flightState: "landed", battery: 20, position: { x: 0, y: 0, z: 0 } });
    expect(p.evaluate(ctx(custom("arm"), landedLow)).allow).toBe(false);

    const fs = telemetry({ failsafe: "estop" });
    expect(p.evaluate(ctx(custom("land"), fs)).allow).toBe(false);
    expect(p.evaluate(ctx({ kind: "stop" }, fs)).allow).toBe(true);
  });

  it("altitude floor and ceiling (take-off included, landing exempt)", () => {
    const p = createDroneAltitudePolicy({ minAltitude: 0.5, maxAltitude: 4 });
    expect(p.evaluate(ctx(moveTo({ x: 0, y: 0, z: 4.5 }))).allow).toBe(false);
    expect(p.evaluate(ctx(moveTo({ x: 0, y: 0, z: 0.2 }))).allow).toBe(false);
    expect(p.evaluate(ctx(moveTo({ x: 0, y: 0, z: 3.9 }))).allow).toBe(true);
    expect(p.evaluate(ctx(custom("take_off", { altitude: 10 }))).allow).toBe(false);
    expect(p.evaluate(ctx(custom("land"))).allow).toBe(true);
    // navigate z = 0 holds the current altitude, so it is not "below the floor"
    expect(p.evaluate(ctx({ kind: "navigate", goal: { x: 1, y: 1, z: 0 } })).allow).toBe(true);
  });

  it("3D geofence", () => {
    const p = createDroneGeofencePolicy({ id: "yard", min: { x: -2, y: -2, z: 0 }, max: { x: 2, y: 2, z: 3 } });
    expect(p.evaluate(ctx(moveTo({ x: 1, y: 1, z: 2 }))).allow).toBe(true);
    const r = p.evaluate(ctx(moveTo({ x: 3, y: 0, z: 2 })));
    expect(r.allow).toBe(false);
    expect(r.message).toMatch(/geofence "yard"/);
    expect(p.evaluate(ctx(moveTo({ x: 1, y: 1, z: 3.5 }))).allow).toBe(false);
  });

  it("3D airspace checks the whole path through keep-out boxes", () => {
    const box = { id: "tree", min: { x: 1, y: -0.5, z: 0 }, max: { x: 2, y: 0.5, z: 3 } };
    const p = createDroneAirspacePolicy([box], []);
    // Both ends outside the box, path crosses it → reject.
    expect(p.evaluate(ctx(moveTo({ x: 3, y: 0, z: 2 }))).allow).toBe(false);
    // Fly over it.
    expect(
      p.evaluate(ctx(moveTo({ x: 3, y: 0, z: 3.5 }), telemetry({ position: { x: 0, y: 0, z: 3.5 } }))).allow
    ).toBe(true);
    // Fly beside it.
    expect(p.evaluate(ctx(moveTo({ x: 3, y: 1, z: 2 }), telemetry({ position: { x: 0, y: 1, z: 2 } }))).allow).toBe(true);
  });

  it("3D airspace keeps flight paths clear of people with extra drone clearance", () => {
    const person = { id: "person", center: { x: 2, y: 0, z: 1 }, radius: 0.3, minClearance: 0.15 };
    const p = createDroneAirspacePolicy([], [person], { humanClearance: 1 });
    // Passing 0.8 m above the person's center: inside 0.3 + 1.0.
    expect(p.evaluate(ctx(moveTo({ x: 4, y: 0, z: 1.8 }), telemetry({ position: { x: 0, y: 0, z: 1.8 } }))).allow).toBe(false);
    // Passing 2 m to the side is fine.
    expect(p.evaluate(ctx(moveTo({ x: 4, y: 2, z: 1 }), telemetry({ position: { x: 0, y: 2, z: 1 } }))).allow).toBe(true);
  });

  it("speed cap scales command speed to the m/s limit", () => {
    const p = createDroneSpeedCapPolicy({ maxSpeedMs: 1.5 });
    const r = p.evaluate(ctx(moveTo({ x: 1, y: 0, z: 2 })));
    expect(r.allow).toBe(true);
    expect(r.patchCommand?.speed).toBeCloseTo(0.5, 3); // 1.5 / 3 m/s
    expect(p.evaluate(ctx({ ...moveTo({ x: 1, y: 0, z: 2 }), speed: 0.2 })).patchCommand).toBeUndefined();
  });

  it("geometry helpers", () => {
    const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
    expect(segmentIntersectsBox({ x: -1, y: 0.5, z: 0.5 }, { x: 2, y: 0.5, z: 0.5 }, box)).toBe(true);
    expect(segmentIntersectsBox({ x: -1, y: 2, z: 0.5 }, { x: 2, y: 2, z: 0.5 }, box)).toBe(false);
    expect(segmentIntersectsBox({ x: -1, y: 0.5, z: 0.5 }, { x: -0.5, y: 0.5, z: 0.5 }, box)).toBe(false);
    expect(segmentPointDistance({ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, { x: 1, y: 1, z: 0 })).toBeCloseTo(1);
    expect(segmentPointDistance({ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, { x: 3, y: 0, z: 0 })).toBeCloseTo(1);
  });
});

// ─── Bridge integration ────────────────────────────────────

const FAST: NeuraRoboBridgeConfig = {
  bciBackend: "manual",
  robotBackend: "simulated-drone",
  logLevel: "silent",
  safety: { minCommandIntervalMs: 0, watchdogTimeoutMs: 0, maxIntentionAgeMs: 60_000, maxTaskAgeMs: 60_000 },
  simulatedDrone: {
    tickHz: 100,
    maxSpeedMs: 4,
    maxClimbMs: 4,
    landingSpeedMs: 3,
    maxAccelMs2: 40,
    failsafeHoverMs: 50,
  },
  skills: { defaultStepDelayMs: 0 },
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 4000): Promise<void> {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error("timed out waiting");
    await sleep(10);
  }
}

let bridges: NeuraRoboBridge[] = [];
afterEach(() => {
  for (const b of bridges) b.dispose();
  bridges = [];
});

async function bridgeWith(extra: Partial<NeuraRoboBridgeConfig> = {}) {
  const bridge = new NeuraRoboBridge({
    ...FAST,
    ...extra,
    safety: { ...FAST.safety, ...extra.safety },
    simulatedDrone: { ...FAST.simulatedDrone, ...extra.simulatedDrone },
  });
  bridges.push(bridge);
  await bridge.connect();
  await bridge.enableControl();
  const drone = bridge.getRobotBackend() as SimulatedDroneBackend;
  const rejected: string[] = [];
  bridge.on("intentionRejected", (_i, reason) => rejected.push(reason));
  return { bridge, drone, rejected };
}

async function airborne(extra: Partial<NeuraRoboBridgeConfig> = {}) {
  const h = await bridgeWith(extra);
  // Keep the BCI "alive" while climbing so a short watchdog does not fire yet.
  const beat = setInterval(() => h.bridge.heartbeat(), 20);
  try {
    h.bridge.injectIntention({ kind: "custom", confidence: 0.95, payload: { command: "arm" } });
    await until(() => h.drone.getTelemetry().armed);
    h.bridge.injectIntention({ kind: "task", confidence: 0.95, payload: { task: "take_off", params: { altitude: 2 } } });
    h.bridge.injectIntention({ kind: "confirm", confidence: 0.95 });
    await until(() => h.drone.getTelemetry().flightState === "flying");
  } finally {
    clearInterval(beat);
  }
  return h;
}

describe("drone through NeuraRoboBridge", () => {
  it("registers the simulated-drone backend with aerial capabilities", async () => {
    const { bridge } = await bridgeWith();
    const caps = bridge.getCapabilities();
    expect(caps?.class).toBe("aerial");
    expect(bridge.listPolicies().map((p) => p.id)).toEqual(
      expect.arrayContaining(["drone_flight_state", "drone_altitude", "drone_geofence", "drone_airspace", "drone_speed_cap"])
    );
  });

  it("take-off needs confirmation (task and custom forms)", async () => {
    const { bridge, drone } = await bridgeWith();
    bridge.injectIntention({ kind: "custom", confidence: 0.95, payload: { command: "arm" } });
    await until(() => drone.getTelemetry().armed);

    bridge.injectIntention({ kind: "custom", confidence: 0.95, payload: { command: "take_off" } });
    bridge.injectIntention({ kind: "task", confidence: 0.95, payload: { task: "take_off" } });
    await sleep(80);
    expect(bridge.getPendingConfirmations().length).toBe(2);
    expect(drone.getTelemetry().flightState).toBe("landed");

    bridge.injectIntention({ kind: "confirm", confidence: 0.95 });
    await until(() => drone.getTelemetry().flightState === "flying");
    expect(drone.getTelemetry().altitude).toBeCloseTo(1.5, 1);
  });

  it("rejects take-off before arming, and grasp on a drone", async () => {
    const { bridge, drone, rejected } = await bridgeWith();
    bridge.injectIntention({ kind: "task", confidence: 0.95, payload: { task: "take_off" } });
    bridge.injectIntention({ kind: "confirm", confidence: 0.95 });
    bridge.injectIntention({ kind: "grasp", confidence: 0.95 });
    await sleep(80);
    expect(drone.getTelemetry().flightState).toBe("landed");
    expect(rejected.some((r) => /Arm the drone/.test(r))).toBe(true);
    expect(rejected.some((r) => /does not support/.test(r))).toBe(true);
  });

  it("flies a waypoint, then rejects ceiling, floor, geofence and keep-out goals", async () => {
    const { bridge, drone, rejected } = await airborne({
      policies: {
        keepOutZones: [{ id: "shed", min: { x: 1, y: -0.5, z: 0 }, max: { x: 1.5, y: 0.5, z: 3 } }],
        drone: { maxAltitude: 3, minAltitude: 0.5, geofence: { id: "yard", min: { x: -3, y: -3, z: 0 }, max: { x: 3, y: 3, z: 3 } } },
      },
    });
    bridge.injectIntention({ kind: "move", confidence: 0.95, payload: { target: { x: 0, y: 1, z: 2.5 } } });
    await until(() => Math.abs(drone.getTelemetry().position.y - 1) < 0.05 && drone.getTelemetry().target === null);
    expect(drone.getTelemetry().altitude).toBeCloseTo(2.5, 1);

    const before = drone.getTelemetry().position;
    for (const target of [
      { x: 0, y: 1, z: 3.5 }, // ceiling
      { x: 0, y: 1, z: 0.2 }, // floor
      { x: 4, y: 1, z: 2 }, // geofence
      { x: 2.5, y: 0, z: 2 }, // path crosses the shed
    ]) {
      bridge.injectIntention({ kind: "move", confidence: 0.95, payload: { target } });
    }
    bridge.injectIntention({ kind: "move", confidence: 0.95, payload: { target: { x: 0, y: 1, z: 2.5 } } });
    await sleep(100);
    expect(rejected.join("\n")).toMatch(/ceiling/);
    expect(rejected.join("\n")).toMatch(/floor/);
    expect(rejected.join("\n")).toMatch(/geofence "yard"/);
    // the first rejection order differs; the shed path is from (0,1,2.5) → (2.5,0,2)
    expect(rejected.join("\n")).toMatch(/keep-out zone "shed"/);
    const after = drone.getTelemetry().position;
    expect(after.x).toBeCloseTo(before.x, 1);
    expect(after.z).toBeCloseTo(before.z, 1);
  });

  it("caps speed from the drone envelope", async () => {
    const { bridge } = await airborne({ policies: { drone: { maxSpeedMs: 1 } } });
    const speeds: number[] = [];
    bridge.on("command", (c) => {
      if (c.kind === "move_to") speeds.push(c.speed ?? 1);
    });
    bridge.injectIntention({ kind: "move", confidence: 0.95, payload: { target: { x: 1, y: 0, z: 2 }, speed: 1 } });
    await sleep(30);
    expect(speeds[0]).toBeCloseTo(0.25, 3); // 1 m/s of 4 m/s
  });

  it("e-stop in flight lands the drone instead of cutting motors", async () => {
    const { bridge, drone } = await airborne();
    let minVz = 0;
    bridge.on("robotState", (s) => {
      const v = (s.meta?.drone as DroneTelemetry | undefined)?.velocity.z ?? 0;
      minVz = Math.min(minVz, v);
    });
    bridge.emergencyStop("test");
    expect(drone.getTelemetry().failsafe).toBe("estop");
    expect(drone.getTelemetry().altitude).toBeGreaterThan(1.5);
    await until(() => drone.getTelemetry().flightState === "landed");
    expect(drone.getTelemetry().armed).toBe(false);
    expect(minVz).toBeGreaterThanOrEqual(-3.0001); // landing rate, not a fall
    expect(bridge.isEmergencyStopActive()).toBe(true);
  });

  it("watchdog timeout in flight hovers, then lands", async () => {
    const { drone, bridge } = await airborne({ safety: { watchdogTimeoutMs: 150, watchdogPollMs: 20 } });
    expect(drone.getTelemetry().flightState).toBe("flying");
    const statuses: string[] = [];
    bridge.on("status", (e) => statuses.push(e.status));
    await until(() => drone.getTelemetry().failsafe === "watchdog", 2000);
    expect(drone.getTelemetry().altitude).toBeGreaterThan(1.5); // hovering, not dropping
    await until(() => drone.getTelemetry().flightState === "landed");
    expect(statuses).toContain("watchdog_timeout");
    expect(bridge.isControlEnabled()).toBe(false);
  });

  it("low battery blocks outbound flight but allows return home", async () => {
    const { bridge, drone, rejected } = await airborne();
    drone.setBattery(20);
    bridge.injectIntention({ kind: "move", confidence: 0.95, payload: { target: { x: 2, y: 0, z: 2 } } });
    await sleep(40);
    expect(rejected.some((r) => /Low battery/.test(r))).toBe(true);

    bridge.injectIntention({ kind: "task", confidence: 0.95, payload: { task: "return_home" } });
    await until(() => drone.getTelemetry().flightState === "landed");
    expect(drone.getTelemetry().failsafe).toBeNull();
    expect(drone.getTelemetry().position.x).toBeCloseTo(0, 1);
  }, 15_000);

  it("critical battery in the air hovers, then lands", async () => {
    const { drone } = await airborne();
    drone.setBattery(5);
    expect(drone.getTelemetry().failsafe).toBe("low_battery");
    await until(() => drone.getTelemetry().flightState === "landed");
    expect(drone.getTelemetry().armed).toBe(false);
  }, 15_000);

  it("drone skills: go_to waypoint (confirmed), hover, land", async () => {
    const { bridge, drone } = await airborne();
    const done: string[] = [];
    bridge.on("skill", (s) => {
      if (s.status === "succeeded") done.push(s.skillName);
    });
    bridge.injectIntention({ kind: "task", confidence: 0.95, payload: { task: "go_to", position: { x: 1, y: -1, z: 0 } } });
    bridge.injectIntention({ kind: "confirm", confidence: 0.95 });
    await until(() => done.includes("go_to"));
    expect(drone.getTelemetry().position.x).toBeCloseTo(1, 1);
    expect(drone.getTelemetry().altitude).toBeCloseTo(2, 1);

    bridge.injectIntention({ kind: "task", confidence: 0.95, payload: { task: "hover", params: { durationMs: 50 } } });
    await until(() => done.includes("hover"));
    bridge.injectIntention({ kind: "task", confidence: 0.95, payload: { task: "land" } });
    await until(() => done.includes("land"));
    expect(drone.getTelemetry().flightState).toBe("landed");
  }, 15_000);

  it("drone skills refuse to run on a non-drone robot", async () => {
    const bridge = new NeuraRoboBridge({ ...FAST, robotBackend: "simulated-humanoid", simulatedDrone: undefined });
    bridges.push(bridge);
    await bridge.connect();
    await bridge.enableControl();
    const statuses: string[] = [];
    bridge.on("skill", (s) => statuses.push(s.status));
    const rejected: string[] = [];
    bridge.on("intentionRejected", (_i, r) => rejected.push(r));
    bridge.injectIntention({ kind: "task", confidence: 0.95, payload: { task: "land" } });
    await sleep(60);
    expect(statuses.includes("succeeded")).toBe(false);
    expect([...statuses, ...rejected].join(" ")).toMatch(/fail|needs|drone/);
  });
});
