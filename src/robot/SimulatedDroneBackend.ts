/**
 * Simulated quadrotor: a kinematic point mass with yaw, battery and a
 * landed → taking_off → flying → landing flight cycle.
 *
 * Research simulator only. It does not speak any real flight-controller or
 * drone SDK protocol; a real airframe would plug in as its own backend.
 *
 * Safety behaviour built into the sim (the policies in src/policy/dronePolicies
 * add the rest before a command gets here):
 * - Motion commands are refused unless the drone is flying; take-off needs the
 *   drone armed and on the ground; disarm needs it on the ground.
 * - E-stop, a watchdog fail-safe stop and critical battery never cut the
 *   motors in the air: the drone hovers for `failsafeHoverMs`, then descends
 *   at `landingSpeedMs`, touches down and disarms. Human commands are ignored
 *   until it is down.
 * - A plain `stop` (or cancel) brakes to a hover and holds altitude.
 *
 * Frames: `RobotState.pose` and `RobotState.basePose` are both the airframe
 * pose in the world frame (z = altitude).
 */

import type { RobotBackend, RobotBackendStatus } from "./types.js";
import type { SimulatedDroneConfig } from "../types/config.js";
import type { RobotCommand, RobotState, RobotMode } from "../types/robot.js";
import type { Vec3 } from "../types/intention.js";
import type { RobotCapabilities } from "../types/capabilities.js";
import type { RobotFeedback } from "../types/feedback.js";
import { droneCapabilities } from "../types/capabilities.js";
import { createId } from "../core/id.js";
import type { Logger } from "../core/Logger.js";
import { ArrivalGate } from "./ArrivalGate.js";
import { quatFromYaw } from "./frames.js";
import {
  droneIntentOf,
  type DroneFailsafeReason,
  type DroneFlightState,
  type DroneTelemetry,
} from "./drone.js";

type StateHandler = (s: RobotState) => void;
type FeedbackHandler = (f: RobotFeedback) => void;

/** Resolved defaults for the drone simulator. */
export const DEFAULT_SIMULATED_DRONE: Required<
  Omit<SimulatedDroneConfig, "home">
> & { home: { x: number; y: number } } = {
  tickHz: 30,
  maxSpeedMs: 2,
  maxClimbMs: 1,
  landingSpeedMs: 0.5,
  maxAccelMs2: 3,
  maxYawRate: 1.5,
  takeoffAltitude: 1.5,
  home: { x: 0, y: 0 },
  initialBattery: 100,
  drainArmedPerSec: 0.05,
  drainFlyingPerSec: 0.4,
  lowBatteryPercent: 25,
  criticalBatteryPercent: 12,
  failsafeHoverMs: 600,
  textVizInterval: 0,
};

/** Goal reached when closer than this (m). */
const ARRIVE_M = 0.03;

export class SimulatedDroneBackend implements RobotBackend {
  readonly id = "simulated-drone";
  readonly name = "Simulated Drone (quadrotor)";

