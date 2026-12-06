# Simulated drone backend

`simulated-drone` is the third simulated robot backend, after the arm and the humanoid. High-level intentions fly a simulated quadrotor through the same safety layer as the other robots, plus a drone-specific safety envelope.

**Simulation only.** It is a kinematic model, not a physics or aerodynamics engine. It speaks no real flight-controller or drone SDK protocol. A real airframe would be its own backend plugin that maps its telemetry into the `DroneTelemetry` shape below. Not affiliated with any drone vendor.

```ts
import { NeuraRoboBridge } from "neurarobobridge";

const bridge = new NeuraRoboBridge({
  bciBackend: "manual",
  robotBackend: "simulated-drone",
  policies: {
    keepOutZones: [{ id: "tree", min: { x: 0.9, y: 0.8, z: 0 }, max: { x: 1.6, y: 1.6, z: 2.2 } }],
    humanProximity: [{ id: "operator", center: { x: -2, y: -0.3, z: 0.9 }, radius: 0.3 }],
    drone: {
      geofence: { id: "cage", min: { x: -2.5, y: -2.5, z: 0 }, max: { x: 2.5, y: 2.5, z: 3 } },
      minAltitude: 0.5,
      maxAltitude: 3,
      maxSpeedMs: 1.2,
    },
  },
});

await bridge.connect();
await bridge.enableControl();
bridge.injectIntention({ kind: "custom", confidence: 0.95, payload: { command: "arm" } });
bridge.injectIntention({ kind: "task", confidence: 0.95, payload: { task: "take_off", params: { altitude: 1.5 } } });
bridge.injectIntention({ kind: "confirm", confidence: 0.95 }); // take-off is high-risk
bridge.injectIntention({ kind: "task", confidence: 0.95, payload: { task: "go_to", position: { x: 1.8, y: -1, z: 0 } } });
bridge.injectIntention({ kind: "confirm", confidence: 0.95 });
bridge.injectIntention({ kind: "task", confidence: 0.95, payload: { task: "return_home" } });
```

## Model

- A point mass with yaw: position, velocity, heading. Velocity tracks a goal with an acceleration limit and a braking profile, so the drone eases into each goal without overshooting.
- Flight states: `landed` → `taking_off` → `flying` → `landing` → `landed`. Arming spins the props on the ground; touchdown disarms.
- Battery drains while armed (slowly on the ground, faster in the air). The backend warns at the low threshold and lands on its own at the critical one.
- `RobotState.pose` and `RobotState.basePose` are both the airframe pose in the world frame (z = altitude). `RobotState.meta.drone` carries the telemetry: flight state, armed, battery, altitude, velocity, yaw, home, target, active fail-safe.
- `tickHz: 0` turns the timer off; call `advance(seconds)` to step the sim deterministically (tests).

Config (`simulatedDrone`): `tickHz`, `maxSpeedMs`, `maxClimbMs`, `landingSpeedMs`, `maxAccelMs2`, `maxYawRate`, `takeoffAltitude`, `home`, `initialBattery`, `drainArmedPerSec`, `drainFlyingPerSec`, `lowBatteryPercent`, `criticalBatteryPercent`, `failsafeHoverMs`.

## How intentions map

| Intention / command | Drone meaning |
|---------------------|---------------|
| `custom` `arm` / `disarm` | Spin props up on the pad / stop them (ground only) |
| `custom` or task `take_off` | Climb to `params.altitude` (default `takeoffAltitude`), then hover. **Needs confirm.** |
| `custom` or task `land` | Descend in place at the landing rate, disarm on touchdown |
| `move` (absolute) | Fly to the 3D point |
| `move` (relative) | Fly by the delta from the current position |
| `navigate`, task `go_to` | Fly to (x, y); `z > 0` sets the altitude, otherwise it is held |
| `home`, task `return_home` | Fly home at the current altitude, then land |
| `stop`, `cancel`, task `hover` | Brake and hold position (still flying) |
| `modulate` | Speed scale; `yawDelta` turns in place |
| `grasp` / `release` | Rejected: the drone declares no manipulation (`capability_mismatch`) |

