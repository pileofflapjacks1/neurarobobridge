# Skills, policies, and Neurabridge adapter

## Skill runtime (shared autonomy)

High-level `task` intentions are executed by the **SkillRuntime** when a matching skill is registered.

```ts
bridge.injectIntention({
  kind: "task",
  confidence: 0.92,
  payload: {
    task: "pick_object",
    target: "cup",
    position: { x: 0.3, y: 0.1, z: 0.25 },
  },
});
```

Built-in skills: `pick_object`, `place_object`, `hand_over`, `go_to`, `follow_me`, `open_door`, `wait`, `wave`, `push_button`, `pour`, `pick_and_place` (composed).

### Target frames

- An explicit task `position` and a world-object `position` are **world** frame.
- When neither is given, a skill uses its built-in default hand target, which is **relative to the robot base** (forward, left, height); those steps carry `frame: "base"`. Body-relative deltas (door pull, pour tilt) are always `frame: "base"`.
- The bridge converts base-frame steps to world with the base pose at execution time, then runs the policy plugins on the world-frame goal. So after the humanoid walks 1 m, `hand_over`'s default present pose is checked against keep-out zones and human capsules where the hand will actually go.
- Apps that think in body-relative offsets should convert before sending a `position`: `baseToWorld(offset, basePoseOf(bridge.getRobotBackend().getState()))`.

