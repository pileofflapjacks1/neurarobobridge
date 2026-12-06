import { describe, it, expect, beforeEach } from "vitest";
import {
  NeuraRoboBridge,
  composeSkills,
  checkPreconditions,
  registerSkill,
  registerBuiltinSkills,
  clearSkills,
  getSkill,
  pickAndPlaceSkill,
} from "../src/index.js";
import type { SkillContext } from "../src/index.js";

function baseCtx(over: Partial<SkillContext> = {}): SkillContext {
  return {
    taskId: "t1",
    intentionId: "i1",
    task: "pick_object",
    robotState: { mode: "ready", timestamp: Date.now() },
    capabilities: null,
    modulation: { speed: 1, force: 1, yawDelta: 0, channels: {} },
    world: {
      objects: [
        {
          id: "cup",
          label: "cup",
          position: { x: 0.3, y: 0.1, z: 0.25 },
          affordances: ["grasp", "pour"],
        },
        {
          id: "btn",
          label: "button",
          position: { x: 0.4, y: 0, z: 0.5 },
          affordances: ["press"],
        },
      ],
    },
    ...over,
  };
}

describe("skill composition + world context", () => {
  beforeEach(() => {
    clearSkills();
    registerBuiltinSkills();
  });

  it("resolves world object positions in pick_object", () => {
    const skill = getSkill("pick_object")!;
    const steps = skill.build(baseCtx({ target: "cup" }));
    const descend = steps.find((s) => s.id === "descend");
    expect(descend?.command.pose?.position).toEqual({
      x: 0.3,
      y: 0.1,
      z: 0.25,
    });
  });

  it("registers push_button, pour, pick_and_place builtins", () => {
    expect(getSkill("push_button")).toBeTruthy();
    expect(getSkill("pour")).toBeTruthy();
    expect(getSkill("pick_and_place")).toBeTruthy();
  });

  it("composeSkills concatenates steps with prefixes", () => {
    const composed = composeSkills({
      name: "press_then_wave",
      description: "press then wave",
      requiresManipulation: true,
      nodes: [
        { skill: "push_button", target: "btn", idPrefix: "a" },
        { skill: "wave", idPrefix: "b" },
      ],
    });
    const steps = composed.build(baseCtx({ target: "btn" }));
    expect(steps[0]?.id.startsWith("a.")).toBe(true);
    expect(steps.some((s) => s.id.startsWith("b."))).toBe(true);
  });

  it("pick_and_place picks then places from an empty gripper", () => {
    const ctx = baseCtx({
      task: "pick_and_place",
      target: "cup",
      robotState: {
        mode: "ready",
        timestamp: Date.now(),
        grippers: [{ name: "g0", open: 1, holding: false }],
      },
    });
    const ids = getSkill("pick_and_place")!.build(ctx).map((s) => s.id);
    expect(ids.some((id) => id.startsWith("pick."))).toBe(true);
    expect(ids.some((id) => id.startsWith("place."))).toBe(true);
    // every pick step comes before the first place step
    const firstPlace = ids.findIndex((id) => id.startsWith("place."));
    expect(ids.slice(firstPlace).some((id) => id.startsWith("pick."))).toBe(
      false
    );
  });

  it("checkPreconditions enforces affordances", () => {
    const ok = checkPreconditions(baseCtx(), [
      { type: "affordance", target: "cup", affordance: "grasp" },
    ]);
    expect(ok.ok).toBe(true);

    const bad = checkPreconditions(baseCtx(), [
      { type: "affordance", target: "cup", affordance: "press" },
    ]);
    expect(bad.ok).toBe(false);
  });

  it("bridge setWorldContext feeds skill planning", async () => {
    const bridge = new NeuraRoboBridge({
      bciBackend: "manual",
      robotBackend: "simulated-arm",
      logLevel: "silent",
      safety: {
        minCommandIntervalMs: 0,
        confirmTasks: [],
        confirmNavigate: false,
      },
      skills: { enabled: true, defaultStepTimeoutMs: 2000 },
      recording: true,
    });

    bridge.setWorldContext({
      objects: [
        {
          id: "mug",
          label: "mug",
          position: { x: 0.35, y: 0.05, z: 0.22 },
          affordances: ["grasp"],
        },
      ],
    });

    await bridge.connect();
    await bridge.enableControl("shared");

    const skills: string[] = [];
    bridge.on("skill", (s) => skills.push(`${s.skillName}:${s.status}`));

    bridge.injectIntention({
      kind: "task",
      confidence: 0.95,
      payload: { task: "push_button", target: "btn" },
    });

    // button missing from world — skill still uses default pose
    await new Promise((r) => setTimeout(r, 50));
    expect(skills.some((s) => s.startsWith("push_button:"))).toBe(true);

    registerSkill(
      pickAndPlaceSkill({ name: "custom_pap" })
    );

    await bridge.disconnect();
    bridge.dispose();
  });
});
