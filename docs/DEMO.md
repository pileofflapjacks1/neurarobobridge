# Demo guide — NeuraRoboBridge

## Hosted live demo (Vercel)

**URL:** https://neurarobobridge.vercel.app  
**Alias path:** `/demo` (rewrites to the same SPA)

Deploy: connect this GitHub repo to Vercel. Root directory = repo root.  
`vercel.json` builds the library then the Vite SPA into `demo/dist`.

```bash
# Local parity with production
npm install
npm run demo            # http://localhost:5174
npm run build:demo      # → demo/dist
npm run demo:preview    # preview production build
```

### Demo features

- Connect → **Enable control** (required) → skills / teleop
- Simulated **arm**, **humanoid** or **drone**
- **Viz toggle:** 2.5D perspective scene (default) or top-down schema. HiDPI canvas, smoothed motion
- **Arm scene:** articulated arm driven by the sim joints, pick and place tables, a cube that is carried on grasp and dropped on release, reach envelope, end-effector trail
- **Humanoid scene:** shaded biped with gait and crouch, a simulated operator who walks ahead on Follow me and takes the parcel on Hand over, a doorway that swings on Open door, floor goal marker for Go to
- **Drone scene:** shaded quadrotor (rotors spin when armed, banks into travel, nav lights), launch pad, altitude stem, 3D flight target, geofence cage with its ceiling, the tree's 3D keep-out volume and the operator's clearance shell. Top-down adds an altitude gauge with floor and ceiling. Controls: Arm, Take off (confirm), Waypoint (confirm), Hover, Return home, Land, Disarm, **Low battery (sim)**. E-stop hovers, then lands. See [`drone.md`](./drone.md)
- **Caregiver proximity zone:** body proxy, hard block shell (radius + clearance) and soft slow shell from the `humanProximity` config. Flashes red when the policy blocks a goal, shows the speed clamp while the end effector is in the soft shell. The arm's caregiver sits inside its reach; the humanoid's stands off to the side, clear of its start pose and Go to goals
- **Intent pulses:** each intention travels from the operator (or the INTENT node on the arm) to the robot; rejected ones stop short in red
- **HUD:** mode and control badges, pose and grip readout, skill progress, awaiting-confirm, E-STOP and idle overlays
- Skills: pick, place, wave on both backends; **Go to**, **Follow me**, **Hand over**, and **Open door** on the humanoid
- **Confirm** before those four humanoid tasks in Supervised and Shared (Teleop runs them immediately). The arm keeps pick, place, wave, and home
- Those tasks stay in progress until the sim reports arrival. A step that never arrives still raises `needs_help`
- **Force step timeout** → `needs_help` banner + safe-fail recovery
- **Export black-box** JSON / text report (why it moved)
- **Intent telemetry panel** (below the viz):
  - Rolling chart of the last 24 intentions: confidence bar per intention against the `minConfidence` line (0.75), coloured accepted / rejected / awaiting confirm
  - Gate and end-to-end latency per intention against the `latencySlo` lines (`maxGateMs` 40, `maxEndToEndMs` 250); bars over budget turn orange. End-to-end includes the sim arm's travel time, so longer moves can breach it
  - p95 latencies, accepted / rejected counts and SLO breach count
  - **Skill chain** strip: the running skill's steps grouped by node. **Pick → place → wave (chain)** runs a `composeSkills` chain of three built-in skills
  - **ROS 2 envelopes (dry-run):** each command is also mapped by a `Ros2TopicBackend` into a `MemoryRos2Client`; the list shows topic, message type and a summary. Nothing is published anywhere
  - **Mixed-confidence burst** injects seven small simulated moves at confidences 0.42–0.95 so some pass and some are rejected
- Keep-out zone (red corner) + low-confidence rejection
- E-STOP · keyboard WASD / Esc
- Simulator-only disclaimer banner

---

## CLI examples (screenshots / CI)

## 1. Skill runtime + policies (recommended)

```bash
git clone https://github.com/pileofflapjacks1/neurarobobridge
cd neurarobobridge
npm install && npm run build
npm run example:skills
```

You should see:

1. Keep-out policy **reject** a bad Cartesian goal  
2. `pick_object` skill steps: approach → descend → grasp → lift  
3. Mid-skill **modulate**  
4. Neurabridge-style map → `home`  

## 2. Pick-and-place scenario

```bash
npm run example:basic
```

Simulator BCI plays `pick-place`; safety gates low confidence; arm returns home.

## 3. Safety stress

```bash
npm run example:safety
```

Control-disabled, low confidence, workspace clamp, rate limit, e-stop latch.

## 4. Browser canvas (local)

```bash
npm run build
npx --yes serve .
# open http://localhost:3000/examples/browser/
```

Connect → Enable control → arrow buttons / WASD → E-STOP.

## 5. Unit suite (CI-style)

```bash
npm test
# 52 tests (skills, policies, adapter, safety, arm, bridge)
```

## Listing assets

| File | Use |
|------|-----|
| [`docs/assets/demo/architecture.svg`](./assets/demo/architecture.svg) | Architecture diagram (exact labels) |
| [`docs/assets/demo/hero.png`](./assets/demo/hero.png) | Storefront hero / OG-style image |
| [`docs/assets/demo/terminal-skills.txt`](./assets/demo/terminal-skills.txt) | Captured CLI output from `example:skills` |

## Honesty checklist for demos

- Show **simulator** backends only unless a real adapter exists  
- Do **not** claim Neuralink implant control or Optimus API access  
- Label e-stop / enableControl as required safety UX  
