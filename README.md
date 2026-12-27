<p align="center">
  <a href="https://yhx888.github.io/Stellar-Launch/"><img src="public/stellar-launch.jpg" width="100%" alt="Stellar Launch · 星辰发射台 — Fly from Earth to the Moon"></a>
</p>

<p align="center">
  <strong><a href="https://yhx888.github.io/Stellar-Launch/">▶ Play in your browser · 在线试玩</a></strong>
  &nbsp; &nbsp; · &nbsp; &nbsp; <a href="#first-flight">First flight</a>
  &nbsp; &nbsp; · &nbsp; &nbsp; <a href="#controls">Controls</a>
  &nbsp; &nbsp; · &nbsp; &nbsp; <a href="#run-locally">Run locally</a>
  &nbsp; &nbsp; · &nbsp; &nbsp; <a href="#contribute">Contribute</a>
</p>

<p align="center"><em>At liftoff, the sea reflects the Moon. At touchdown, it reflects Earth.</em></p>

**Stellar Launch** is a 2D rocket simulator for desktop browsers. Lift off from a coastal arch, steer a three-stage rocket into orbit and time your burn to meet the Moon. Fly the whole mission by hand or let autopilot take you from the pad to a soft landing in about five minutes.

| 01 &nbsp; Separate | 02 &nbsp; Transfer | 03 &nbsp; Touch down |
| :---: | :---: | :---: |
| ![The second stage ignites as the booster falls away](screenshots/2026-12-27/1440-flight-engine2.jpg) | ![The coast forecast reaches the Moon’s future position](screenshots/2026-12-27/1440-flight-cruise.jpg) | ![A manual landing beside the lunar arch](screenshots/2026-12-27/1440-flight-manual-landed.jpg) |

## First flight

