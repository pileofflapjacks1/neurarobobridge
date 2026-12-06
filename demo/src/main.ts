/**
 * NeuraRoboBridge hosted browser demo (Vercel).
 * Simulator-only · computer-side · not affiliated with Neuralink / Optimus.
 */

import {
  NeuraRoboBridge,
  registerSkill,
  composeSkills,
  getSkill,
  Ros2TopicBackend,
  MemoryRos2Client,
  baseToWorld,
  basePoseOf,
  type RobotState,
  type DroneTelemetry,
  type SimulatedDroneBackend,
  type ActiveSkill,
  type ControlMode,
  type PendingConfirmation,
  type RobotCommand,
  type SkillDefinition,
  type ProximityCapsule,
  type Zone3,
  type Ros2Message,
} from "neurarobobridge";
import { RobotViz, type DroneEnvelope, type VizContext, type VizMode } from "./viz";
import { IntentTelemetry, type ChainStep, type Ros2Line } from "./telemetry";
import "./styles.css";

const hangSkill: SkillDefinition = {
  name: "demo_hang",
  description: "Demo skill that hangs until step timeout",
  build: () => [
    {
      id: "hang",
      label: "Simulated stuck step",
      timeoutMs: 700,
      command: { kind: "home" },
    },
  ],
};
registerSkill(hangSkill);

/** Composed demo chain: pick → place → wave, registered per click with base-relative targets. */
const CHAIN_SKILL = "pick_place_wave";

/** Shared by the bridge config and the telemetry panel's threshold / SLO lines. */
const MIN_CONFIDENCE = 0.75;
const LATENCY_SLO = { maxGateMs: 40, maxEndToEndMs: 250 };

const app = document.querySelector<HTMLDivElement>("#app")!;

