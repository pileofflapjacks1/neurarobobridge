/**
 * SimulatedDroneBackend — kinematics, flight cycle and fail-safe landings.
 * Uses tickHz: 0 and advance() so every run is deterministic.
 */
import { describe, it, expect } from "vitest";
import { SimulatedDroneBackend } from "../src/robot/SimulatedDroneBackend.js";
import type { RobotCommand } from "../src/types/robot.js";
import type { RobotFeedback } from "../src/types/feedback.js";

let n = 0;
function cmd(partial: Omit<RobotCommand, "id" | "timestamp">): RobotCommand {
  return { id: `c${++n}`, timestamp: Date.now(), ...partial };
}
const custom = (command: string, params?: Record<string, unknown>) =>
  cmd({ kind: "custom", custom: { command, params } });

/** Run a command to completion by stepping the sim. */
async function run(drone: SimulatedDroneBackend, c: RobotCommand, maxSec = 30): Promise<void> {
  let done = false;
  let error: unknown;
  const p = Promise.resolve(drone.execute(c)).then(
    () => (done = true),
    (e) => {
      error = e;
      done = true;
    }
  );
  for (let t = 0; t < maxSec && !done; t += 0.02) {
    drone.advance(0.02);
    await Promise.resolve();
  }
  await p;
  if (error) throw error;
  expect(done).toBe(true);
}

function step(drone: SimulatedDroneBackend, seconds: number): void {
  for (let t = 0; t < seconds; t += 0.02) drone.advance(0.02);
}

async function flying(cfg = {}): Promise<SimulatedDroneBackend> {
  const drone = new SimulatedDroneBackend({ tickHz: 0, ...cfg });
  await drone.connect();
  await run(drone, custom("arm"));
  await run(drone, custom("take_off", { altitude: 2 }));
  return drone;
}