  private readonly cfg: typeof DEFAULT_SIMULATED_DRONE;
  private connected = false;
  private estop = false;
  private pos: Vec3;
  private vel: Vec3 = { x: 0, y: 0, z: 0 };
  private yaw = 0;
  private targetYaw: number | null = null;
  private target: Vec3 | null = null;
  /** Land when the current target is reached (return home). */
  private landOnArrival = false;
  private flightState: DroneFlightState = "landed";
  private armed = false;
  private battery: number;
  private lowWarned = false;
  private failsafe: { reason: DroneFailsafeReason; hoverUntil: number } | null = null;
  /** Speed scale for the current goal (0–1), from the command. */
  private commandSpeed = 1;
  /** Live speed modulation (0–1). */
  private modulation = 1;
  /** Sim clock (ms) — advances with ticks so manual stepping is deterministic. */
  private simMs = 0;
  private mode: RobotMode = "disconnected";
  private message?: string;
  private lastCommandId?: string;
  private activeTaskId?: string;
  private readonly arrival = new ArrivalGate();
  private handlers = new Set<StateHandler>();
  private feedbackHandlers = new Set<FeedbackHandler>();
  private statusHandlers = new Set<(s: RobotBackendStatus, m?: string) => void>();
  private tickTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    config: SimulatedDroneConfig = {},
    private log?: Logger
  ) {
    this.cfg = {
      ...DEFAULT_SIMULATED_DRONE,
      ...stripUndefined(config),
      home: config.home ?? DEFAULT_SIMULATED_DRONE.home,
    };
    this.pos = { x: this.cfg.home.x, y: this.cfg.home.y, z: 0 };
    this.battery = clamp(this.cfg.initialBattery, 0, 100);
  }

  // ─── Lifecycle ───────────────────────────────────────────

  async connect(): Promise<void> {
    this.connected = true;
    this.estop = false;
    this.mode = this.armed ? "ready" : "idle";
    this.message = "Connected — disarmed on the pad";
    const hz = this.cfg.tickHz;
    if (hz > 0) {
      this.tickTimer = setInterval(() => this.advance(1 / hz), 1000 / hz);
    }
    this.statusHandlers.forEach((h) => h("connected"));
    this.emitState();
    this.log?.info("Simulated drone connected");
  }

  async disconnect(): Promise<void> {
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
    this.target = null;
    this.landOnArrival = false;
    this.arrival.release();
    this.connected = false;
    this.mode = "disconnected";
    this.statusHandlers.forEach((h) => h("disconnected"));
    this.emitState();
  }

  isConnected(): boolean {
    return this.connected;
  }

  getCapabilities(): RobotCapabilities {
    return droneCapabilities(this.id, {
      maxBaseSpeedMs: this.cfg.maxSpeedMs,
      meta: {
        maxClimbMs: this.cfg.maxClimbMs,
        landingSpeedMs: this.cfg.landingSpeedMs,
        takeoffAltitude: this.cfg.takeoffAltitude,
      },
    });
  }

  onFeedback(handler: FeedbackHandler): () => void {
    this.feedbackHandlers.add(handler);
    return () => this.feedbackHandlers.delete(handler);
  }

  onState(handler: StateHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  onStatus(handler: (s: RobotBackendStatus, m?: string) => void): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  getState(): RobotState {
    return this.buildState();
  }

  /** Drone telemetry snapshot (also published as `RobotState.meta.drone`). */
  getTelemetry(): DroneTelemetry {
    return {
      flightState: this.flightState,
      armed: this.armed,
      battery: round(this.battery, 2),
      altitude: this.pos.z,
      position: { ...this.pos },
      velocity: { ...this.vel },
      yaw: this.yaw,
      home: { x: this.cfg.home.x, y: this.cfg.home.y, z: 0 },
      failsafe: this.failsafe?.reason ?? null,
      target: this.target ? { ...this.target } : null,
      lowBattery: this.battery <= this.cfg.lowBatteryPercent,
      takeoffAltitude: this.cfg.takeoffAltitude,
    };
  }

  // ─── Commands ────────────────────────────────────────────

  async execute(command: RobotCommand): Promise<void> {
    if (!this.connected) throw new Error("Drone not connected");
    if (command.kind === "estop") {
      this.emergencyStop();
      return;
    }
    if (this.estop) {
      this.message = "Ignored — e-stop (landing)";
      this.emitState();
      return;
    }
    this.lastCommandId = command.id;

    if (command.kind === "stop" && command.failsafe === "watchdog") {
      this.beginFailsafe("watchdog");
      return;
    }
    if (this.failsafe) {
      // Fail-safe descent owns the airframe until touchdown.
      this.message = `Ignored — ${this.failsafe.reason} landing in progress`;
      this.emitState();
      return;
    }

    if (command.kind === "modulate") {
      if (command.modulate?.speed !== undefined) {
        this.modulation = clamp(command.modulate.speed, 0.05, 1);
      }
      if (command.modulate?.yawDelta && this.airborne()) {
        this.targetYaw = wrapAngle((this.targetYaw ?? this.yaw) + command.modulate.yawDelta);
      }
      this.message = "Modulating";
      this.emitState();
      return;
    }

    const intent = droneIntentOf(command, this.getTelemetry());
    const isTask = command.kind === "execute_task";
    if (isTask) this.startTask(command);

    try {
      switch (intent.type) {
        case "arm":
          this.arm();
          break;
        case "disarm":
          this.disarm();
          break;
        case "take_off":
          await this.takeOff(intent.goal.z, command.speed);
          break;
        case "land":
          await this.land();
          break;
        case "hover":
          this.hover(command.kind === "cancel_task" ? "Cancelled — hovering" : undefined);
          if (command.kind === "cancel_task") this.cancelTask();
          break;
        case "fly":
          await this.flyTo(intent.goal, command.speed, intent.returnHome === true);
          break;
        default:
          throw new Error(`Drone cannot execute ${describe(command)}`);
      }
      if (isTask) this.finishTask(true);
    } catch (err) {
      if (isTask) this.finishTask(false, err instanceof Error ? err.message : String(err));
      this.emitFeedback({
        kind: "blocked",
        message: err instanceof Error ? err.message : String(err),
        commandId: command.id,
        severity: "warning",
      });
      this.emitState();
      throw err;
    }
    this.emitState();
  }

  /**
   * Emergency stop for an aircraft: never cut motors in the air.
   * Latches e-stop, hovers briefly, then lands under control and disarms.
   */
  emergencyStop(): void {
    const already = this.estop;
    this.estop = true;
    this.statusHandlers.forEach((h) => h("estop"));
    if (!already) this.beginFailsafe("estop");
    else this.emitState();
  }

  /** Unlatch e-stop. A descent already under way continues to touchdown. */
  clearEstop(): void {
    this.estop = false;
    if (this.failsafe?.reason === "estop" && !this.airborne()) this.failsafe = null;
    if (this.connected) {
      this.message = this.failsafe ? "E-stop cleared — still landing" : "E-stop cleared";
      this.updateMode();
      this.emitState();
    }
  }

  /** Set battery percent (sim / demo / tests). */
  setBattery(percent: number): void {
    this.battery = clamp(percent, 0, 100);
    if (this.battery > this.cfg.lowBatteryPercent) this.lowWarned = false;
    this.checkBattery();
    this.emitState();
  }

  dispose(): void {
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
    this.target = null;
    this.arrival.release();
    this.handlers.clear();
    this.feedbackHandlers.clear();
    this.statusHandlers.clear();
    this.connected = false;
  }

  // ─── Flight actions ──────────────────────────────────────

  private arm(): void {
    if (this.airborne()) throw new Error("Already airborne");
    if (this.battery <= this.cfg.lowBatteryPercent) {
      throw new Error(`Battery ${this.battery.toFixed(0)}% too low to arm`);
    }
    this.armed = true;
    this.message = "Armed — props idle";
    this.updateMode();
  }

  private disarm(): void {
    if (this.airborne()) throw new Error("Cannot disarm in the air — land first");
    this.armed = false;
    this.message = "Disarmed";
    this.updateMode();
  }

  private async takeOff(altitude: number, speed?: number): Promise<void> {
    if (this.airborne()) throw new Error("Already airborne");
    if (!this.armed) throw new Error("Arm before take-off");
    if (this.battery <= this.cfg.lowBatteryPercent) {
      throw new Error(`Battery ${this.battery.toFixed(0)}% too low for take-off`);
    }
    if (!(altitude > 0)) throw new Error("Take-off altitude must be above ground");
    this.flightState = "taking_off";
    this.setGoal({ x: this.pos.x, y: this.pos.y, z: altitude }, speed);
    this.message = `Taking off to ${altitude.toFixed(1)} m`;
    await this.waitArrival();
  }

  private async land(): Promise<void> {
    if (!this.airborne()) throw new Error("Already on the ground");
    this.flightState = "landing";
    this.landOnArrival = false;
    this.setGoal({ x: this.pos.x, y: this.pos.y, z: 0 }, 1);
    this.message = "Landing";
    await this.waitArrival();
  }

  private async flyTo(goal: Vec3, speed: number | undefined, thenLand: boolean): Promise<void> {
    if (this.flightState !== "flying") {
      throw new Error(`Drone is ${this.flightState} — take off before flying`);
    }
    this.setGoal(goal, speed);
    this.landOnArrival = thenLand;
    const dx = goal.x - this.pos.x;
    const dy = goal.y - this.pos.y;
    if (Math.hypot(dx, dy) > 0.05) this.targetYaw = Math.atan2(dy, dx);
    this.message = thenLand
      ? "Returning home"
      : `Flying to (${goal.x.toFixed(2)}, ${goal.y.toFixed(2)}, ${goal.z.toFixed(2)})`;
    await this.waitArrival();
  }

  private hover(message?: string): void {
    this.target = null;
    this.landOnArrival = false;
    if (this.flightState === "taking_off" || this.flightState === "landing") {
      // A person stopping a climb or a normal landing holds altitude.
      this.flightState = this.pos.z > 0.05 ? "flying" : "landed";
    }
    this.message = message ?? (this.airborne() ? "Hovering" : "Stopped");
    this.arrival.release();
    this.updateMode();
    this.emitState();
  }

  private beginFailsafe(reason: DroneFailsafeReason): void {
    this.target = null;
    this.landOnArrival = false;
    this.targetYaw = null;
    this.arrival.release();
    if (this.activeTaskId) this.cancelTask(`Task cancelled — ${reason}`);
    if (!this.airborne()) {
      // On the ground: just make it safe.
      this.armed = false;
      this.failsafe = null;
      this.message = reason === "estop" ? "EMERGENCY STOP — disarmed on the ground" : `${reason} — disarmed`;
      this.updateMode();
      this.emitState();
      return;
    }
    this.failsafe = { reason, hoverUntil: this.simMs + this.cfg.failsafeHoverMs };
    this.message =
      reason === "estop"
        ? "EMERGENCY STOP — hovering, then landing"
        : reason === "watchdog"
          ? "Watchdog — hovering, then landing"
          : "Critical battery — hovering, then landing";
    this.emitFeedback({
      kind: reason === "watchdog" ? "watchdog" : "blocked",
      message: this.message,
      severity: "critical",
      meta: { failsafe: reason, altitude: this.pos.z },
    });
    this.updateMode();
    this.emitState();
  }

  // ─── Simulation ──────────────────────────────────────────

  /**
   * Advance the simulation by `dt` seconds. Called by the internal timer, or
   * directly in tests with `tickHz: 0`.
   */
  advance(dt: number): void {
    if (!this.connected || dt <= 0) return;
    this.simMs += dt * 1000;
    this.drainBattery(dt);

    if (this.failsafe) {
      if (this.simMs < this.failsafe.hoverUntil) {
        this.target = null;
      } else if (this.flightState !== "landing") {
        this.flightState = "landing";
        this.target = { x: this.pos.x, y: this.pos.y, z: 0 };
        this.commandSpeed = 1;
      }
    }

    this.integrate(dt);
    this.checkArrival();
    this.updateMode();

    if (this.cfg.textVizInterval > 0 && Math.random() < 0.05) {
      this.log?.info(this.renderText());
    }
    this.emitState();
  }

  private integrate(dt: number): void {
    const desired: Vec3 = { x: 0, y: 0, z: 0 };
    if (this.target && this.airborne()) {
      const scale = clamp(this.commandSpeed * this.modulation, 0.05, 1);
      const hCap = this.cfg.maxSpeedMs * scale;
      const vCap =
        this.flightState === "landing"
          ? this.cfg.landingSpeedMs
          : this.cfg.maxClimbMs * scale;
      const ex = this.target.x - this.pos.x;
      const ey = this.target.y - this.pos.y;
      const ez = this.target.z - this.pos.z;
      // Fastest speed that can still brake to a stop at the goal: sqrt(2·a·d).
      const brake = (d: number) => Math.sqrt(2 * this.cfg.maxAccelMs2 * d);
      const hd = Math.hypot(ex, ey);
      if (hd > 1e-6) {
        const hs = Math.min(hCap, brake(hd));
        desired.x = (ex / hd) * hs;
        desired.y = (ey / hd) * hs;
      }
      if (Math.abs(ez) > 1e-6) {
        desired.z = Math.sign(ez) * Math.min(vCap, brake(Math.abs(ez)));
      }
    }

    // Acceleration-limited velocity tracking (no target → brake to hover).
    const maxDv = this.cfg.maxAccelMs2 * dt;
    const dvx = desired.x - this.vel.x;
    const dvy = desired.y - this.vel.y;
    const dvz = desired.z - this.vel.z;
    const dv = Math.hypot(dvx, dvy, dvz);
    const k = dv > maxDv ? maxDv / dv : 1;
    this.vel = { x: this.vel.x + dvx * k, y: this.vel.y + dvy * k, z: this.vel.z + dvz * k };

    if (!this.airborne()) {
      this.vel = { x: 0, y: 0, z: 0 };
      return;
    }

    const next = {
      x: this.pos.x + this.vel.x * dt,
      y: this.pos.y + this.vel.y * dt,
      z: this.pos.z + this.vel.z * dt,
    };
    // Do not overshoot the goal on the final tick.
    if (this.target) {
      const before = dist(this.pos, this.target);
      const step = dist(this.pos, next);
      if (step >= before) {
        this.pos = { ...this.target };
      } else {
        this.pos = next;
      }
    } else {
      this.pos = next;
    }
    if (this.pos.z < 0) this.pos.z = 0;

    if (this.targetYaw !== null) {
      const e = wrapAngle(this.targetYaw - this.yaw);
      const s = this.cfg.maxYawRate * dt;
      if (Math.abs(e) <= s) {
        this.yaw = this.targetYaw;
        this.targetYaw = null;
      } else {
        this.yaw = wrapAngle(this.yaw + Math.sign(e) * s);
      }
    }
  }

  private checkArrival(): void {
    if (!this.target || dist(this.pos, this.target) > ARRIVE_M) return;
    this.pos = { ...this.target };
    this.target = null;
    this.vel = { x: 0, y: 0, z: 0 };

    if (this.flightState === "taking_off") {
      this.flightState = "flying";
      this.message = `Hovering at ${this.pos.z.toFixed(1)} m`;
    } else if (this.flightState === "landing" || this.pos.z <= 0.001) {
      this.touchdown();
    } else if (this.landOnArrival) {
      this.landOnArrival = false;
      this.flightState = "landing";
      this.target = { x: this.pos.x, y: this.pos.y, z: 0 };
      this.commandSpeed = 1;
      this.message = "Home — landing";
      return; // keep the return-home wait open until touchdown
    } else {
      this.message = `Hovering at ${this.pos.z.toFixed(1)} m`;
    }
    this.arrival.release();
  }

  private touchdown(): void {
    this.pos.z = 0;
    this.vel = { x: 0, y: 0, z: 0 };
    this.flightState = "landed";
    this.armed = false;
    this.targetYaw = null;
    const reason = this.failsafe?.reason;
    this.failsafe = null;
    this.message = reason
      ? `Landed after ${reason === "estop" ? "e-stop" : reason.replace("_", " ")} — disarmed`
      : "Landed — disarmed";
    this.emitFeedback({
      kind: "info",
      message: this.message,
      severity: reason ? "warning" : "info",
      meta: { landed: true, failsafe: reason ?? null },
    });
  }

  private drainBattery(dt: number): void {
    if (!this.armed) return;
    const rate = this.airborne() ? this.cfg.drainFlyingPerSec : this.cfg.drainArmedPerSec;
    this.battery = Math.max(0, this.battery - rate * dt);
    this.checkBattery();
  }

  private checkBattery(): void {
    if (!this.lowWarned && this.battery <= this.cfg.lowBatteryPercent) {
      this.lowWarned = true;
      this.emitFeedback({
        kind: "needs_help",
        message: `Low battery (${this.battery.toFixed(0)}%) — return home or land`,
        severity: "warning",
        meta: { battery: this.battery },
      });
    }
    if (
      this.battery <= this.cfg.criticalBatteryPercent &&
      this.airborne() &&
      !this.failsafe
    ) {
      this.beginFailsafe("low_battery");
    }
  }

  // ─── Helpers ─────────────────────────────────────────────

  private setGoal(goal: Vec3, speed: number | undefined): void {
    this.target = { ...goal };
    this.commandSpeed = speed === undefined ? 1 : clamp(speed, 0.05, 1);
  }

  /** Wait for the active goal, unless it is already reached. */
  private async waitArrival(): Promise<void> {
    this.updateMode();
    this.emitState();
    if (!this.target) return;
    // Stop, e-stop and fail-safe release the wait too; they are not errors.
    await this.arrival.wait();
  }

  private airborne(): boolean {
    return this.flightState !== "landed";
  }

  private updateMode(): void {
    if (!this.connected) {
      this.mode = "disconnected";
    } else if (this.estop) {
      this.mode = "estop";
    } else if (this.activeTaskId) {
      this.mode = "executing_task";
    } else if (this.target || Math.hypot(this.vel.x, this.vel.y, this.vel.z) > 0.05) {
      this.mode = "moving";
    } else if (!this.armed) {
      this.mode = "idle";
    } else {
      this.mode = "ready";
    }
  }

  private startTask(command: RobotCommand): void {
    this.activeTaskId = command.task?.taskId ?? createId("task");
    this.emitFeedback({
      kind: "task_started",
      message: `Starting ${command.task?.name ?? "task"}`,
      taskId: this.activeTaskId,
      commandId: command.id,
      progress: 0,
    });
  }

  private finishTask(ok: boolean, why?: string): void {
    if (!this.activeTaskId) return;
    this.emitFeedback({
      kind: ok ? "task_completed" : "task_failed",
      message: ok ? "Task complete" : `Task failed: ${why ?? "error"}`,
      taskId: this.activeTaskId,
      progress: ok ? 1 : undefined,
      severity: ok ? "info" : "warning",
    });
    this.activeTaskId = undefined;
    this.updateMode();
  }

  private cancelTask(message = "Task cancelled"): void {
    if (!this.activeTaskId) return;
    this.emitFeedback({ kind: "task_cancelled", message, taskId: this.activeTaskId });
    this.activeTaskId = undefined;
  }

  renderText(): string {
    const p = this.pos;
    return `Drone ${this.flightState}${this.armed ? " armed" : ""} pos=(${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)}) yaw=${this.yaw.toFixed(2)} batt=${this.battery.toFixed(0)}%`;
  }

  private buildState(): RobotState {
    const pose = { position: { ...this.pos }, orientation: quatFromYaw(this.yaw) };
    return {
      mode: this.mode,
      pose,
      basePose: { position: { ...this.pos }, orientation: quatFromYaw(this.yaw) },
      lastCommandId: this.lastCommandId,
      activeTaskId: this.activeTaskId,
      message: this.message,
      timestamp: Date.now(),
      meta: { baseYaw: this.yaw, drone: this.getTelemetry() },
    };
  }

  private emitState(): void {
    const s = this.buildState();
    for (const h of this.handlers) {
      try {
        h(s);
      } catch {
        /* ignore */
      }
    }
  }

  private emitFeedback(
    partial: Omit<RobotFeedback, "id" | "timestamp"> &
      Partial<Pick<RobotFeedback, "id" | "timestamp">>
  ): void {
    const fb: RobotFeedback = {
      id: partial.id ?? createId("fb"),
      kind: partial.kind,
      message: partial.message,
      taskId: partial.taskId,
      intentionId: partial.intentionId,
      commandId: partial.commandId,
      progress: partial.progress,
      severity: partial.severity ?? "info",
      timestamp: partial.timestamp ?? Date.now(),
      meta: partial.meta,
    };
    for (const h of this.feedbackHandlers) {
      try {
        h(fb);
      } catch {
        /* ignore */
      }
    }
  }
}

function describe(c: RobotCommand): string {
  if (c.kind === "custom") return `custom "${c.custom?.command ?? "?"}"`;
  if (c.kind === "execute_task") return `task "${c.task?.name ?? "?"}"`;
  return `"${c.kind}"`;
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(o)) {
    if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function round(v: number, d: number): number {
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

function dist(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}