app.innerHTML = `
  <div class="banner">
    <strong>Simulator demo only — not a Neuralink connection.</strong>
    This is computer-side middleware (intentions → safe robot commands).
    You cannot attach a real implant to this app or the GitHub repo.
    Not implant firmware, not a medical device, not affiliated with Neuralink, Tesla, or Optimus.
    <a href="https://github.com/pileofflapjacks1/neurarobobridge#faq--can-i-connect-my-neuralink" target="_blank" rel="noreferrer">FAQ: Can I connect my Neuralink?</a>
  </div>

  <div id="helpBanner" class="help-banner" role="alert">
    <strong>needs_help</strong> — <span id="helpText">Skill timed out. Recovery: stop + open gripper.</span>
    <div class="help-actions">
      <button type="button" id="btnHelpDismiss">Dismiss</button>
      <button type="button" id="btnHelpHome">Home</button>
      <button type="button" id="btnHelpExport">Export black-box</button>
    </div>
  </div>

  <div id="confirmBanner" class="confirm-banner" role="alert">
    <strong>Confirm</strong> — <span id="confirmText">High-risk task is waiting.</span>
    <div class="help-actions">
      <button type="button" id="btnConfirm" class="primary">Confirm</button>
      <button type="button" id="btnReject">Reject</button>
    </div>
  </div>

  <header class="top">
    <div class="brand">
      <svg class="logo" viewBox="0 0 40 40" aria-hidden="true">
        <defs>
          <linearGradient id="lg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="#a594ff"/><stop offset="1" stop-color="#3dd6c6"/>
          </linearGradient>
        </defs>
        <rect x="1" y="1" width="38" height="38" rx="10" fill="#0d1520" stroke="url(#lg)" stroke-width="1.5"/>
        <path d="M8 20 h4 l2 -5 l3 10 l2 -5 h3" fill="none" stroke="#a594ff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M24 28 L28 18 L33 22" fill="none" stroke="#3dd6c6" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="28" cy="18" r="2.2" fill="#3dd6c6"/><circle cx="24" cy="28" r="2.2" fill="#3dd6c6"/>
      </svg>
      <div>
        <h1>NeuraRoboBridge</h1>
        <p class="tagline">Neural intention <span class="arrow">→</span> safety layer <span class="arrow">→</span> simulated robot</p>
      </div>
    </div>
    <div class="header-links">
      <a href="https://github.com/pileofflapjacks1/neurarobobridge" target="_blank" rel="noreferrer">GitHub</a>
      <a href="https://neurabeach.vercel.app/projects/neurarobobridge" target="_blank" rel="noreferrer">NeuraBeach</a>
      <a href="https://neurabeach.vercel.app/collections/col-neura-suite" target="_blank" rel="noreferrer">Neura Suite</a>
    </div>
  </header>

  <div class="layout">
    <aside class="panel">
      <h2>Session</h2>
      <div class="row">
        <button id="btnConnect" class="primary" type="button">Connect</button>
        <button id="btnEnable" type="button" disabled>Enable control</button>
        <button id="btnDisable" type="button" disabled>Disable</button>
      </div>
      <div class="row">
        <button id="btnEstop" class="danger" type="button" disabled>E-STOP</button>
        <button id="btnClear" type="button" disabled>Clear E-Stop</button>
      </div>

      <div class="section-gap">
        <h2>Robot backend</h2>
        <div class="row">
          <button id="btnArm" class="active" type="button">Simulated arm</button>
          <button id="btnHumanoid" type="button">Simulated humanoid</button>
          <button id="btnDrone" type="button">Simulated drone</button>
        </div>
        <p class="hint">Switching robot reconnects the bridge (control resets).</p>
      </div>

      <div class="section-gap">
        <h2>Mode</h2>
        <div class="row" id="modeRow">
          <button type="button" data-mode="supervised" disabled>Supervised</button>
          <button type="button" data-mode="shared" disabled>Shared</button>
          <button type="button" data-mode="teleop" disabled>Teleop</button>
        </div>
      </div>

      <div class="section-gap">
        <h2>Skills (shared autonomy)</h2>
        <div id="droneControls" hidden>
          <div class="row">
            <button type="button" class="drone-cmd" data-drone="arm" disabled>Arm</button>
            <button type="button" class="drone-cmd" data-drone="take_off" disabled>Take off</button>
            <button type="button" class="drone-cmd" data-drone="land" disabled>Land</button>
            <button type="button" class="drone-cmd" data-drone="disarm" disabled>Disarm</button>
          </div>
          <div class="row">
            <button type="button" class="drone-cmd" data-drone="go_to" disabled>Waypoint</button>
            <button type="button" class="drone-cmd" data-drone="hover" disabled>Hover</button>
            <button type="button" class="drone-cmd" data-drone="return_home" disabled>Return home</button>
            <button type="button" class="drone-cmd" data-drone="battery" disabled>Low battery (sim)</button>
          </div>
          <p class="hint">
            Arm, then Take off: it waits for confirm, climbs to 1.5 m and hovers. Waypoint flies between two
            goals at the current altitude (confirm). ↑/↓ climb and descend; the other arrows fly 0.4 m.
            The envelope rejects goals above the 3 m ceiling, below the 0.5 m floor, outside the cage,
            through the tree's 3D keep-out volume, or within reach of the operator.
            E-stop and low battery hover, then land. Simulated quadrotor — no real flight controller.
          </p>
        </div>
        <div class="row manip-skills">
          <button type="button" class="skill" data-skill="pick_object" disabled>Pick object</button>
          <button type="button" class="skill" data-skill="place_object" disabled>Place</button>
          <button type="button" class="skill" data-skill="wave" disabled>Wave</button>
          <button type="button" class="skill" data-skill="home" data-kind="home" disabled>Home</button>
        </div>
        <div class="row manip-skills">
          <button type="button" class="skill" data-skill="${CHAIN_SKILL}" disabled>Pick → place → wave (chain)</button>
        </div>
        <div id="humanoidSkills" hidden>
          <div class="row">
            <button type="button" class="skill humanoid-skill" data-skill="go_to" disabled>Go to</button>
            <button type="button" class="skill humanoid-skill" data-skill="follow_me" disabled>Follow me</button>
            <button type="button" class="skill humanoid-skill" data-skill="hand_over" disabled>Hand over</button>
            <button type="button" class="skill humanoid-skill" data-skill="open_door" disabled>Open door</button>
          </div>
          <p class="hint">
            Go to walks between two goals. Follow me steps one meter ahead of the base.
            Hand over presents the gripper. Open door reaches a handle, pulls, and lets go.
            All four wait for confirm in Supervised and Shared. Teleop runs them immediately.
            The arm keeps pick, place, wave, and home.
          </p>
        </div>
        <div class="row">
          <button type="button" id="btnCancel" disabled>Cancel skill</button>
          <button type="button" id="btnSlower" disabled>Slower</button>
          <button type="button" id="btnFaster" disabled>Faster</button>
        </div>
        <div class="row">
          <button type="button" id="btnForceTimeout" class="danger" disabled>Force step timeout</button>
        </div>
        <p class="hint">Force timeout demos <code>needs_help</code> + safe-fail recovery (stop + open gripper).</p>
        <div id="skillStatus" class="status-block">No active skill</div>
        <div class="progress" aria-hidden="true"><i id="skillBar"></i></div>
      </div>

      <div class="section-gap">
        <h2>Audit</h2>
        <div class="row">
          <button type="button" id="btnExportJson" disabled>Export black-box JSON</button>
          <button type="button" id="btnExportText" disabled>Export report (.txt)</button>
        </div>
        <p class="hint">Downloads a session black-box: commands, safety, and “why it moved”.</p>
      </div>

      <div class="section-gap">
        <h2>Manual intentions</h2>
        <div class="row">
          <button type="button" class="intent" data-kind="grasp" disabled>Grasp</button>
          <button type="button" class="intent" data-kind="release" disabled>Release</button>
          <button type="button" class="intent" data-kind="stop" disabled>Stop</button>
        </div>
        <div class="row">
          <button type="button" class="intent" data-kind="move" data-dir="left" disabled>←</button>
          <button type="button" class="intent" data-kind="move" data-dir="up" disabled>↑</button>
          <button type="button" class="intent" data-kind="move" data-dir="down" disabled>↓</button>
          <button type="button" class="intent" data-kind="move" data-dir="right" disabled>→</button>
          <button type="button" class="intent" data-kind="move" data-dir="forward" disabled>Fwd</button>
          <button type="button" class="intent" data-kind="move" data-dir="back" disabled>Back</button>
        </div>
        <div class="row">
          <button type="button" id="btnLowConf" disabled>Low confidence (reject)</button>
          <button type="button" id="btnKeepOut" disabled>Keep-out goal (policy)</button>
        </div>
        <div class="row">
          <button type="button" id="btnNearHuman" disabled>Near human (proximity)</button>
          <button type="button" id="btnBurst" disabled>Mixed-confidence burst</button>
        </div>
        <p class="hint">
          Keys: <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> move ·
          <kbd>G</kbd> grasp · <kbd>R</kbd> release · <kbd>H</kbd> home ·
          <kbd>Space</kbd> stop · <kbd>Esc</kbd> e-stop
        </p>
      </div>

      <div class="section-gap">
        <h2>Status</h2>
        <div class="chip-row" id="chips"></div>
        <div id="latencyText" class="status-block" style="margin-top:0.6rem">Latency: —</div>
        <div id="statusText" class="status-block" style="margin-top:0.4rem">Disconnected</div>
      </div>
    </aside>

    <section class="panel">
      <div class="viz-head">
        <h2>Visualization</h2>
        <div class="seg" role="group" aria-label="View">
          <button type="button" id="btnVizScene" class="active">Scene 2.5D</button>
          <button type="button" id="btnVizSchema">Top-down</button>
        </div>
      </div>
      <div class="viz-wrap"><canvas id="viz" aria-label="Robot simulator view"></canvas></div>
      <p class="hint viz-caption">
        Generic simulated robots and a simulated operator — not affiliated with Optimus, Neuralink, or any commercial product.
        Purple pulses are intentions; red ones were rejected by the safety layer.
      </p>
      <div class="section-gap telemetry" id="telemetry"></div>
      <div class="section-gap">
        <h2>Event log</h2>
        <div id="log"></div>
      </div>
    </section>
  </div>

  <footer class="foot">
    Part of <a href="https://neurabeach.vercel.app/collections/col-neura-suite" target="_blank" rel="noreferrer">Joe’s Neura Suite</a>
    · Companion to Neurabridge (app intents) · MIT ·
    <a href="https://github.com/pileofflapjacks1/neurarobobridge" target="_blank" rel="noreferrer">Source</a>
  </footer>
`;

// ─── DOM refs ──────────────────────────────────────────────
const logEl = $("#log");
const statusText = $("#statusText");
const chipsEl = $("#chips");
const skillStatus = $("#skillStatus");
const skillBar = $("#skillBar") as HTMLElement;
const canvas = $("#viz") as HTMLCanvasElement;
const viz = new RobotViz(canvas);
new ResizeObserver(() => viz.resize()).observe(canvas);

