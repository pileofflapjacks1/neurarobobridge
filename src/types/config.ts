/**
 * Top-level NeuraRoboBridge configuration.
 */

import type { SafetyConfig } from "./safety.js";
import type { WorkspaceLimits, JointLimits } from "./robot.js";
import type { SafetyPolicy, Zone3, ProximityCapsule } from "../policy/types.js";
import type { SkillDefinition } from "../skills/types.js";

/** Built-in BCI backend identifiers. */
export type BciBackendId =
  | "simulator"
  | "recording"
  | "playback"
  | "manual"
  | "lsl"
  | "decoded-intent-stream"
  | (string & {});

/** Built-in robot backend identifiers. */
export type RobotBackendId =
  | "simulated-arm"
  | "simulated-humanoid"
  | "simulated-drone"
  | "null"
  | "ros2-topics"
  | (string & {});

/** LSL intention backend options (when bciBackend is "lsl"). */
export interface LslBackendConfig {
  /** Default confidence for bare markers. Default 0.85. */
  defaultConfidence?: number;
  /** Drop samples below this before SafetyEngine. Default 0. */
  minConfidence?: number;
  /** Logical stream name for logs / meta. */
  streamName?: string;
}

/**
 * Decoded intent / motor-cortex-shaped stream options
 * (when bciBackend is "decoded-intent-stream").
 */
export interface DecodedIntentStreamConfigOptions {
  minConfidence?: number;
  sourceLabel?: string;
}

/** ROS 2 topic backend options (when robotBackend is "ros2-topics"). */
export interface Ros2BackendConfig {
  /** Override topic names. */
  topics?: {
    command?: string;
    trajectory?: string;
    gripper?: string;
    navigate?: string;
    stop?: string;
    estop?: string;
  };
  frameId?: string;
}

/** BCI simulator configuration. */
export interface BciSimulatorConfig {
  /** Intention generation rate (Hz) when auto-running. Default 0 (manual only). */
  autoRateHz?: number;
  /** Base confidence for generated intentions. Default 0.9. */
  baseConfidence?: number;
  /** Confidence noise amplitude [0, 1]. Default 0.1. */
  confidenceNoise?: number;
  /** Probability of injecting a low-confidence “glitch”. Default 0.05. */
  glitchProbability?: number;
  /** Enable keyboard / gamepad style input mapping (Node keypress or browser). */
  enableInputMapping?: boolean;
  /** Scenario name or inline steps. */
  scenario?: string | ScenarioStep[];
  /** Random seed for reproducible runs. */
  seed?: number;
}

/** One step in a BCI scenario script. */
export interface ScenarioStep {
  /** Delay before this step (ms). Default 0. */
  delayMs?: number;
  kind: string;
  payload?: Record<string, unknown>;
  confidence?: number;
  quality?: number;
  /** Repeat this step N times. Default 1. */
  repeat?: number;
  /** Gap between repeats (ms). Default 200. */
  repeatGapMs?: number;
}

/** Simulated robot arm configuration. */
export interface SimulatedArmConfig {
  /** Number of revolute joints. Default 6. */
  dof?: number;
  /** Joint names. */
  jointNames?: string[];
  jointLimits?: JointLimits[];
  workspaceLimits?: WorkspaceLimits;
  /** Simulation tick rate (Hz). Default 30. */
  tickHz?: number;
  /** Max joint velocity rad/s. Default 1.5. */
  maxJointVelocity?: number;
  /** Log ASCII pose each N ticks (0 = off). Default 0. */
  textVizInterval?: number;
  /** Initial joint positions. */
  homeJoints?: number[];
}

/** Simulated humanoid (simplified torso + arms + base). */
export interface SimulatedHumanoidConfig {
  tickHz?: number;
  workspaceLimits?: WorkspaceLimits;
  maxBaseSpeed?: number;
  textVizInterval?: number;
}

/** Simulated quadrotor (kinematic point-mass with yaw). */
export interface SimulatedDroneConfig {
  /** Simulation tick rate (Hz). 0 = manual stepping via advance(). Default 30. */
  tickHz?: number;
  /** Max horizontal speed (m/s) at speed scale 1. Default 2. */
  maxSpeedMs?: number;
  /** Max climb / descent rate (m/s) at speed scale 1. Default 1. */
  maxClimbMs?: number;
  /** Controlled landing descent rate (m/s). Default 0.5. */
  landingSpeedMs?: number;
  /** Max acceleration (m/s²). Default 3. */
  maxAccelMs2?: number;
  /** Max yaw rate (rad/s). Default 1.5. */
  maxYawRate?: number;
  /** Default take-off altitude (m). Default 1.5. */
  takeoffAltitude?: number;
  /** Home / launch pad position on the ground. Default origin. */
  home?: { x: number; y: number };
  /** Initial battery percent. Default 100. */
  initialBattery?: number;
  /** Battery drain (%/s) while armed on the ground. Default 0.05. */
  drainArmedPerSec?: number;
  /** Battery drain (%/s) while airborne. Default 0.4. */
  drainFlyingPerSec?: number;
  /** Below this percent the backend warns once (low battery). Default 25. */
  lowBatteryPercent?: number;
  /** At or below this percent the backend hovers then lands on its own. Default 12. */
  criticalBatteryPercent?: number;
  /** Hover time (ms) before a fail-safe descent starts. Default 600. */
  failsafeHoverMs?: number;
  textVizInterval?: number;
}

