import { describe, it, expect, beforeEach } from "vitest";
import {
  NeuraRoboBridge,
  Ros2TopicBackend,
  MemoryRos2Client,
  buildBlackBox,
  compareBlackBoxes,
  clearSkills,
  registerBuiltinSkills,
} from "../src/index.js";
import type { SessionRecording } from "../src/index.js";

describe("ROS2 topic backend + black-box diff", () => {
  beforeEach(() => {
    clearSkills();
    registerBuiltinSkills();
  });

  it("publishes estop and trajectory envelopes", async () => {
    const client = new MemoryRos2Client();
    const robot = new Ros2TopicBackend({ client });
    const bridge = new NeuraRoboBridge({
      bciBackend: "manual",
      backends: { robot },
      logLevel: "silent",
      safety: { minCommandIntervalMs: 0 },
      skills: { enabled: false },
    });

    await bridge.connect();
    await bridge.enableControl();
    bridge.injectIntention({
      kind: "home",
      confidence: 0.95,
    });
    await new Promise((r) => setTimeout(r, 20));
    bridge.emergencyStop();

    const topics = client.published.map((m) => m.topic);
    expect(topics.some((t) => t.includes("arm_trajectory") || t.includes("robot_command"))).toBe(
      true
    );
    expect(topics.some((t) => t.includes("estop"))).toBe(true);

    await bridge.disconnect();
    bridge.dispose();
  });

  it("compareBlackBoxes detects command kind differences", () => {
    const base: SessionRecording = {
      version: 1,
      id: "s1",
      startedAt: 1000,
      endedAt: 2000,
      events: [
        {
          t: 10,
          type: "intention",
          intention: {
            id: "i1",
            kind: "home",
            confidence: 0.9,
            timestamp: 1010,
          },
        },
        {
          t: 20,
          type: "command",
          command: {
            id: "c1",
            kind: "home",
            timestamp: 1020,
            intentionId: "i1",
          },
        },
      ],
    };
    const a = buildBlackBox(base);
    const bRec: SessionRecording = {
      ...base,
      id: "s2",
      events: [
        ...base.events,
        {
          t: 30,
          type: "command",
          command: {
            id: "c2",
            kind: "stop",
            timestamp: 1030,
            forced: true,
          },
        },
      ],
    };
    const b = buildBlackBox(bRec);
    const diff = compareBlackBoxes(b, a);
    expect(diff.equivalent).toBe(false);
    expect(diff.commandsOnlyInA).toContain("stop");
  });

  it("registers ros2-topics builtin id", async () => {
    const bridge = new NeuraRoboBridge({
      bciBackend: "manual",
      robotBackend: "ros2-topics",
      logLevel: "silent",
      skills: { enabled: false },
    });
    await bridge.connect();
    expect(bridge.getRobotBackend().id).toBe("ros2-topics");
    await bridge.disconnect();
    bridge.dispose();
  });
});