[Open the launch pad](https://yhx888.github.io/Stellar-Launch/) in a desktop browser with WebGL 2. The game uses a mouse or keyboard and saves progress in your browser. No account or installation is required. The interface is in Simplified Chinese.

1. Choose **进入发射台** (enter launch pad), then **开始驾驶** (start flying).
2. Press <kbd>A</kbd> to fly with autopilot or <kbd>Space</kbd> to ignite at full thrust. The lit controls show what to do next.
3. Press <kbd>M</kbd> to see the route. The hollow circle marks where the Moon will be at the predicted encounter. Press <kbd>M</kbd> again for the landing.

**Want to practise first?** Choose **飞行课堂** on the title screen. Eight short lessons use the same flight simulation. Pause, replay or jump straight to **去发射台** to try it yourself. The lessons leave your progress untouched.

## Flight guide

A small burn can turn a flyby into a landing. While the engine is firing, select **+ 推力预估** to compare the two forecasts.

| Read the flight path | Plan the landing |
| :---: | :---: |
| ![Two possible paths at an altitude of 16 km](screenshots/2026-12-27/1280-flight-16km-map-burn.jpg) | ![Manual landing with a predicted contact speed of 6.03 m/s](screenshots/2026-12-27/1280-flight-manual-safe.jpg) |
| The pale line shows where you would coast with the engine off. Orange adds a few more seconds of thrust. | At 6.46 m above the Moon, the ship is moving at 3.73 m/s. Cut thrust here and it will touch down at **6.03 m/s**. |

<details>
<summary><strong>Fly the whole mission by hand</strong></summary>

1. **Turn.** Lift off vertically. Follow the right-turn cues at **2 km** and **18 km**. Release as soon as the cue clears. The rocket keeps turning briefly.
2. **Separate.** At **35 km** and **105 km**, press Space once to drop a stage. Wait for the ignition cue before pressing it again. Some climbs need a coast first.
3. **Enter orbit.** Raise periapsis (近地点) to **100 km** or higher with eccentricity below **0.12**. Cut thrust to save a stable checkpoint.
4. **Leave Earth.** Check the transfer window on the map, return to 1× and align with the target pitch. Press X to ignite. Cut thrust when the coast path first predicts lunar contact, even if the estimated speed change has yet to reach zero.
5. **Brake.** Allow time to rotate. The indicated braking height assumes full thrust at the target angle. Reduce both descent and sideways drift. Check the predicted contact speed before shutting down. Gravity can still accelerate you during the last few metres.

The landing limit is **18 m/s** relative to the Moon. A faster impact restores your latest checkpoint. After a successful landing, press R to try another approach from orbit.

</details>

## Controls

The bottom console mirrors the arrow keys. Hold a button with the mouse or use the keyboard. **Manual input takes the controls back at 1×**, even during accelerated flight.

| Input | Action |
| :--- | :--- |
| <kbd>↑</kbd> <kbd>↓</kbd> | Raise or lower the throttle |
| <kbd>←</kbd> <kbd>→</kbd> | Rotate counterclockwise or clockwise |
| <kbd>Space</kbd> | Ignite an unlit stage or separate the first or second stage |
| <kbd>X</kbd> | Ignite, shut down or restart the third-stage engine |
| <kbd>G</kbd> | Extend or retract the landing legs. They deploy automatically below 3.2 km unless you override them |
| <kbd>A</kbd> | Toggle autopilot |
| <kbd>M</kbd> | Switch between the rocket and the trajectory map |
| <kbd>B</kbd> / <kbd>F</kbd> | Frame the nearest body in rocket view / reset the current camera |
| Scroll or <kbd>+</kbd> <kbd>−</kbd> | Zoom either view. On the map, drag to pan and double-click to refit the trajectory |
| <kbd>T</kbd> | Cycle through 1×, 2×, 4×, 16× and 64× in manual free flight |
| <kbd>Esc</kbd> / <kbd>R</kbd> | Pause or resume / restore the last safe checkpoint |

## How it flies

- **Gravity.** Earth and the Moon pull on the rocket throughout the flight. The simulation updates thrust, transonic drag, rotation and separation at **120 Hz**. Propellant is unlimited and the Moon orbits **20,000 km** from Earth's centre.
- **Scale.** The rocket camera spans **320 m** vertically by default. The ship, terrain and trajectory share one scale. Zoom out far enough and four small corners mark the ship’s position.
- **Prediction.** The gold line in rocket view traces the path already flown. The forecast starts from your current position and velocity. At touchdown, the instruments preserve the last descent speed, sideways drift and tilt.

[Compare the cameras at the same instant](VISUAL_PLAN.md) · [Explore the physics tests](tests/continuous-forecast.test.ts) · [Read the gameplay comparison](SFS_COMPARISON.md)

## Run locally

Use Node.js 24 and npm 11 to match the tested build.

```sh
git clone https://github.com/Yhx888/Stellar-Launch.git
cd Stellar-Launch
npm ci
npm run dev
```

Open the local URL printed by Vite. Run `npm run verify` to test, type-check and build the game, then `npm run preview` to serve the production build. The contents of `dist/` can be hosted under a subdirectory.

## Contribute

A useful first contribution is a [frame-time report from your machine](https://github.com/Yhx888/Stellar-Launch/issues/4). For other changes, pick an [open issue](https://github.com/Yhx888/Stellar-Launch/issues) and share the flight scenario you plan to test.

<details>
<summary><strong>Open flight tests and visual reviews</strong></summary>

| Priority | Task | Evidence to share |
| --- | --- | --- |
| P0 | [#1 · Grazing lunar encounters](https://github.com/Yhx888/Stellar-Launch/issues/1) | A reproducible hit/miss pair and errors against 120 Hz flight |
| P0 | [#2 · Trajectory continuity in both cameras](https://github.com/Yhx888/Stellar-Launch/issues/2) | Input sequence, frame-by-frame measurements and matching camera views |
| P1 | [#3 · Manual orbit guidance](https://github.com/Yhx888/Stellar-Launch/issues/3) | A first-time pilot can tell when to coast, burn and cut thrust |
| P1 | [#4 · Frame pacing on more devices](https://github.com/Yhx888/Stellar-Launch/issues/4) | A complete flight report with hardware details and raw timing peaks |
| P1 | [#5 · Repeatable browser flight audit](https://github.com/Yhx888/Stellar-Launch/issues/5) | A procedure another contributor can run from a clean checkout |
| P2 | [#6 · Visual continuity](https://github.com/Yhx888/Stellar-Launch/issues/6) | Matched before/after frames and a motion check for one transition |

</details>

<details>
<summary><strong>Code map and pull request checklist</strong></summary>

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

</details>

## Flight log

The [December 27, 2026 flight audit](HANDOFF.md) covered **137,799 frames** across 1024×768, 1280×720 and 1440×900. At each size, the [manual flight](tests/transfer-window.test.ts) touched down at **6.03 m/s** and autopilot at **2.99 m/s**. A separate real-time autopilot flight took **4 min 55 s**.

[Project rules](AGENTS.md) · [Flight audit](HANDOFF.md) · [In-game gallery](VISUAL_PLAN.md) · [Third-party notices](public/THIRD_PARTY_NOTICES.txt)

<p align="center"><strong><a href="https://yhx888.github.io/Stellar-Launch/">Return to the launch pad →</a></strong></p>