describe("SimulatedDroneBackend", () => {
  it("starts disarmed on the pad and reports drone telemetry", async () => {
    const drone = new SimulatedDroneBackend({ tickHz: 0, home: { x: 1, y: -1 } });
    await drone.connect();
    const s = drone.getState();
    const t = drone.getTelemetry();
    expect(t.flightState).toBe("landed");
    expect(t.armed).toBe(false);
    expect(t.battery).toBe(100);
    expect(s.pose?.position).toEqual({ x: 1, y: -1, z: 0 });
    expect((s.meta?.drone as { flightState: string }).flightState).toBe("landed");
    expect(drone.getCapabilities().class).toBe("aerial");
    expect(drone.getCapabilities().manipulation).toBe(false);
  });

  it("arms, takes off, flies a waypoint and lands (disarming on touchdown)", async () => {
    const drone = await flying();
    expect(drone.getTelemetry().flightState).toBe("flying");
    expect(drone.getTelemetry().altitude).toBeCloseTo(2, 2);

    await run(drone, cmd({ kind: "navigate", goal: { x: 2, y: 1, z: 0 } }));
    const p = drone.getTelemetry().position;
    expect(p.x).toBeCloseTo(2, 2);
    expect(p.y).toBeCloseTo(1, 2);
    expect(p.z).toBeCloseTo(2, 2); // z = 0 on navigate holds altitude
    expect(drone.getTelemetry().yaw).toBeCloseTo(Math.atan2(1, 2), 1);

    await run(drone, cmd({ kind: "move_delta", pose: { position: { x: 0, y: 0, z: 0.5 } } }));
    expect(drone.getTelemetry().altitude).toBeCloseTo(2.5, 2);

    await run(drone, custom("land"));
    const t = drone.getTelemetry();
    expect(t.flightState).toBe("landed");
    expect(t.armed).toBe(false);
    expect(t.altitude).toBe(0);
  });

  it("respects the speed limit", async () => {
    const drone = await flying({ maxSpeedMs: 1 });
    void drone.execute(cmd({ kind: "move_to", pose: { position: { x: 4, y: 0, z: 2 } } }));
    let peak = 0;
    for (let i = 0; i < 200; i++) {
      drone.advance(0.02);
      const v = drone.getTelemetry().velocity;
      peak = Math.max(peak, Math.hypot(v.x, v.y));
    }
    expect(peak).toBeLessThanOrEqual(1.0001);
    expect(peak).toBeGreaterThan(0.9);
  });

  it("refuses unsafe sequencing (defence in depth)", async () => {
    const drone = new SimulatedDroneBackend({ tickHz: 0 });
    await drone.connect();
    await expect(drone.execute(custom("take_off"))).rejects.toThrow(/Arm/);
    await expect(
      drone.execute(cmd({ kind: "move_to", pose: { position: { x: 1, y: 0, z: 1 } } }))
    ).rejects.toThrow(/take off/);
    await expect(drone.execute(cmd({ kind: "set_gripper", gripper: 0 }))).rejects.toThrow();

    const air = await flying();
    await expect(air.execute(custom("disarm"))).rejects.toThrow(/land first/);
    expect(air.getTelemetry().armed).toBe(true);
  });

  it("stop brakes to a hover and holds altitude", async () => {
    const drone = await flying();
    void drone.execute(cmd({ kind: "move_to", pose: { position: { x: 3, y: 0, z: 2 } } }));
    step(drone, 0.5);
    await drone.execute(cmd({ kind: "stop" }));
    step(drone, 2);
    const t = drone.getTelemetry();
    expect(t.flightState).toBe("flying");
    expect(t.armed).toBe(true);
    expect(t.altitude).toBeCloseTo(2, 2);
    expect(Math.hypot(t.velocity.x, t.velocity.y, t.velocity.z)).toBeLessThan(0.01);
    expect(t.position.x).toBeLessThan(3);
  });

  it("e-stop in the air hovers, then lands under control — never drops", async () => {
    const drone = await flying({ failsafeHoverMs: 600, landingSpeedMs: 0.5 });
    drone.emergencyStop();
    expect(drone.getState().mode).toBe("estop");
    expect(drone.getTelemetry().failsafe).toBe("estop");

    step(drone, 0.4); // still in the hover window
    expect(drone.getTelemetry().altitude).toBeCloseTo(2, 2);

    // Descent never exceeds the landing rate (no free fall).
    let worst = 0;
    for (let i = 0; i < 400 && drone.getTelemetry().flightState !== "landed"; i++) {
      drone.advance(0.02);
      worst = Math.min(worst, drone.getTelemetry().velocity.z);
    }
    expect(worst).toBeGreaterThanOrEqual(-0.5001);
    const t = drone.getTelemetry();
    expect(t.flightState).toBe("landed");
    expect(t.armed).toBe(false);
    expect(t.failsafe).toBeNull();

    // Latched: commands ignored until cleared.
    await drone.execute(custom("arm"));
    expect(drone.getTelemetry().armed).toBe(false);
    drone.clearEstop();
    await drone.execute(custom("arm"));
    expect(drone.getTelemetry().armed).toBe(true);
  });

  it("watchdog fail-safe stop hovers then lands; human commands ignored meanwhile", async () => {
    const drone = await flying({ failsafeHoverMs: 300 });
    await drone.execute(cmd({ kind: "stop", forced: true, failsafe: "watchdog" }));
    expect(drone.getTelemetry().failsafe).toBe("watchdog");
    await drone.execute(cmd({ kind: "move_to", pose: { position: { x: 3, y: 3, z: 3 } } }));
    expect(drone.getTelemetry().target).toBeNull();
    step(drone, 8);
    expect(drone.getTelemetry().flightState).toBe("landed");
    expect(drone.getTelemetry().position.x).toBeCloseTo(0, 3);
  });

  it("a forced stop without a fail-safe marker (skill cancel) only hovers", async () => {
    const drone = await flying();
    await drone.execute(cmd({ kind: "stop", forced: true }));
    step(drone, 3);
    expect(drone.getTelemetry().flightState).toBe("flying");
  });

  it("warns at low battery and auto-lands at critical battery", async () => {
    const drone = await flying({ lowBatteryPercent: 25, criticalBatteryPercent: 12, failsafeHoverMs: 200 });
    const fb: RobotFeedback[] = [];
    drone.onFeedback((f) => fb.push(f));
    drone.setBattery(20);
    expect(fb.some((f) => /Low battery/.test(f.message))).toBe(true);
    expect(drone.getTelemetry().flightState).toBe("flying");
    drone.setBattery(10);
    expect(drone.getTelemetry().failsafe).toBe("low_battery");
    step(drone, 8);
    expect(drone.getTelemetry().flightState).toBe("landed");
    await expect(drone.execute(custom("arm"))).rejects.toThrow(/too low/);
  });

  it("drains battery faster in the air than armed on the ground", async () => {
    const drone = new SimulatedDroneBackend({ tickHz: 0, drainArmedPerSec: 0.1, drainFlyingPerSec: 1 });
    await drone.connect();
    step(drone, 5);
    expect(drone.getTelemetry().battery).toBe(100); // disarmed: no drain
    await run(drone, custom("arm"));
    step(drone, 10);
    expect(drone.getTelemetry().battery).toBeCloseTo(99, 0);
    await run(drone, custom("take_off"));
    const before = drone.getTelemetry().battery;
    step(drone, 10);
    expect(before - drone.getTelemetry().battery).toBeCloseTo(10, 0);
  });

  it("home returns to the pad at altitude, then lands", async () => {
    const drone = await flying();
    await run(drone, cmd({ kind: "navigate", goal: { x: 2, y: 2, z: 0 } }));
    await run(drone, cmd({ kind: "home" }));
    const t = drone.getTelemetry();
    expect(t.flightState).toBe("landed");
    expect(t.position.x).toBeCloseTo(0, 2);
    expect(t.position.y).toBeCloseTo(0, 2);
  });
});
