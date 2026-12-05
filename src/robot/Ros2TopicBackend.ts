/**
 * ROS 2 topic-shaped robot backend (dependency-free).
 *
 * Maps RobotCommand → standardized message envelopes that a thin rclnodejs /
 * rosbridge adapter can publish. Core stays browser-safe: no ROS libs here.
 *
 * Wire a real client by implementing `Ros2Client` and passing it in config.
 */

import type { RobotBackend } from "./types.js";
import type { RobotCommand, RobotState } from "../types/robot.js";
import type { RobotCapabilities } from "../types/capabilities.js";
import { armCapabilities } from "../types/capabilities.js";
import type { Logger } from "../core/Logger.js";
import { createId } from "../core/id.js";

/** One outbound ROS-shaped message. */
export interface Ros2Message {
  id: string;
  topic: string;
  type: string;
  stamp: number;
  payload: Record<string, unknown>;
}

export interface Ros2Client {
  publish(message: Ros2Message): void | Promise<void>;
  /** Optional joint / odom feedback → RobotState patches. */
  onFeedback?(handler: (state: Partial<RobotState>) => void): () => void;
  connect?(): Promise<void>;
  disconnect?(): Promise<void>;
}

/** Default topic map (override via config). */
export interface Ros2TopicMap {
  command: string;
  trajectory: string;
  gripper: string;
  navigate: string;
  stop: string;
  estop: string;
}

export const DEFAULT_ROS2_TOPICS: Ros2TopicMap = {
  command: "/nrb/robot_command",
  trajectory: "/nrb/arm_trajectory",
  gripper: "/nrb/gripper_cmd",
  navigate: "/nrb/navigate_goal",
  stop: "/nrb/stop",
  estop: "/nrb/estop",
};

/** In-memory client that records publishes for tests / dry-run. */
export class MemoryRos2Client implements Ros2Client {
  readonly published: Ros2Message[] = [];
  private feedbackHandlers = new Set<(s: Partial<RobotState>) => void>();

  publish(message: Ros2Message): void {
    this.published.push(message);
  }

  onFeedback(handler: (state: Partial<RobotState>) => void): () => void {
    this.feedbackHandlers.add(handler);
    return () => this.feedbackHandlers.delete(handler);
  }

  /** Test helper: simulate joint/state feedback. */
  emitFeedback(state: Partial<RobotState>): void {
    for (const h of this.feedbackHandlers) h(state);
  }

  clear(): void {
    this.published.length = 0;
  }
}

export interface Ros2TopicBackendConfig {
  client?: Ros2Client;
  topics?: Partial<Ros2TopicMap>;
  /** Capabilities advertised to the bridge. Default: arm-like. */
  capabilities?: RobotCapabilities;
  frameId?: string;
}

export class Ros2TopicBackend implements RobotBackend {
  readonly id = "ros2-topics";
  readonly name = "ROS 2 Topic Bridge (dry-run / adapter)";

  private connected = false;
  private state: RobotState = {
    mode: "disconnected",
    timestamp: Date.now(),
    message: "ros2-topics idle",
  };
  private handlers = new Set<(s: RobotState) => void>();
  private unsubFeedback: (() => void) | null = null;
  readonly client: Ros2Client;
  private readonly topics: Ros2TopicMap;
  private readonly caps: RobotCapabilities;
  private readonly frameId: string;

  constructor(
    config: Ros2TopicBackendConfig = {},
    private log?: Logger
  ) {
    this.client = config.client ?? new MemoryRos2Client();
    this.topics = { ...DEFAULT_ROS2_TOPICS, ...(config.topics ?? {}) };
    this.caps = config.capabilities ?? armCapabilities("ros2-topics");
    this.frameId = config.frameId ?? "base_link";
  }

  async connect(): Promise<void> {
    await this.client.connect?.();
    if (this.client.onFeedback) {
      this.unsubFeedback = this.client.onFeedback((patch) => {
        this.state = {
          ...this.state,
          ...patch,
          timestamp: Date.now(),
        };
        this.emit();
      });
    }
    this.connected = true;
    this.state = {
      mode: "ready",
      timestamp: Date.now(),
      message: "ros2-topics connected (publish envelopes only until client wired)",
    };
    this.emit();
    this.log?.info("ROS 2 topic backend connected");
  }

