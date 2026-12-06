# NeuraBeach listing copy

Use this when uploading or seeding **NeuraRoboBridge** on [NeuraBeach](https://neurabeach.vercel.app).

## Basics

| Field | Value |
|-------|--------|
| Title | NeuraRoboBridge |
| Version | 0.5.1 |
| Category | Research Utility |
| License | MIT |
| Language | TypeScript |
| GitHub | https://github.com/pileofflapjacks1/neurarobobridge |
| Manifest | `neurabeach-manifest.json` (v1.0.0) |
| Live demo | https://neurarobobridge.vercel.app (also `/demo`) |
| Screenshots | `docs/assets/demo/hero.png`, `docs/assets/demo/architecture.svg` |

## Short description (≤280)

BCI-to-robot middleware for TypeScript: neural intentions → safe robot commands. Simulated arm, humanoid and drone; LSL + motor-cortex-shaped streams, skill graphs, ROS2 envelopes. Computer-side / research only — not implant software.

## Suite role

**Middleware (robot path).** Companion to Neurabridge:

```
NeuraBeach (discover)
    → apps (e.g. NeuraBinder) use Neurabridge for UI intents
    → NeuraRoboBridge turns high-level intents into safe robot actions
    → simulated arm / humanoid / drone today; real backends later
```

| Piece | Relationship |
|-------|----------------|
| **Neurabridge** | Optional upstream for app-level BCI intents (`attachNeurabridge`) |
| **NeuraBinder** | Product demo for UI intents — not a robot controller |
| **Intent → OS** | OS pointer adapter — parallel path, not a dependency |
| **NeuraRoboBridge** | Robot safety + skills + simulators |

## Safety gate (required on upload)

- [x] Computer-side / simulation / research only  
- [x] Not implant firmware  
- [x] Not a medical device / SaMD  
- [x] Not affiliated with Neuralink, Tesla, or Optimus  
- [x] No real high-bandwidth implant or commercial humanoid API claimed  
- [x] `banned_claims: true` in manifest  

**One-liner for confused users:** *GitHub ≠ Neuralink port. This is computer-side intent→robot middleware with simulators; there is no public implant connect API.* Full FAQ: README → “Can I connect my Neuralink?”

## Entrypoint (install)

```bash
git clone https://github.com/pileofflapjacks1/neurarobobridge
cd neurarobobridge
npm install && npm run build && npm test
npm run example:skills    # skill runtime + policies
npm run example:basic     # pick-place scenario
```

Browser canvas demo (after build): serve repo root and open `examples/browser/index.html`.

Live demo: 2.5D scenes for the simulated arm (pick and place with a carried cube) and humanoid (simulated operator, Follow me, Hand over, Open door), plus a top-down schema view. The humanoid turns to face where it walks and carries its hand with it; hand poses and safety zones share one world frame.

A third backend, the **simulated drone**, flies a generic quadrotor through the same safety layer: arm, take off (after confirm), fly waypoints, return home and land. A drone envelope rejects goals above the ceiling, below the floor, outside the geofence, or whose path crosses a 3D keep-out volume or comes near the operator; e-stop, watchdog and low battery hover, then land rather than cut motors. Simulation only: no real flight controller or drone SDK.

An **Intent telemetry** panel charts the last 24 simulated intentions: confidence against the 0.75 threshold, accepted / rejected / awaiting-confirm, and gate and end-to-end latency against the `latencySlo` lines. It also shows the running skill as a step strip (a composed pick → place → wave chain is one click) and the ROS 2 envelopes a dry-run `Ros2TopicBackend` would publish. Simulation only: nothing connects to an implant and nothing leaves the browser.

## Tags

`typescript` · `bci` · `middleware` · `robotics` · `simulator` · `safety` · `humanoid` · `drone` · `neura-suite` · `neurabridge` · `library` · `research_utility`
