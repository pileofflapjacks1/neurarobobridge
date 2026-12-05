# BCI industry watch → NeuraRoboBridge design

Computer-side / research notes only. **Not affiliated with Neuralink or any implant vendor.**  
We track public updates so the middleware stays ready for a future **computer-side intent stream** — we do **not** invent fake vendor protocols.

Last reviewed: **2026-12-05 (America/Los_Angeles)**.

## Assistive-arm safety follow-ups (v0.4.1)

CONVOY-style robotic arm control near caregivers motivates:

- **Human proximity capsules** (`policies.humanProximity`) — hard block + soft speed clamp
- **Latency SLOs** (`safety.latencySlo`) — gate / execute / end-to-end budgets with feedback + golden CI checks

## What changed in public BCI (2025–2026)

| Signal | Source (public) | Implication for this repo |
|--------|-----------------|---------------------------|
| Telepathy participants controlling **cursor + experimental robotic arm** | [Neuralink: Two Years of Telepathy](https://neuralink.com/updates/two-years-of-telepathy/) (2026-01-28) | Assistive-arm **skills** + shared autonomy remain the right product bet |
| **CONVOY** trial — N1 → Assistive Robotic Arm | [ClinicalTrials.gov NCT06710626](https://clinicaltrials.gov/study/NCT06710626) | Validate task vocabulary: reach, grasp, hold, hand-over; keep confirm + e-stop |
| Vision of an **“API for the motor cortex”** — shared hand decoder, calibrate once, reuse across apps | Public Neuralink research write-ups (2026) | `MotorCortexSample` + `decoded-intent-stream` backend = our ready schema |
| **Cursor teleportation** / absolute position prediction | Same public decoder research | Prefer absolute `handGoal` → `move` (not only velocity deltas) |
| BPS ~ able-bodied mouse parity; 50k+ hours neural data / foundation decoders | Public updates / commentary | Confidence + quality gates stay first-class; latency budgets in black-box diffs |
| Research stacks: **OpenBCI → LSL → decoder → control** | OpenBCI / OpenViBE / BrainFlow ecosystem | First-class `lsl` backend with marker → intention map |

## What we deliberately do *not* do

- Claim GitHub can “connect your Neuralink”
- Ship a reverse-engineered implant Bluetooth protocol
- Pretend Optimus / commercial humanoid SDKs exist in core

## What we shipped to match these signals (v0.4)

1. **`decoded-intent-stream`** — consumes motor-cortex-shaped samples (`handGoal`, `handVelocity`, `click`, `graspAperture`, `task`).
2. **`lsl`** — Lab Streaming Layer marker / JSON → `NeuralIntention` (in-memory transport; plug pylsl outside core).
3. **Skill composition + `WorldContext`** — graphs with preconditions; world object poses for pick / press / pour.
4. **`ros2-topics`** — dependency-free ROS 2 message envelopes for a future rclnodejs / rosbridge adapter.
5. **`compareBlackBoxes`** — A/B session audit for lab regressions.

## Mapping cheat sheet

```
Vendor computer-side stream (future)     NeuraRoboBridge
────────────────────────────────────     ────────────────
hand destination / teleportation    →    MotorCortexSample.handGoal → move
hand velocity                         →    handVelocity → relative move
click / select                        →    click → confirm
grasp aperture                        →    grasp / release
semantic ADL task                     →    task → SkillRuntime
LSL marker "MI_LEFT" / JSON           →    lsl backend → same pipeline
ROS 2 arm / gripper / stop topics     →    ros2-topics envelopes
```

## How to extend when a real API appears

1. Implement `BciBackend` (or wrap `DecodedIntentStreamBackend` with a transport).
2. Map vendor packets → `MotorCortexSample` or `NeuralIntention`.
3. Keep safety in `SafetyEngine` — never bypass enable / e-stop / confidence.
4. Document honesty: computer-side only; update this watch file + FAQ.

See also: [adding-backends.md](./adding-backends.md), [skills-policies-neurabridge.md](./skills-policies-neurabridge.md), [FAQ](./FAQ.md).