Drone skills: `take_off`, `land`, `hover`, `return_home`. The built-in `go_to` skill flies waypoints. The drone skills refuse to build on a robot without drone telemetry.

## Safety

The project rule is *under uncertainty, do not move*. For an aircraft, "do not move" means **hold a hover, then land under control**: it never means cutting the motors in the air.

### Envelope policies

On by default when `robotBackend` is `"simulated-drone"`. Tune with `policies.drone`, or set `policies.drone: false` to turn them off. Each rejects a bad goal instead of clamping it, so the drone keeps hovering where it is.

| Policy | Rule |
|--------|------|
| `drone_flight_state` | Arm only on the ground; take off only armed and on the ground; fly only while flying; disarm only on the ground; land only in the air. At or below `lowBatteryPercent` no arming, no take-off, and no flight that ends farther from home (return home and land still work). During a fail-safe descent nothing but stop / cancel is accepted. |
| `drone_altitude` | Take-off and flight goals between `minAltitude` (default 0.5 m) and `maxAltitude` (default 4 m). Use `land` to go below the floor. |
| `drone_geofence` | Take-off and flight goals inside a 3D box: `drone.geofence`, else `policies.homeGeofence`, else 10 m × 10 m around the origin up to the ceiling. |
| `drone_airspace` | The straight path from the current position to the goal must not cross a `keepOutZones` box or pass within `radius + max(minClearance, humanClearance)` of a `humanProximity` capsule (default `humanClearance` 1 m). The whole path is checked in 3D, so flying *over* a 2.2 m tree at 2.5 m is allowed and flying through it is not. |
| `drone_speed_cap` | Scales command speed so the drone stays under `maxSpeedMs` (default 1.5 m/s). |

With the drone envelope on, its geofence and airspace policies replace the point-goal `keep_out_zones`, `human_proximity` and `home_geofence` policies: they use the same zones and capsules, checked along the flight path.

Landing is never blocked by altitude, geofence or airspace checks. Keeping a drone in the air is never the safer choice.

### Confirm-to-execute

`take_off` is in the default `confirmTasks`, so taking off waits for a confirm in supervised and shared modes. A `custom` intention named after a confirm-listed task (for example `{ command: "take_off" }`) is held for confirm too, so it cannot skip the gate. `go_to` and `navigate` already need confirm by default.

### E-stop, watchdog and battery

| Trigger | Drone behaviour |
|---------|-----------------|
| E-stop | Latches. Hovers for `failsafeHoverMs` (default 600 ms), then descends at `landingSpeedMs`, touches down and disarms. On the ground it just disarms. |
| Watchdog timeout (`watchdogAction: "stop"`) | The bridge sends a fail-safe `stop` (`command.failsafe: "watchdog"`); the drone hovers, then lands. Control is disabled as usual. |
| Critical battery | The backend hovers, then lands on its own. |
| Plain `stop` / cancel / skill recovery | Brake to a hover; stays in the air. |

Until touchdown the fail-safe descent owns the airframe: human motion commands are ignored by the backend and rejected by `drone_flight_state`.

## Live demo

**Simulated drone** in the backend row. Arm, then Take off (confirm), Waypoint (confirm), Hover, Return home, Land, Disarm. The arrows fly 0.4 m steps, ↑/↓ climb and descend. **Keep-out goal** aims into the tree's volume and **Near human** at the operator; both are rejected along the path. **Low battery (sim)** drops the battery to 11% to show the hover-then-land fail-safe. The 2.5D scene shows the quadrotor (rotors spin when armed, it banks into travel), the launch pad, an altitude stem, the 3D flight target, the geofence cage with its ceiling, the tree's keep-out volume and the operator's clearance shell. The top-down view adds an altitude gauge with the floor and ceiling.