  async disconnect(): Promise<void> {
    this.unsubFeedback?.();
    this.unsubFeedback = null;
    await this.client.disconnect?.();
    this.connected = false;
    this.state = { mode: "disconnected", timestamp: Date.now() };
    this.emit();
  }

  isConnected(): boolean {
    return this.connected;
  }

  getCapabilities(): RobotCapabilities {
    return this.caps;
  }

  async execute(command: RobotCommand): Promise<void> {
    if (!this.connected && command.kind !== "estop") {
      this.log?.warn("ROS 2 backend execute while disconnected", command.kind);
    }

    const envelopes = this.mapCommand(command);
    for (const msg of envelopes) {
      await this.client.publish(msg);
    }

    this.state = {
      ...this.state,
      lastCommandId: command.id,
      mode:
        command.kind === "estop"
          ? "estop"
          : command.kind === "stop"
            ? "ready"
            : "moving",
      timestamp: Date.now(),
      message: `published ${envelopes.length} ROS envelope(s) for ${command.kind}`,
    };
    this.emit();

    // Dry-run: immediately settle to ready unless estop latched
    if (command.kind !== "estop" && this.state.mode === "moving") {
      this.state = { ...this.state, mode: "ready", timestamp: Date.now() };
      this.emit();
    }
  }

  getState(): RobotState {
    return this.state;
  }

  onState(handler: (s: RobotState) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  emergencyStop(): void {
    void this.execute({
      id: createId("cmd"),
      kind: "estop",
      timestamp: Date.now(),
      forced: true,
    });
  }

  /** Inspect last messages when using MemoryRos2Client. */
  getPublished(): Ros2Message[] {
    return this.client instanceof MemoryRos2Client
      ? [...this.client.published]
      : [];
  }

  private mapCommand(command: RobotCommand): Ros2Message[] {
    const stamp = Date.now();
    const base = {
      commandId: command.id,
      intentionId: command.intentionId,
      forced: command.forced ?? false,
      frame_id: this.frameId,
    };

    switch (command.kind) {
      case "estop":
        return [
          msg(this.topics.estop, "std_msgs/Bool", stamp, {
            ...base,
            data: true,
          }),
          msg(this.topics.stop, "std_msgs/Empty", stamp, base),
        ];
      case "stop":
        return [msg(this.topics.stop, "std_msgs/Empty", stamp, base)];
      case "set_gripper":
        return [
          msg(this.topics.gripper, "nrb_msgs/GripperCommand", stamp, {
            ...base,
            position: command.gripper ?? 1,
          }),
        ];
      case "navigate":
        return [
          msg(this.topics.navigate, "geometry_msgs/PoseStamped", stamp, {
            ...base,
            position: command.goal ?? command.pose?.position,
            yaw: command.yaw,
            speed: command.speed,
          }),
        ];
      case "move_to":
      case "move_delta":
      case "home":
        return [
          msg(this.topics.trajectory, "nrb_msgs/ArmGoal", stamp, {
            ...base,
            kind: command.kind,
            position: command.pose?.position,
            joints: command.joints,
            speed: command.speed,
            relative: command.kind === "move_delta",
          }),
          msg(this.topics.command, "nrb_msgs/RobotCommand", stamp, {
            ...base,
            kind: command.kind,
            pose: command.pose,
            joints: command.joints,
            speed: command.speed,
          }),
        ];
      default:
        return [
          msg(this.topics.command, "nrb_msgs/RobotCommand", stamp, {
            ...base,
            kind: command.kind,
            pose: command.pose,
            goal: command.goal,
            gripper: command.gripper,
            task: command.task,
            speed: command.speed,
          }),
        ];
    }
  }

  private emit(): void {
    for (const h of this.handlers) h(this.state);
  }
}

function msg(
  topic: string,
  type: string,
  stamp: number,
  payload: Record<string, unknown>
): Ros2Message {
  return {
    id: createId("ros"),
    topic,
    type,
    stamp,
    payload,
  };
}