const btnConnect = $("#btnConnect") as HTMLButtonElement;
const btnEnable = $("#btnEnable") as HTMLButtonElement;
const btnDisable = $("#btnDisable") as HTMLButtonElement;
const btnEstop = $("#btnEstop") as HTMLButtonElement;
const btnClear = $("#btnClear") as HTMLButtonElement;
const btnArm = $("#btnArm") as HTMLButtonElement;
const btnHumanoid = $("#btnHumanoid") as HTMLButtonElement;
const btnDrone = $("#btnDrone") as HTMLButtonElement;
const droneControls = $("#droneControls");
const btnCancel = $("#btnCancel") as HTMLButtonElement;
const btnSlower = $("#btnSlower") as HTMLButtonElement;
const btnFaster = $("#btnFaster") as HTMLButtonElement;
const btnLowConf = $("#btnLowConf") as HTMLButtonElement;
const btnKeepOut = $("#btnKeepOut") as HTMLButtonElement;
const btnNearHuman = $("#btnNearHuman") as HTMLButtonElement;
const btnBurst = $("#btnBurst") as HTMLButtonElement;
const telemetry = new IntentTelemetry($("#telemetry"), {
  minConfidence: MIN_CONFIDENCE,
  ...LATENCY_SLO,
});
const latencyText = $("#latencyText");
const btnForceTimeout = $("#btnForceTimeout") as HTMLButtonElement;
const btnExportJson = $("#btnExportJson") as HTMLButtonElement;
const btnExportText = $("#btnExportText") as HTMLButtonElement;
const helpBanner = $("#helpBanner");
const helpText = $("#helpText");
const btnHelpDismiss = $("#btnHelpDismiss") as HTMLButtonElement;
const btnHelpHome = $("#btnHelpHome") as HTMLButtonElement;
const btnHelpExport = $("#btnHelpExport") as HTMLButtonElement;
const btnVizScene = $("#btnVizScene") as HTMLButtonElement;
const btnVizSchema = $("#btnVizSchema") as HTMLButtonElement;
const humanoidSkills = $("#humanoidSkills");
const confirmBanner = $("#confirmBanner");
const confirmText = $("#confirmText");
const btnConfirm = $("#btnConfirm") as HTMLButtonElement;
const btnReject = $("#btnReject") as HTMLButtonElement;

function $<T extends HTMLElement = HTMLElement>(sel: string): T {
  return app.querySelector(sel) as T;
}

// ─── State ─────────────────────────────────────────────────
/**
 * Caregiver proxy: goals inside radius + clearance are blocked, the soft shell clamps speed.
 * The arm's caregiver sits inside its reach so the policy has something to do.
 * The humanoid's stands clear of its start pose, the Go to goals, and the operator.
 */
type DemoBackend = "simulated-arm" | "simulated-humanoid" | "simulated-drone";

function humanProximityFor(backend: DemoBackend): ProximityCapsule[] {
  if (backend === "simulated-drone") {
    // Flight paths must clear the operator by a full meter (drone humanClearance).
    return [
      {
        id: "operator",
        center: { x: -2.0, y: -0.3, z: 0.9 },
        radius: 0.3,
        minClearance: DRONE_ENVELOPE.humanClearance,
        softRadius: 0.3 + DRONE_ENVELOPE.humanClearance + 0.5,
        maxSpeed: 0.3,
      },
    ];
  }
  const center =
    backend === "simulated-arm" ? { x: 0.15, y: -0.35, z: 0.55 } : { x: -0.7, y: -0.75, z: 0.55 };
  return [
    {
      id: "caregiver",
      center,
      radius: 0.22,
      minClearance: 0.12,
      softRadius: 0.55,
      maxSpeed: 0.28,
    },
  ];
}

/** Keep-out zones: the policy blocks goals inside them and the viz draws the same boxes. */
const KEEP_OUT_ZONES: Zone3[] = [
  {
    id: "no-go-corner",
    min: { x: 0.55, y: 0.55, z: 0 },
    max: { x: 1.2, y: 1.2, z: 1.5 },
  },
];

/** Drone flight cage and envelope (geofence, floor, ceiling, speed, people clearance). */
const DRONE_FENCE: Zone3 = { id: "flight-cage", min: { x: -2.5, y: -2.5, z: 0 }, max: { x: 2.5, y: 2.5, z: 3 } };
const DRONE_ENVELOPE = {
  geofence: DRONE_FENCE,
  minAltitude: 0.5,
  maxAltitude: 3,
  maxSpeedMs: 1.2,
  humanClearance: 1,
  lowBatteryPercent: 25,
};
const DRONE_VIZ: DroneEnvelope = {
  fence: DRONE_FENCE,
  minAltitude: DRONE_ENVELOPE.minAltitude,
  maxAltitude: DRONE_ENVELOPE.maxAltitude,
};
/** A tree in the cage: a 3D keep-out volume the drone can only overfly above 2.2 m. */
const DRONE_KEEP_OUT: Zone3[] = [{ id: "tree", min: { x: 0.9, y: 0.8, z: 0 }, max: { x: 1.6, y: 1.6, z: 2.2 } }];
/** Waypoint goals the Waypoint button alternates between (altitude held). */
const DRONE_WAYPOINTS = [
  { x: 1.8, y: -1.0, z: 0 },
  { x: -0.6, y: 1.6, z: 0 },
];

function keepOutFor(backend: DemoBackend): Zone3[] {
  return backend === "simulated-drone" ? DRONE_KEEP_OUT : KEEP_OUT_ZONES;
}

let robotBackend: DemoBackend = "simulated-arm";
let bridge = createBridge();
let lastState: RobotState | null = null;
let modSpeed = 0.55;
let hangPatch: ((cmd: RobotCommand) => Promise<void> | void) | null = null;
let vizMode: VizMode = "scene";
/** Latest skill for the HUD; cleared a moment after it ends. */
let vizSkill: VizContext["skill"] = null;
let vizSkillClear = 0;
/** Base goal of the current go_to / follow_me, for the floor marker. */
let vizGoal: VizContext["goal"] = null;
let rafId = 0;
let pendingConfirmId: string | null = null;
/** Alternates Go to between two base goals so a second confirm walks again. */
let goToFlip = false;
/**
 * Dry-run ROS 2 mirror: every command the bridge issues is also mapped by a
 * Ros2TopicBackend into an in-memory client, so the panel can list the
 * envelopes a rosbridge / rclnodejs adapter would publish. Nothing is sent.
 */
let ros2Mirror = createRos2Mirror();
/** taskId of the skill shown in the chain strip. */
let chainTaskId: string | null = null;
let chainSteps: ChainStep[] = [];

