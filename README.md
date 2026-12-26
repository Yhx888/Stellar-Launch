# Stellar Launch · 星辰发射台

Fly a three-stage rocket from a coastal launch pad into Earth orbit. Steer through a gravity turn, separate the stages, and raise periapsis. Once in orbit, catch a transfer window and make a soft landing on the Moon.

A playable desktop browser game built with TypeScript, Three.js and Vite. The current interface is in Simplified Chinese. The controls and contribution guide below are in English.

**Sunrise over a mirrored sea.** Launch from a single arch, watch the Moon's reflection scatter into starlight, and find Earth's reflection at the landing site. Each stage keeps the same ivory silhouette, solid round porthole and fine internal seams. The [scene review](VISUAL_PLAN.md) follows the new artwork through the flight.

![A three-stage rocket against the rising sun above a single arch](screenshots/2026-12-27/1440-flight-home.jpg)

| Stage separation | Earth orbit | Lunar touchdown |
| --- | --- | --- |
| ![Second-stage ignition with the booster falling away](screenshots/2026-12-27/1440-flight-engine2.jpg) | ![Full orbit with apsis markers](screenshots/2026-12-27/1440-flight-manual-orbit.jpg) | ![Vehicle on the lunar surface](screenshots/2026-12-27/1440-flight-touchdown.jpg) |

## Where help is needed