/**
 * Drone-specific safety envelope. Enabled automatically when
 * robotBackend is "simulated-drone"; set `policies.drone` to tune it, or
 * `policies.drone: false` to turn the built-in drone policies off.
 */
export interface DroneSafetyConfig {
  /** Lowest altitude (m) a flight goal may target while airborne. Default 0.5. */
  minAltitude?: number;
  /** Altitude ceiling (m). Default 4. */
  maxAltitude?: number;
  /**
   * Allowed flight volume. Defaults to `policies.homeGeofence`, else a
   * 10 m × 10 m box around the origin up to maxAltitude.
   */
  geofence?: Zone3;
  /** Horizontal / 3D speed cap (m/s). Commands are scaled down to fit. Default 1.5. */
  maxSpeedMs?: number;
  /**
   * Extra clearance (m) around human-proximity capsules for flight paths.
   * Effective hard distance = radius + max(minClearance, this). Default 1.
   */
  humanClearance?: number;
  /** Refuse arm / take-off and outbound flight at or below this percent. Default 25. */
  lowBatteryPercent?: number;
}

/** Session recording options. */
export interface RecordingConfig {
  /** Record intentions. Default true when recording enabled. */
  recordIntentions?: boolean;
  /** Record robot state snapshots. Default true. */
  recordRobotState?: boolean;
  /** Record safety events. Default true. */
  recordSafetyEvents?: boolean;
  /** Max events retained in memory. Default 10_000. */
  maxEvents?: number;
}

/** Logging level. */
export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";

/** Skill runtime configuration. */
export interface SkillRuntimeConfig {
  /** Enable shared-autonomy skill execution for task intents. Default true. */
  enabled?: boolean;
  /** Default delay between skill steps (ms). */
  defaultStepDelayMs?: number;
  /** Preempt running skill when a new task starts. Default true. */
  preempt?: boolean;
  /**
   * Default max ms for each skill step execute(). 0 = no timeout.
   * Default 8000.
   */
  defaultStepTimeoutMs?: number;
  /** Overall skill wall-clock timeout (ms). 0 = disabled. Default 60000. */
  skillTimeoutMs?: number;
  /**
   * On step timeout / execute error: stop + open gripper.
   * Default true.
   */
  safeFailRecovery?: boolean;
  /**
   * Mark skill as needs_help (and emit feedback) on timeout/execute error.
   * Default true.
   */
  needsHelpOnFailure?: boolean;
  /** Extra skill definitions to register at construct time. */
  skills?: SkillDefinition[];
}

/** World / constraint policy configuration. */
export interface PolicyConfig {
  /** Custom policy plugins (in addition to built-ins below). */
  policies?: SafetyPolicy[];
  /** Keep-out zones (goals may not enter). */
  keepOutZones?: Zone3[];
  /** Home geofence for locomotion goals. */
  homeGeofence?: Zone3;
  /** Zones that impose maxSpeed when goal/EE is inside. */
  speedZones?: Zone3[];
  /** Block locomotion while gripper is holding. Default false. */
  noLocomotionWhileGrasping?: boolean;
  /** Block free move while a skill is running. Default true when skills enabled. */
  noFreeMoveDuringSkill?: boolean;
  /** Human / obstacle proximity capsules (hard block + soft speed clamp). */
  humanProximity?: ProximityCapsule[];
  /**
   * Drone safety envelope (altitude, geofence, 3D airspace, speed, battery).
   * On by default for "simulated-drone"; `false` disables it.
   */
  drone?: DroneSafetyConfig | false;
}

/**
 * Primary configuration object for `new NeuraRoboBridge(config)`.
 */
export interface NeuraRoboBridgeConfig {
  /** BCI input backend id or instance. Default "simulator". */
  bciBackend?: BciBackendId;
  /** Robot output backend id or instance. Default "simulated-arm". */
  robotBackend?: RobotBackendId;
  /** Safety policy. */
  safety?: SafetyConfig;
  /** Shared-autonomy skill runtime. */
  skills?: SkillRuntimeConfig;
  /** World-aware constraint policies. */
  policies?: PolicyConfig;
  /** BCI simulator options (when bciBackend is simulator). */
  bciSimulator?: BciSimulatorConfig;
  /** LSL marker / decoded-intent options. */
  lsl?: LslBackendConfig;
  /** Motor-cortex-shaped decoded stream options. */
  decodedIntentStream?: DecodedIntentStreamConfigOptions;
  /** Simulated arm options. */
  simulatedArm?: SimulatedArmConfig;
  /** Simulated humanoid options. */
  simulatedHumanoid?: SimulatedHumanoidConfig;
  /** Simulated drone options. */
  simulatedDrone?: SimulatedDroneConfig;
  /** ROS 2 topic bridge options. */
  ros2?: Ros2BackendConfig;
  /** Enable session recording. Default false. */
  recording?: boolean | RecordingConfig;
  /** Log level. Default "info". */
  logLevel?: LogLevel;
  /** Debug mode — verbose safety + pipeline logs. Default false. */
  debug?: boolean;
  /** Optional custom backend instances (advanced). */
  backends?: {
    bci?: unknown;
    robot?: unknown;
  };
}
