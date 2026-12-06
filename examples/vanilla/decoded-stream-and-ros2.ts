/**
 * High-impact path demo:
 * motor-cortex-shaped samples → safety → skills (world-aware) → ROS 2 envelopes
 *
 *   npm run example:stream
 */
import {
  NeuraRoboBridge,
  DecodedIntentStreamBackend,
  Ros2TopicBackend,
  MemoryRos2Client,
} from "../../src/index.js";

async function main() {
  const bci = new DecodedIntentStreamBackend({ sourceLabel: "lab-decoder" });
  const rosClient = new MemoryRos2Client();
  const robot = new Ros2TopicBackend({ client: rosClient });

  const bridge = new NeuraRoboBridge({
    backends: { bci, robot },
    logLevel: "info",
    safety: {
      minConfidence: 0.7,
      minCommandIntervalMs: 0,
      confirmTasks: [],
      confirmNavigate: false,
    },
    skills: { enabled: true },
    recording: true,
    policies: {
      noFreeMoveDuringSkill: true,
    },
  });

  bridge.setWorldContext({
    objects: [
      {
        id: "cup",
        label: "cup",
        position: { x: 0.32, y: 0.08, z: 0.24 },
        affordances: ["grasp", "pour"],
      },
      {
        id: "btn",
        label: "call_button",
        position: { x: 0.42, y: 0.0, z: 0.55 },
        affordances: ["press"],
      },
    ],
  });

  bridge.on("intention", (i) =>
    console.log("intention", i.kind, i.confidence.toFixed(2), i.meta?.goalMode ?? "")
  );
  bridge.on("command", (c) => console.log("command", c.kind));
  bridge.on("skill", (s) => console.log("skill", s.skillName, s.status, s.message));

  await bridge.connect();
  await bridge.enableControl("shared");

  // Absolute goal (teleportation-style destination prediction)
  bci.pushSample({
    confidence: 0.92,
    quality: 0.85,
    handGoal: { x: 0.2, y: 0.1, z: 0.4 },
  });

  // Semantic task with world target
  bci.pushSample({
    confidence: 0.9,
    task: "push_button",
    target: "btn",
  });

  await new Promise((r) => setTimeout(r, 1200));

  console.log("\nROS envelopes published:");
  for (const m of rosClient.published.slice(0, 8)) {
    console.log(`  ${m.topic}  (${m.type})`);
  }

  const box = bridge.exportBlackBox({ stop: true, meta: { run: "stream-demo" } });
  console.log("\nBlack-box summary:", box.summary);
  console.log(box.whyItMoved.slice(0, 3).map((w) => w.summary).join("\n"));

  await bridge.disconnect();
  bridge.dispose();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