**Flight accuracy and control come first.** Pick an [open issue](https://github.com/Yhx888/star-launch-web/issues), comment with the scenario you want to cover, and check for work already in progress. Each issue lists the relevant code and acceptance criteria. A useful first contribution is a [frame-time report from your machine](https://github.com/Yhx888/star-launch-web/issues/4).

| Priority | Task | Evidence to share |
| --- | --- | --- |
| P0 | [#1 · Grazing lunar encounters](https://github.com/Yhx888/star-launch-web/issues/1) | A reproducible hit/miss pair and errors against 120 Hz flight |
| P0 | [#2 · Trajectory continuity in both cameras](https://github.com/Yhx888/star-launch-web/issues/2) | Input sequence, frame-by-frame measurements and matching camera views |
| P1 | [#3 · Manual orbit guidance](https://github.com/Yhx888/star-launch-web/issues/3) | A first-time pilot can tell when to coast, burn and cut thrust |
| P1 | [#4 · Frame pacing on more devices](https://github.com/Yhx888/star-launch-web/issues/4) | A complete flight report with hardware details and raw timing peaks |
| P1 | [#5 · Repeatable browser flight audit](https://github.com/Yhx888/star-launch-web/issues/5) | A procedure another contributor can run from a clean checkout |
| P2 | [#6 · Visual continuity](https://github.com/Yhx888/star-launch-web/issues/6) | Matched before/after frames and a motion check for one transition |

## Run locally

Use a desktop browser with WebGL 2 and a keyboard. The published build was checked with Node.js 24 and npm 11.

```sh
git clone https://github.com/Yhx888/star-launch-web.git
cd star-launch-web
npm ci
npm run verify
npm run dev
```

Open the URL printed by Vite, normally [127.0.0.1:5173](http://127.0.0.1:5173/). Choose **进入发射台** (enter launch pad), then **开始驾驶** (start flying). For a guided introduction, select **飞行课堂** on the title screen. The eight optional lessons use the flight simulator in a separate session. Pause, replay, change lessons or go straight to the pad. Watching a lesson leaves the pilot's progress intact.

**First flight** — Press **A** on the pad to see the entire assisted mission in under five minutes. Switch to the map with **M** during the transfer window. Switch back for descent. After touchdown, press **R** to return to the stable orbit checkpoint.

**Manual flight** — Press **Space** for full thrust. Follow the right-turn cues at 2 and 18 km. Release the key when the cue clears to allow for rotation after release. At 35 and 105 km, press Space once to separate. Wait for the ignition cue before pressing Space again. Aim for a periapsis of at least 100 km and eccentricity below 0.12. Reduce throttle to zero once stable.

Use the mouse or the keyboard. The center console mirrors the arrow keys in an inverted T. Pitch and throttle sit above them, with the landing gear on the left and the engine or staging action on the right.

**Flying to the Moon** — Check the transfer window and estimated prograde speed change on the map. Align with the target pitch and press X to start the burn. When a lunar contact first appears on the coast forecast, cut thrust and verify the approach. Slow to 1× early enough to turn. During descent the instruments estimate the angle, height and time needed to brake at full thrust. Allow extra time to rotate. A predicted contact speed of 18 m/s or less means you can coast to a landing. Press X to shut down if thrust is still on. Press A for assistance.

| Input | Action |
| --- | --- |
| ↑ / ↓ | Increase / decrease throttle |
| ← / → | Rotate counterclockwise / clockwise |
| Space | Ignite the current stage or separate a lit stage |
| X | Shut down or restart the third-stage engine |
| G | Deploy or retract the landing legs. They deploy automatically below 3.2 km unless overridden |
| A | Toggle autopilot. Manual flight inputs restore 1× before acting |
| M | Switch between the rocket camera and the trajectory map |
| Scroll wheel or + / − | Zoom either camera. On the map, zoom follows the pointer |
| Left drag | Pan the trajectory map |
| B | Frame the nearest planet or moon once from the rocket camera |
| F or double-click | Reset the rocket zoom or refit the full trajectory |
| + 推力预估 | Click while thrusting to compare the coast path with a short continued burn |
| Esc / R | Pause or resume / restore the last safe checkpoint |
| T | Cycle 1×, 2×, 4×, 16× and 64× in manual free flight |

## What we want the game to feel like

- **Predictable flight.** A pilot should see how a small input changes the projected path. Use SI units, a fixed 1/120 s step and one shared flight state. Manual launch starts at 1×. Assisted ascent runs at 3× and autopilot manages time through cruise, braking and contact. See the [gameplay comparison with Spaceflight Simulator](SFS_COMPARISON.md).
- **Honest trajectories.** Both Earth and Moon contribute gravity throughout the flight. The gold trail records the path flown. The primary line estimates the coast from the current state, and the optional orange line includes a short continued burn. Show actual predicted impacts and keep flybys open. Near Earth, a reference ellipse helps read a stable orbit.
- **Two cameras, one forecast.** The rocket camera stays centered with a default vertical span of 320 m. The full vehicle measures 77.65 m, then 50.95 m and 29.25 m after separation. At planetary scale the ship can occupy less than one pixel. Four fine corners locate it. The independent map uses a heading arrow and supports zoom, pan and full-path framing.
- **Clear guidance.** A new player should be able to launch, stage and reach orbit using the in-game prompts alone. Manual control is the default. Show the next action and update it as soon as the player takes over.
- **Original art in motion.** Draw the port, rocket, terrain and celestial bodies in profile. Use overlapping silhouettes, cut-paper shadows and restrained parallax for depth. Take inspiration from the palette and negative space of *Monument Valley*. Keep the rocket, instruments and flight path legible through every transition.
- **Physical feedback.** Model transonic drag and attitude response consistently in flight and numerical forecasts. Conserve momentum at separation. Capture descent speed, lateral drift and tilt just before lunar contact. Keep the assisted mission under five minutes.

The first release focuses on one fixed three-stage vehicle with unlimited propellant, Earth and one moving Moon. The lunar orbital radius is compressed to 20,000 km for play. Vehicle assembly, extra planets, multiplayer, audio, native clients and touch controls are outside this release.

## Working on the code

| Area | Start here |
| --- | --- |
| Forces, integration, surface contact and orbital prediction | [Simulation](src/simulation/) · [Continuous gravity tests](tests/continuous-gravity.test.ts) · [Forecast checks](tests/continuous-forecast.test.ts) |
| Controls, guidance, mission state, recording and replay | [Game](src/game/) · [Mission matrix](tests/mission-matrix.test.ts) |
| Projection, cameras, surfaces and reusable line buffers | [Rendering](src/render/) · [Camera and trajectory tests](tests/flight-view.test.ts) |
| Browser lifecycle, frame timing, instruments and prompts | [Platform](src/platform/) · [UI](src/ui/) · [Host tests](tests/browser-host.test.ts) |

Keep the simulation and game modules independent of Three.js, the DOM and browser storage. The shipping game selects `continuous` gravity. In the Earth-centered frame the lunar contribution includes the indirect acceleration term. The 6,000 km threshold serves navigation and display logic. Preserve `patched` and `perturbed` for historical recordings.

### Before opening a pull request

1. Work on a feature branch from the default branch. For behavior changes, reproduce the problem with a failing test first. Fix the underlying layer and keep the regression test.
2. Run `npm run verify` for tests, type checks, production build and static asset validation. Run `npm run benchmark` for the five frame schedules, trajectory stress cases and randomized replay. The headless benchmark measures simulated progression. Measure actual FPS in a browser.
3. For visual, input or flow changes, run `npm run preview` after verification. Check **1024×768**, **1280×720** and **1440×900**. Test manual turns, staging, takeover, pause, recovery, orbit, the full assisted landing and restart. At 3, 16 and 35 km, compare both cameras with the burn estimate on and off.
4. Check every frame for missing segments, stale predictions, camera drift and unexpected recovery. Keep visible vertex error below 0.01 CSS pixels. Include key screenshots and a clean browser console. For timing changes, include the entire real-time run and its worst interval.
5. Link the issue in a draft PR. Describe the player-visible change, why it matters, verification results, risks and rollback. Keep in-game text, code comments, test names and commit subjects in Chinese. Do not commit browser data, local configuration or unrelated captures.

### Baseline and references

The December 27 local build passed 775 tests and two static delivery checks. The in-app browser covered 137,799 fixed-input frames across three viewport sizes, with 217 distinct screenshots. Every window completed both a fully manual lunar landing (6.03 m/s) and an assisted landing (2.99 m/s). A separate hard landing at 18.003 m/s restored the safe orbit checkpoint. The [handoff](HANDOFF.md) records real-time frame intervals and reproduction steps.

The detailed project documents are in Chinese. [AGENTS.md](AGENTS.md) defines the product rules and acceptance criteria. [HANDOFF.md](HANDOFF.md) records measurements and reproduction steps. [VISUAL_PLAN.md](VISUAL_PLAN.md) compares successive builds. The maintainer's machine-specific tooling paths are not needed to run the game.