See [architecture: Coordinate frames](architecture.md#coordinate-frames).

### World context

```ts
bridge.setWorldContext({
  objects: [
    { id: "cup", label: "cup", position: { x: 0.3, y: 0.1, z: 0.25 }, affordances: ["grasp", "pour"] },
  ],
});
```

Skills resolve `target` labels against the world when `position` is omitted.

### Composition

```ts
import { composeSkills, registerSkill } from "neurarobobridge";

registerSkill(
  composeSkills({
    name: "press_then_wave",
    description: "Press a button then wave",
    requiresManipulation: true,
    nodes: [
      { skill: "push_button", target: "btn", idPrefix: "press" },
      { skill: "wave", idPrefix: "wave" },
    ],
  })
);
```

### Lifecycle

1. Safety + policy gates accept the task  
2. Skill builds ordered steps (`move_to`, `set_gripper`, `navigate`, …)  
3. Runtime executes steps with delays; emits `skill` + `task` + `command`. `move_to`, `move_delta`, `navigate`, and `home` resolve when the simulator reports arrival. If it never arrives, the step timeout becomes `needs_help`  
4. Human may **modulate** (`speed` / `force`) mid-skill  
5. **cancel** / e-stop / watchdog preempts the skill  

### Custom skill

```ts
import { registerSkill, type SkillDefinition } from "neurarobobridge";

registerSkill({
  name: "push_button",
  description: "Press a button",
  requiresManipulation: true,
  build(ctx) {
    return [
      {
        id: "approach",
        command: {
          kind: "move_to",
          pose: { position: ctx.position ?? { x: 0.4, y: 0, z: 0.5 } },
          speed: 0.4 * ctx.modulation.speed,
        },
      },
    ];
  },
});
```

Or pass skills in config: `skills: { skills: [mySkill] }`.

Disable with `skills: { enabled: false }` (falls back to raw `execute_task` on the robot backend).

### Timeouts, needs_help, and safe-fail recovery

| Option | Default | Meaning |
|--------|---------|---------|
| `defaultStepTimeoutMs` | 8000 | Max time per step `execute()` (0 = off) |
| `skillTimeoutMs` | 60000 | Wall-clock skill deadline (0 = off) |
| `safeFailRecovery` | true | On failure: `stop` + open gripper |
| `needsHelpOnFailure` | true | Status `needs_help` + `feedback.kind === "needs_help"` |

Per-step override: `SkillStep.timeoutMs`.

```ts
bridge.on("feedback", (f) => {
  if (f.kind === "needs_help") {
    console.warn("Operator assist:", f.message, f.meta);
  }
});

bridge.on("skill", (s) => {
  if (s.status === "needs_help") {
    // s.failureKind === "timeout" | "execute_error" | …
    // s.recoveryApplied === true if stop+open already sent
  }
});
```

### Golden scenario CI pack

```bash
npm test                 # full suite including golden scenarios
npm run test:scenarios   # scenarios only
```

Built-in pack (`GOLDEN_SCENARIOS`): control-disabled, low confidence, keep-out policy,
accepted move, e-stop latch, stale TTL, pick skill success, step timeout → needs_help,
cancel skill, navigate capability mismatch, human proximity block, latency SLO.

```ts
import { runGoldenScenario, getGoldenScenario } from "neurarobobridge";

const s = getGoldenScenario("estop-latches-and-blocks")!;
const result = await runGoldenScenario(s);
console.log(result.ok, result.steps);
```

---

## Policy plugins

Policies run **after** core SafetyEngine translation and can deny or patch commands. They also run on every skill motion step (`move_to`, `move_delta`, `navigate`) after base-frame targets are resolved to world, so zones and capsules are always compared with world-frame goals. A blocked step fails the skill into `needs_help`.

```ts
const bridge = new NeuraRoboBridge({
  policies: {
    keepOutZones: [
      { id: "stairs", min: { x: 2, y: -1, z: 0 }, max: { x: 4, y: 1, z: 2 } },
    ],
    homeGeofence: {
      id: "home",
      min: { x: -5, y: -5, z: 0 },
      max: { x: 5, y: 5, z: 2 },
    },
    speedZones: [
      {
        id: "near-human",
        min: { x: 0, y: 0, z: 0 },
        max: { x: 1, y: 1, z: 2 },
        maxSpeed: 0.3,
      },
    ],
    noLocomotionWhileGrasping: true,
    noFreeMoveDuringSkill: true,
    humanProximity: [
      {
        id: "caregiver",
        center: { x: 0.2, y: -0.3, z: 0.5 },
        radius: 0.25,
        minClearance: 0.15,
        softRadius: 0.6,
        maxSpeed: 0.3,
      },
    ],
  },
  safety: {
    latencySlo: { maxGateMs: 40, maxEndToEndMs: 200 },
  },
});
```

### Built-ins

| Factory | Effect |
|---------|--------|
| `createKeepOutZonesPolicy` | Reject goals inside zones |
| `createHomeGeofencePolicy` | Locomotion goals must stay inside fence |
| `createMaxSpeedByZonePolicy` | Clamp `command.speed` in zones |
| `createNoLocomotionWhileGraspingPolicy` | Block navigate/go_to while holding |
| `createNoFreeMoveDuringSkillPolicy` | Block free `move` during active skill |
| `createHumanProximityPolicy` | Hard-block goals in human capsules; soft speed clamp |
| `createDronePolicies` | Drone envelope: flight state + battery, altitude floor / ceiling, 3D geofence, path-checked keep-out and people clearance, speed cap. On by default for `simulated-drone` (`policies.drone`); see [`drone.md`](./drone.md) |

### Custom policy

```ts
bridge.addPolicy({
  id: "business-hours",
  name: "Business hours only",
  evaluate(ctx) {
    const hour = new Date().getHours();
    if (hour < 8 || hour > 18) {
      return {
        allow: false,
        reason: "policy_violation",
        message: "Robot motion only 08:00–18:00",
      };
    }
    return { allow: true };
  },
});
```

---

## Neurabridge adapter

Zero hard dependency on `neurabridge`. Duck-types any emitter with `on("intention", …)`.

```ts
import { NeuraRoboBridge, attachNeurabridge } from "neurarobobridge";
import { Neurabridge } from "neurabridge";

const neural = new Neurabridge({ backend: "simulator" });
const robo = new NeuraRoboBridge({
  bciBackend: "manual", // intentions come from Neurabridge, not internal BCI
  robotBackend: "simulated-arm",
});

await neural.connect();
await robo.connect();
await robo.enableControl("supervised");

const detach = attachNeurabridge(neural, robo, {
  forwardGestures: true,
  onDrop: (reason, ev) => console.debug("drop", reason, ev),
});

// later
detach();
```

### Mapping highlights

| Neurabridge | NeuraRoboBridge |
|--------------|----------------|
| `confirm` / `click` / `select` | `confirm` (or grasp if `payload.as === "grasp"`) |
| `cancel` | `cancel` |
| `payload.task` | `task` |
| `payload.robotKind` | direct kind passthrough |
| gesture `move` | relative `move` |
| gesture `hold` / `release` | `grasp` / `release` |

Override with `mapIntention` / `mapGesture` options.

### Suite roles

- **Neurabridge** — BCI → app/UI intents  
- **NeuraRoboBridge** — intents → safe robot action (skills + policies)  
- **Adapter** — optional glue when one process hosts both  