function createBridge(): NeuraRoboBridge {
  const humanoid = robotBackend === "simulated-humanoid";
  const drone = robotBackend === "simulated-drone";
  return new NeuraRoboBridge({
    bciBackend: "manual",
    robotBackend,
    logLevel: "warn",
    recording: true,
    safety: {
      minConfidence: MIN_CONFIDENCE,
      maxIntentionsPerSecond: 20,
      minCommandIntervalMs: 40,
      enableEmergencyStop: true,
      watchdogTimeoutMs: 0, // interactive demo — no silent timeout
      // Arm stays immediate. Humanoid locomotion and contact tasks use the library confirm gate.
      // Drone: leaving the ground and flying to a waypoint ask first.
      confirmTasks: humanoid
        ? ["go_to", "follow_me", "hand_over", "open_door"]
        : drone
          ? ["take_off", "go_to"]
          : [],
      confirmNavigate: humanoid || drone,
      confirmTimeoutMs: 12_000,
      defaultControlMode: "supervised",
      maxIntentionAgeMs: 2000,
      maxTaskAgeMs: 5000,
      latencySlo: {
        ...LATENCY_SLO,
        emitFeedback: true,
        emitSafetyEvent: false,
      },
    },
    skills: {
      enabled: true,
      defaultStepDelayMs: 180,
      defaultStepTimeoutMs: 8000,
      skillTimeoutMs: 60_000,
      safeFailRecovery: true,
      needsHelpOnFailure: true,
    },
    policies: {
      keepOutZones: keepOutFor(robotBackend),
      humanProximity: humanProximityFor(robotBackend),
      noFreeMoveDuringSkill: true,
      noLocomotionWhileGrasping: robotBackend === "simulated-humanoid",
      ...(drone ? { drone: DRONE_ENVELOPE } : {}),
    },
    simulatedArm: { tickHz: 30 },
    simulatedHumanoid: { tickHz: 24 },
    simulatedDrone: {
      tickHz: 30,
      maxSpeedMs: 1.6,
      maxClimbMs: 0.9,
      landingSpeedMs: 0.5,
      takeoffAltitude: 1.5,
      drainFlyingPerSec: 0.2,
    },
  });
}

function createRos2Mirror(): { backend: Ros2TopicBackend; client: MemoryRos2Client; seen: number } {
  const client = new MemoryRos2Client();
  const backend = new Ros2TopicBackend({ client });
  void backend.connect();
  return { backend, client, seen: 0 };
}

async function mirrorToRos2(cmd: RobotCommand): Promise<void> {
  const mirror = ros2Mirror;
  await mirror.backend.execute(cmd);
  if (mirror !== ros2Mirror) return; // backend switched meanwhile
  const fresh = mirror.client.published.slice(mirror.seen);
  mirror.seen = mirror.client.published.length;
  // Keep the in-memory list bounded.
  if (mirror.client.published.length > 200) {
    mirror.client.clear();
    mirror.seen = 0;
  }
  telemetry.noteRos2(fresh.map(rosLine));
}

function rosLine(m: Ros2Message): Ros2Line {
  const p = m.payload as {
    kind?: unknown;
    position?: unknown;
    speed?: unknown;
    data?: unknown;
  };
  const parts: string[] = [];
  if (typeof p.kind === "string") parts.push(p.kind);
  if (typeof p.position === "number") parts.push(`grip=${p.position.toFixed(2)}`);
  else if (p.position && typeof p.position === "object") {
    const v = p.position as { x: number; y: number; z: number };
    parts.push(`(${v.x.toFixed(2)}, ${v.y.toFixed(2)}, ${v.z.toFixed(2)})`);
  }
  if (typeof p.speed === "number") parts.push(`v=${p.speed.toFixed(2)}`);
  if (p.data !== undefined) parts.push(`data=${String(p.data)}`);
  const task = (m.payload as { task?: { name?: unknown } }).task;
  if (task && typeof task.name === "string") parts.push(task.name);
  return { topic: m.topic, type: m.type, summary: parts.join(" "), stamp: m.stamp };
}

/** Rebuild the planned steps of a skill so the strip can show the whole chain up front. */
function previewSteps(s: ActiveSkill): ChainStep[] {
  try {
    const def = getSkill(s.skillName);
    const state = lastState ?? bridge.getRobotBackend().getState();
    const steps = def?.build({
      taskId: s.taskId,
      intentionId: s.intentionId,
      task: s.skillName,
      position: lastTaskPosition,
      robotState: state,
      capabilities: bridge.getCapabilities(),
      modulation: s.modulation,
      world: null,
    });
    if (steps && steps.length === s.stepCount) {
      return steps.map((st) => ({
        id: st.id,
        label: st.label ?? st.id,
        node: st.id.includes(".") ? st.id.split(".")[0]! : s.skillName,
      }));
    }
  } catch {
    /* fall through to generic slots */
  }
  return Array.from({ length: s.stepCount }, (_, k) => ({
    id: `step${k}`,
    label: `step ${k + 1}`,
    node: s.skillName,
  }));
}

function trackChain(s: ActiveSkill): void {
  if (s.taskId !== chainTaskId) {
    chainTaskId = s.taskId;
    chainSteps = previewSteps(s);
  }
  if (s.currentStepId) {
    const k = chainSteps.findIndex((st) => st.id === s.currentStepId);
    if (k >= 0 && chainSteps[k]!.label.startsWith("step ")) chainSteps[k]!.label = s.currentStepId;
  }
  telemetry.setChain({
    skill: s.skillName,
    status: s.status,
    steps: chainSteps,
    stepIndex: s.stepIndex,
  });
}

/** Last task position injected, so the chain preview builds with the same target. */
let lastTaskPosition: { x: number; y: number; z: number } | undefined;

function showNeedsHelp(message: string): void {
  helpText.textContent = message;
  helpBanner.classList.add("visible");
}

function hideNeedsHelp(): void {
  helpBanner.classList.remove("visible");
}

function describePending(p: PendingConfirmation): string {
  const payload = p.snapshot.payload as { position?: { x: number; y: number; z: number } } | undefined;
  const pos = payload?.position;
  const where = pos
    ? ` → (${pos.x.toFixed(2)}, ${pos.y.toFixed(2)}, ${pos.z.toFixed(2)})`
    : p.task === "follow_me"
      ? " → 1 m ahead of the base"
      : p.task === "take_off"
        ? ` → climb to ${Number((p.snapshot.payload as { params?: { altitude?: number } } | undefined)?.params?.altitude ?? 1.5).toFixed(1)} m`
        : "";
  const secs = Math.max(1, Math.ceil((p.expiresAt - Date.now()) / 1000));
  return `${p.task ?? p.kind}${where}. Confirm to run, or reject. Expires in ${secs}s.`;
}

function showConfirm(p: PendingConfirmation): void {
  pendingConfirmId = p.id;
  confirmText.textContent = describePending(p);
  confirmBanner.classList.add("visible");
  confirmBanner.scrollIntoView({ block: "nearest" });
}

function hideConfirm(): void {
  pendingConfirmId = null;
  confirmBanner.classList.remove("visible");
}

