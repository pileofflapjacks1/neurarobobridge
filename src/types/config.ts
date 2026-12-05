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