function downloadBlob(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function exportJson(): void {
  const box = bridge.exportBlackBox({
    meta: { source: "demo", robotBackend },
  });
  downloadBlob(
    `neurarobobridge-blackbox-${box.session.id}.json`,
    JSON.stringify(box, null, 2),
    "application/json"
  );
  log(`Exported black-box JSON (${box.summary.commandCount} cmds)`, "tag-ok");
}

function exportText(): void {
  const report = bridge.exportBlackBoxReport({
    meta: { source: "demo", robotBackend },
  });
  downloadBlob(
    `neurarobobridge-report-${Date.now()}.txt`,
    report,
    "text/plain"
  );
  log("Exported black-box text report", "tag-ok");
}

function wireBridge(b: NeuraRoboBridge): void {
  b.on("status", (e) => {
    log(`status ${e.status}${e.message ? ` — ${e.message}` : ""}`, "tag-ok");
    refreshUi();
  });
  b.on("controlMode", (e) => {
    log(`mode ${e.previous} → ${e.mode}`, "tag-skill");
    refreshUi();
  });
  b.on("intention", (i) => {
    log(`intention ${i.kind} conf=${i.confidence.toFixed(2)}`);
    viz.pulse(true, i.kind);
    telemetry.noteIntention(i);
  });
  b.on("command", (c) => {
    log(`command ${c.kind}`, "tag-ok");
    void mirrorToRos2(c);
  });
  b.on("intentionRejected", (i, r) => {
    log(`rejected ${i.kind}: ${r}`, "tag-warn");
    viz.pulse(false, i.kind);
    telemetry.noteRejected(i.id, r);
  });
  b.on("safetyEvent", (e) => {
    log(
      `safety ${e.reason}: ${e.message}`,
      e.severity === "critical" ? "tag-err" : "tag-warn"
    );
    // Point-goal proximity policy, or the drone's path-based airspace policy.
    const prox =
      /proximity capsule "([^"]+)"/.exec(e.message) ?? /Flight path passes .* from "([^"]+)"/.exec(e.message);
    if (prox?.[1]) viz.proximityBlocked(prox[1]);
  });
  b.on("skill", (s) => {
    updateSkillUi(s);
    trackVizSkill(s);
    trackChain(s);
    if (
      s.status === "running" ||
      s.status === "succeeded" ||
      s.status === "failed" ||
      s.status === "needs_help" ||
      s.status === "cancelled"
    ) {
      log(
        `skill ${s.skillName} [${s.status}] ${s.message}`,
        s.status === "failed" || s.status === "needs_help" ? "tag-err" : "tag-skill"
      );
    }
    if (s.status === "needs_help") {
      showNeedsHelp(
        `${s.message}${s.recoveryApplied ? " · recovery applied (stop + open gripper)" : ""}`
      );
    }
  });
  b.on("robotState", (s) => {
    lastState = s;
    // Pose readout tracks the sim tick. Chips stay on refreshUi so 24 Hz
    // state does not rebuild the whole sidebar.
    renderStatus();
  });
  b.on("pendingConfirm", (p) => {
    showConfirm(p);
    telemetry.noteAwaitingConfirm(p.intentionId);
  });
  b.on("feedback", (f) => {
    if (f.kind === "confirm_timeout") {
      if (b.getPendingConfirmations().length === 0) {
        hideConfirm();
        if (!vizSkill || vizSkill.status !== "running") vizGoal = null;
      }
      return;
    }
    if (f.kind === "needs_help") {
      showNeedsHelp(f.message);
      log(`needs_help: ${f.message}`, "tag-err");
      return;
    }
    if (f.kind === "latency") {
      log(`latency SLO: ${f.message}`, "tag-warn");
      return;
    }
    if (f.kind !== "task_progress") log(`feedback ${f.kind}: ${f.message}`, "tag-skill");
  });
  b.on("latency", (s) => {
    const e2e = s.endToEndMs !== undefined ? `${s.endToEndMs}ms e2e` : "—";
    const exec = s.executeMs !== undefined ? `${s.executeMs}ms exec` : "—";
    latencyText.textContent = `Latency: gate ${s.gateMs}ms · ${exec} · ${e2e}`;
    telemetry.noteLatency(s);
  });
  b.on("error", (e) => log(`error ${e.context}: ${e.error.message}`, "tag-err"));
}

wireBridge(bridge);

// ─── UI helpers ────────────────────────────────────────────
function log(msg: string, cls = ""): void {
  const line = document.createElement("div");
  line.className = `line ${cls}`.trim();
  line.textContent = `${new Date().toISOString().slice(11, 19)} ${msg}`;
  logEl.prepend(line);
  while (logEl.childElementCount > 200) logEl.lastChild?.remove();
}

function updateSkillUi(s: ActiveSkill | null): void {
  if (!s) {
    skillStatus.textContent = "No active skill";
    skillBar.style.width = "0%";
    return;
  }
  const help =
    s.needsHelp || s.status === "needs_help"
      ? ` · needs_help (${s.failureKind ?? "?"})`
      : "";
  skillStatus.textContent = `${s.skillName} · ${s.status}${help} · step ${Math.min(s.stepIndex + 1, s.stepCount)}/${s.stepCount}\n${s.message}`;
  skillBar.style.width = `${Math.round(s.progress * 100)}%`;
}

function trackVizSkill(s: ActiveSkill): void {
  window.clearTimeout(vizSkillClear);
  vizSkill = {
    name: s.skillName,
    status: s.status,
    progress: s.progress,
    step: s.stepIndex,
    steps: s.stepCount,
  };
  if (s.status !== "running") {
    vizGoal = null;
    vizSkillClear = window.setTimeout(() => {
      vizSkill = null;
    }, 2500);
  }
}

function refreshUi(): void {
  const connected = bridge.isConnected();
  const enabled = bridge.isControlEnabled();
  const estop = bridge.isEmergencyStopActive();
  const mode = bridge.getControlMode();

  btnConnect.disabled = connected;
  btnEnable.disabled = !connected || enabled || estop;
  btnDisable.disabled = !connected || (!enabled && mode === "disabled");
  btnEstop.disabled = !connected;
  btnClear.disabled = !connected || !estop;
  btnArm.disabled = false;
  btnHumanoid.disabled = false;
  btnDrone.disabled = false;
  btnCancel.disabled = !connected;
  btnSlower.disabled = !connected;
  btnFaster.disabled = !connected;
  btnLowConf.disabled = !connected;
  btnKeepOut.disabled = !connected;
  btnNearHuman.disabled = !connected;
  btnBurst.disabled = !connected;
  btnForceTimeout.disabled = !connected || !enabled;
  btnExportJson.disabled = !connected;
  btnExportText.disabled = !connected;

  app.querySelectorAll<HTMLButtonElement>(".intent, .skill, [data-mode]").forEach((el) => {
    el.disabled = !connected;
  });
  const humanoid = robotBackend === "simulated-humanoid";
  const drone = robotBackend === "simulated-drone";
  humanoidSkills.hidden = !humanoid;
  droneControls.hidden = !drone;
  // .row sets display, so the hidden attribute alone would not hide these.
  app.querySelectorAll<HTMLElement>(".manip-skills").forEach((el) => (el.style.display = drone ? "none" : ""));
  app.querySelectorAll<HTMLButtonElement>(".drone-cmd").forEach((el) => {
    el.disabled = !connected || !drone;
  });
  app.querySelectorAll<HTMLButtonElement>(".humanoid-skill").forEach((el) => {
    el.disabled = !connected || !humanoid;
  });

  app.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((el) => {
    el.classList.toggle("active", el.dataset.mode === mode);
  });

  btnArm.classList.toggle("active", robotBackend === "simulated-arm");
  btnHumanoid.classList.toggle("active", robotBackend === "simulated-humanoid");
  btnDrone.classList.toggle("active", robotBackend === "simulated-drone");

  renderStatus();

  const caps = bridge.getCapabilities();
  chipsEl.innerHTML = `
    <span class="chip ${connected ? "ok" : ""}">${connected ? "connected" : "disconnected"}</span>
    <span class="chip ${enabled ? "accent" : "warn"}">${enabled ? "control on" : "control off"}</span>
    <span class="chip ${estop ? "err" : ""}">${estop ? "E-STOP" : mode}</span>
    <span class="chip">${robotBackend.replace("simulated-", "")}</span>
    ${caps ? `<span class="chip">${caps.class}</span>` : ""}
  `;

}

function renderStatus(): void {
  const connected = bridge.isConnected();
  const enabled = bridge.isControlEnabled();
  const estop = bridge.isEmergencyStopActive();
  const mode = bridge.getControlMode();
  const pose = lastState?.pose?.position;
  const base = lastState?.basePose?.position;
  statusText.textContent = [
    `status: ${connected ? "connected" : "disconnected"}`,
    `control: ${enabled} · mode: ${mode} · estop: ${estop}`,
    `${robotBackend === "simulated-drone" ? "pos" : "ee"}: ${
      pose ? `(${pose.x.toFixed(2)}, ${pose.y.toFixed(2)}, ${pose.z.toFixed(2)})` : "—"
    }`,
    base && robotBackend !== "simulated-drone" ? `base: (${base.x.toFixed(2)}, ${base.y.toFixed(2)})` : "",
    droneLine(),
    lastState?.message ? `msg: ${lastState.message}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function droneLine(): string {
  const d = lastState?.meta?.drone as DroneTelemetry | undefined;
  if (!d) return "";
  return `drone: ${d.flightState}${d.armed ? " · armed" : ""} · alt ${d.altitude.toFixed(2)} m · batt ${d.battery.toFixed(0)}%${d.failsafe ? ` · ${d.failsafe} landing` : ""}`;
}

// ─── Canvas ────────────────────────────────────────────────
function paint(): void {
  const arm = robotBackend === "simulated-arm";
  const drone = robotBackend === "simulated-drone";
  const state: RobotState = lastState ?? {
    mode: "disconnected",
    pose: { position: arm ? { x: 0.35, y: 0, z: 0.35 } : drone ? { x: 0, y: 0, z: 0 } : { x: 0.3, y: 0.2, z: 1.0 } },
    basePose: arm ? undefined : { position: { x: 0, y: 0, z: 0 } },
    grippers: [{ name: "g", open: 1 }],
    timestamp: Date.now(),
  };
  const pending = bridge.isConnected() ? bridge.getPendingConfirmations()[0] : undefined;
  const vc: VizContext = {
    backend: robotBackend,
    connected: bridge.isConnected(),
    controlEnabled: bridge.isControlEnabled(),
    estop: bridge.isEmergencyStopActive(),
    skill: vizSkill,
    pending: pending ? { task: pending.task ?? pending.kind } : null,
    goal: vizGoal,
    proximity: humanProximityFor(robotBackend),
    keepOut: keepOutFor(robotBackend),
    droneEnvelope: drone ? DRONE_VIZ : null,
  };
  viz.draw(state, vc, vizMode);
}

/** False while the canvas is scrolled out of view; the loop then sleeps. */
let vizOnScreen = true;

function startPaintLoop(): void {
  cancelAnimationFrame(rafId);
  const tick = () => {
    // Nothing to see: stop until the canvas scrolls back in or the tab returns.
    if (!vizOnScreen || document.hidden) {
      rafId = 0;
      return;
    }
    paint();
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

function setVizMode(mode: VizMode): void {
  vizMode = mode;
  btnVizScene.classList.toggle("active", mode === "scene");
  btnVizSchema.classList.toggle("active", mode === "schema");
}

btnVizScene.onclick = () => setVizMode("scene");
btnVizSchema.onclick = () => setVizMode("schema");

startPaintLoop();

new IntersectionObserver((entries) => {
  const wasOnScreen = vizOnScreen;
  vizOnScreen = entries.some((e) => e.isIntersecting);
  if (vizOnScreen && !wasOnScreen) startPaintLoop();
}).observe(canvas);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) startPaintLoop();
});

// ─── Actions ───────────────────────────────────────────────
async function reconnect(next: DemoBackend): Promise<void> {
  robotBackend = next;
  try {
    if (bridge.isConnected()) {
      // Cancel before disconnect so a running skill does not stop a torn-down backend.
      bridge.injectIntention({ kind: "cancel", confidence: 0.99 });
      await new Promise((r) => setTimeout(r, 50));
    }
    await bridge.disconnect();
  } catch {
    /* ignore */
  }
  bridge.dispose();
  bridge = createBridge();
  wireBridge(bridge);
  lastState = null;
  goToFlip = false;
  droneWaypoint = 0;
  vizSkill = null;
  vizGoal = null;
  viz.reset(next);
  ros2Mirror = createRos2Mirror();
  chainTaskId = null;
  chainSteps = [];
  lastTaskPosition = undefined;
  telemetry.reset();
  hideConfirm();
  updateSkillUi(null);
  log(`robot backend → ${robotBackend}`, "tag-skill");
  refreshUi();
  paint();
}

btnConnect.onclick = async () => {
  try {
    await bridge.connect();
    log("Connected — call Enable control before motion", "tag-ok");
  } catch (e) {
    log(String(e), "tag-err");
  }
  refreshUi();
};

btnEnable.onclick = async () => {
  try {
    await bridge.enableControl("supervised");
  } catch (e) {
    log(String(e), "tag-err");
  }
  refreshUi();
};

btnDisable.onclick = async () => {
  await bridge.disableControl();
  hideConfirm();
  refreshUi();
};

btnEstop.onclick = () => {
  bridge.emergencyStop("UI e-stop");
  vizGoal = null;
  hideConfirm();
  refreshUi();
};

btnClear.onclick = () => {
  bridge.clearEmergencyStop();
  refreshUi();
};

btnArm.onclick = () => void reconnect("simulated-arm");
btnHumanoid.onclick = () => void reconnect("simulated-humanoid");
btnDrone.onclick = () => void reconnect("simulated-drone");

/** Index of the next drone waypoint. */
let droneWaypoint = 0;

/** Drone controls: arm/disarm are custom commands; flight actions are drone skills. */
app.querySelectorAll<HTMLButtonElement>(".drone-cmd").forEach((btn) => {
  btn.onclick = () => {
    const action = btn.dataset.drone!;
    if (action === "arm" || action === "disarm") {
      bridge.injectIntention({ kind: "custom", confidence: 0.95, payload: { command: action } });
      return;
    }
    if (action === "battery") {
      // Sim only: drop the battery to show the low-battery hover-then-land.
      const robot = bridge.getRobotBackend() as SimulatedDroneBackend;
      robot.setBattery(11);
      log("Sim: battery set to 11% (critical) — drone hovers, then lands", "tag-warn");
      return;
    }
    let position: { x: number; y: number; z: number } | undefined;
    let params: Record<string, unknown> | undefined;
    if (action === "take_off") params = { altitude: 1.5 };
    if (action === "hover") params = { durationMs: 1500 };
    if (action === "go_to") {
      position = DRONE_WAYPOINTS[droneWaypoint % DRONE_WAYPOINTS.length]!;
      droneWaypoint += 1;
      vizGoal = { x: position.x, y: position.y };
    }
    lastTaskPosition = position;
    bridge.injectIntention({
      kind: "task",
      confidence: 0.93,
      payload: { task: action, position, params },
    });
  };
});

app.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((btn) => {
  btn.onclick = () => {
    if (!bridge.isControlEnabled() && btn.dataset.mode !== "disabled") {
      log("Enable control first", "tag-warn");
      return;
    }
    bridge.setControlMode(btn.dataset.mode as ControlMode);
    refreshUi();
  };
});

/** Drone steps are bigger: 0.4 m across, 0.3 m up/down (the arm's 8 cm would barely show). */
function scaleMove(d: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
  if (robotBackend !== "simulated-drone") return d;
  return { x: d.x * 5, y: d.y * 5, z: d.z * 3.75 };
}

const dirs: Record<string, { x: number; y: number; z: number }> = {
  left: { x: 0, y: 0.08, z: 0 },
  right: { x: 0, y: -0.08, z: 0 },
  up: { x: 0, y: 0, z: 0.08 },
  down: { x: 0, y: 0, z: -0.08 },
  forward: { x: 0.08, y: 0, z: 0 },
  back: { x: -0.08, y: 0, z: 0 },
};

app.querySelectorAll<HTMLButtonElement>(".intent").forEach((btn) => {
  btn.onclick = () => {
    const kind = btn.dataset.kind!;
    if (kind === "move") {
      const d0 = dirs[btn.dataset.dir ?? "forward"] ?? dirs.forward!;
      const d = scaleMove(d0);
      bridge.injectIntention({
        kind: "move",
        confidence: 0.92,
        payload: { target: d, relative: true, speed: modSpeed },
      });
    } else if (kind === "grasp") {
      bridge.injectIntention({
        kind: "grasp",
        confidence: 0.9,
        payload: { force: 0.65 },
      });
    } else if (kind === "release") {
      bridge.injectIntention({ kind: "release", confidence: 0.9, payload: {} });
    } else if (kind === "stop") {
      bridge.injectIntention({ kind: "stop", confidence: 0.99 });
    } else if (kind === "home") {
      bridge.injectIntention({ kind: "home", confidence: 0.95 });
    }
  };
});

app.querySelectorAll<HTMLButtonElement>(".skill").forEach((btn) => {
  btn.onclick = () => {
    if (btn.dataset.kind === "home") {
      bridge.injectIntention({ kind: "home", confidence: 0.95 });
      return;
    }
    const skill = btn.dataset.skill!;
    // Hand targets relative to the robot base (forward, left, height). Task positions are
    // world frame, so convert with the current base pose (identity for the fixed arm).
    const handOffsets: Record<string, { x: number; y: number; z: number }> = {
      pick_object: { x: 0.35, y: 0.08, z: 0.22 },
      place_object: { x: -0.25, y: 0.12, z: 0.22 },
      wave: { x: 0.3, y: 0.15, z: 0.55 },
      hand_over: { x: 0.28, y: 0.0, z: 0.62 },
      open_door: { x: 0.45, y: 0.0, z: 0.9 },
    };
    const highRisk =
      skill === "go_to" ||
      skill === "follow_me" ||
      skill === "hand_over" ||
      skill === "open_door";
    const base = lastState?.basePose?.position;
    const position =
      skill === "go_to"
        ? (goToFlip = !goToFlip)
          ? { x: 0.62, y: -0.36, z: 0 }
          : { x: -0.2, y: 0.32, z: 0 }
        : skill === "follow_me"
          ? { x: (base?.x ?? 0) + 1, y: base?.y ?? 0, z: 0 }
          : handOffsets[skill]
            ? baseToWorld(handOffsets[skill]!, basePoseOf(lastState))
            : undefined;
    if ((skill === "go_to" || skill === "follow_me") && position) {
      vizGoal = { x: position.x, y: position.y };
    }
    if (skill === CHAIN_SKILL) registerChainSkill();
    lastTaskPosition = position;
    bridge.injectIntention({
      kind: "task",
      confidence: 0.93,
      payload: {
        task: skill,
        position,
        // Arm skills stay immediate. Humanoid high-risk tasks use confirmTasks.
        ...(highRisk ? {} : { requireConfirm: false as const }),
      },
    });
  };
});

/**
 * Register the composed chain with targets relative to the current base, so
 * the same button works for the fixed arm and a humanoid that has walked.
 * No preconditions: the strip should show all three nodes every run.
 */
function registerChainSkill(): void {
  const base = basePoseOf(lastState);
  registerSkill(
    composeSkills({
      name: CHAIN_SKILL,
      description: "Pick, place, then wave (composed skill chain)",
      requiresManipulation: true,
      nodes: [
        { skill: "pick_object", idPrefix: "pick", position: baseToWorld({ x: 0.35, y: 0.08, z: 0.22 }, base) },
        { skill: "place_object", idPrefix: "place", position: baseToWorld({ x: -0.25, y: 0.12, z: 0.22 }, base) },
        { skill: "wave", idPrefix: "wave", position: baseToWorld({ x: 0.3, y: 0.15, z: 0.55 }, base) },
      ],
    })
  );
}

btnConfirm.onclick = () => {
  const id = pendingConfirmId;
  if (!id) return;
  hideConfirm();
  bridge.injectIntention({
    kind: "confirm",
    confidence: 0.99,
    payload: { confirmationId: id },
  });
};

btnReject.onclick = () => {
  const id = pendingConfirmId;
  if (!id) return;
  hideConfirm();
  vizGoal = null;
  bridge.injectIntention({
    kind: "reject",
    confidence: 0.99,
    payload: { confirmationId: id },
  });
};

btnCancel.onclick = () => {
  hideConfirm();
  vizGoal = null;
  bridge.injectIntention({ kind: "cancel", confidence: 0.99 });
};

btnSlower.onclick = () => {
  modSpeed = Math.max(0.15, modSpeed - 0.12);
  bridge.injectIntention({
    kind: "modulate",
    confidence: 0.9,
    payload: { speed: modSpeed },
  });
  log(`modulate speed=${modSpeed.toFixed(2)}`, "tag-skill");
};

btnFaster.onclick = () => {
  modSpeed = Math.min(1, modSpeed + 0.12);
  bridge.injectIntention({
    kind: "modulate",
    confidence: 0.9,
    payload: { speed: modSpeed },
  });
  log(`modulate speed=${modSpeed.toFixed(2)}`, "tag-skill");
};

btnLowConf.onclick = () => {
  bridge.injectIntention({
    kind: "move",
    confidence: 0.25,
    payload: { target: { x: 0.2, y: 0, z: 0.3 } },
  });
};

btnKeepOut.onclick = () => {
  const zone = keepOutFor(robotBackend)[0]!;
  const drone = robotBackend === "simulated-drone";
  bridge.injectIntention({
    kind: "move",
    confidence: 0.95,
    payload: {
      target: {
        x: (zone.min.x + zone.max.x) / 2,
        y: (zone.min.y + zone.max.y) / 2,
        // Drone: aim into the tree's volume (below its 2.2 m top).
        z: drone ? 1.2 : 0.4,
      },
    },
  });
};

btnNearHuman.onclick = () => {
  bridge.injectIntention({
    kind: "move",
    confidence: 0.95,
    payload: {
      target:
        robotBackend === "simulated-drone"
          ? { ...humanProximityFor(robotBackend)[0]!.center, z: 1.2 }
          : { ...humanProximityFor(robotBackend)[0]!.center },
    },
  });
  log("Intentional goal into caregiver proximity capsule", "tag-warn");
};

/** Simulated decoder burst: small back-and-forth moves at mixed confidence (some below threshold). */
btnBurst.onclick = () => {
  // Accepted ones (≥ 0.75) alternate +x / −x so the burst nets out to no drift.
  const burst: [number, number][] = [
    [0.95, 0.04], [0.58, -0.04], [0.88, -0.04], [0.42, 0.04],
    [0.81, 0.04], [0.69, -0.04], [0.9, -0.04],
  ];
  burst.forEach(([confidence, dx], k) => {
    window.setTimeout(() => {
      if (!bridge.isConnected()) return;
      bridge.injectIntention({
        kind: "move",
        confidence,
        source: "sim-decoder",
        payload: { target: { x: dx, y: 0, z: 0 }, relative: true, speed: modSpeed },
      });
    }, k * 140);
  });
  log("Simulated decoder burst: 7 moves, confidence 0.42–0.95", "tag-skill");
};

btnForceTimeout.onclick = () => {
  hideNeedsHelp();
  const robot = bridge.getRobotBackend();
  const original = robot.execute.bind(robot);
  hangPatch = async (cmd: RobotCommand) => {
    if (cmd.forced || cmd.kind === "stop" || cmd.kind === "estop" || cmd.kind === "set_gripper") {
      return original(cmd);
    }
    // Never resolve — skill step timeout wins
    await new Promise<void>(() => {
      /* hang */
    });
  };
  robot.execute = hangPatch;

  log("Forcing hanging skill step (timeout ~700ms)…", "tag-warn");
  bridge.injectIntention({
    kind: "task",
    confidence: 0.95,
    payload: { task: "demo_hang", requireConfirm: false },
  });

  // Restore execute after timeout window
  window.setTimeout(() => {
    if (robot.execute === hangPatch) {
      robot.execute = original;
      hangPatch = null;
      log("Restored robot.execute after hang demo", "tag-skill");
    }
  }, 2500);
};

btnExportJson.onclick = () => exportJson();
btnExportText.onclick = () => exportText();
btnHelpExport.onclick = () => exportJson();
btnHelpDismiss.onclick = () => hideNeedsHelp();
btnHelpHome.onclick = () => {
  hideNeedsHelp();
  bridge.injectIntention({ kind: "home", confidence: 0.95 });
};

window.addEventListener("keydown", (ev) => {
  if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement) {
    return;
  }
  const map: Record<string, () => void> = {
    w: () =>
      bridge.injectIntention({
        kind: "move",
        confidence: 0.9,
        payload: { target: scaleMove({ x: 0.08, y: 0, z: 0 }), relative: true, speed: modSpeed },
      }),
    s: () =>
      bridge.injectIntention({
        kind: "move",
        confidence: 0.9,
        payload: { target: scaleMove({ x: -0.08, y: 0, z: 0 }), relative: true, speed: modSpeed },
      }),
    a: () =>
      bridge.injectIntention({
        kind: "move",
        confidence: 0.9,
        payload: { target: scaleMove({ x: 0, y: 0.08, z: 0 }), relative: true, speed: modSpeed },
      }),
    d: () =>
      bridge.injectIntention({
        kind: "move",
        confidence: 0.9,
        payload: { target: scaleMove({ x: 0, y: -0.08, z: 0 }), relative: true, speed: modSpeed },
      }),
    g: () =>
      bridge.injectIntention({
        kind: "grasp",
        confidence: 0.9,
        payload: { force: 0.65 },
      }),
    r: () =>
      bridge.injectIntention({ kind: "release", confidence: 0.9, payload: {} }),
    h: () => bridge.injectIntention({ kind: "home", confidence: 0.95 }),
    " ": () => {
      ev.preventDefault();
      bridge.injectIntention({ kind: "stop", confidence: 0.99 });
    },
    Escape: () => {
      bridge.emergencyStop("keyboard");
      hideConfirm();
      refreshUi();
    },
  };
  const key = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
  const fn = map[key];
  if (fn) {
    if (!bridge.isConnected()) return;
    fn();
  }
});

refreshUi();
log("Ready — Connect, then Enable control", "tag-ok");
