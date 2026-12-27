import { expect, test } from "vitest";
import config from "../src/data/rocket.json";
import { FlightGame } from "../src/game/application";
import { createInitialFlightState } from "../src/simulation/flight";
import { orbitalElements } from "../src/simulation/orbit";
import { EARTH, MOON, moonPosition, moonVelocity } from "../src/simulation/physics";
import { flightGuidance, type FlightGuidance } from "../src/ui/guidance";

const base = createInitialFlightState(config, "patched");

test("俯仰相对当地水平，整圈翻转、地球侧面和月面仍以当地竖直为 90°", () => {
  const pad = flightGuidance(base, "READY", false);
  expect(pad.pitch).toBeCloseTo(90);
  expect(pad.stage).toBe(true);
  const side = { ...base, position: { x: EARTH.radius, y: 0 } };
  expect(flightGuidance({ ...side, angle: -Math.PI * 2 }, "READY", false).pitch).toBeCloseTo(90);
  expect(flightGuidance({ ...side, angle: -Math.PI / 2 }, "READY", false).pitch).toBeCloseTo(0);
  const moon = moonPosition(0);
  const near = { ...base, position: { x: moon.x - MOON.radius - 50, y: moon.y },
    velocity: moonVelocity(0), angle: Math.PI };
  expect(flightGuidance(near, "FREE_FLIGHT", true, "DESCENT").pitch).toBeCloseTo(90);
});

test("手飞保持竖直至 2 km，首次转弯按松键后的余转提前撤销右键，过转后反向修正", () => {
  const rise = { ...base, ignited: true, throttle: 1, altitude: 1_990 };
  const guide = (angle: number, angularVelocity = 0) => flightGuidance({
    ...rise, altitude: 3_000, angle: angle * Math.PI / 180, angularVelocity
  }, "ASCENT", false);
  expect(flightGuidance(rise, "ASCENT", false).turn).toBeUndefined();
  expect(flightGuidance(rise, "ASCENT", false).detail).toContain("2 km");
  expect(guide(90).turn).toBe("ArrowRight");
  expect(guide(78).turn).toBe("ArrowRight");
  expect(guide(78, -0.18).turn).toBeUndefined();
  expect(guide(35).turn).toBe("ArrowLeft");
  expect(guide(35).detail).toContain("←");
});

test("分离后未点火用 Space，已点火而油门过低用 ↑，自动驾驶不让玩家误接管", () => {
  const stage = { ...base, altitude: 39_000, currentStage: 1 };
  const ignition = flightGuidance(stage, "STAGE_1", false);
  expect(ignition.stage).toBe(true);
  expect(ignition.detail).toContain("Space");
  const running = { ...stage, ignited: true };
  const cold = flightGuidance(running, "STAGE_1", false);
  expect(cold.stage).toBeFalsy();
  expect(cold.power).toBe("ArrowUp");
  expect(cold.detail).toContain("↑");
  const auto = flightGuidance(running, "STAGE_1", true, "ASCENT");
  expect([auto.stage, auto.turn, auto.power]).toEqual([undefined, undefined, undefined]);
});

test("新手误连按空格提前进入三级，低空时仍先竖直爬升，避免指向地平线", () => {
  const game = new FlightGame(config, false);
  game.command("EnterLaunch");
  game.command("CloseHelp");
  for (let i = 0; i < 5; i++) game.command("Space");
  game.advance(1 / 60);
  const { sim } = game.session;
  const cue = flightGuidance(sim.state, sim.mission.phase, false);
  expect(sim.state.currentStage).toBe(2);
  expect(cue.targetPitch).toBe(90);
  expect(cue.turn).toBeUndefined();
  expect(cue.detail).toContain("2 km");
});

test("高弹道先滑行，远地点 70 km 内恢复推进，稳定入轨后收尽油门", () => {
  const state = { ...base, currentStage: 2, altitude: 130_000, ignited: true, throttle: 1,
    angle: 0, velocity: { x: 2_000, y: 1_300 }, orbit: { ...base.orbit, apoapsis: 220_000 } };
  const coast = flightGuidance(state, "INSERTION", false);
  expect(coast.power).toBe("ArrowDown");
  expect(coast.detail).toContain("↓");
  const waiting = flightGuidance({ ...state, ignited: false }, "INSERTION", false);
  expect(waiting.stage).toBeFalsy();
  expect(waiting.detail).toContain("滑行");
  const idle = flightGuidance({ ...state, throttle: 0, angle: -0.27 }, "INSERTION", false);
  expect(idle.detail).not.toContain("点火");
  expect(idle.detail).toContain("油门");
  const inject = flightGuidance({ ...state, throttle: 0, altitude: 155_000 }, "INSERTION", false);
  expect(inject.power).toBe("ArrowUp");
  expect(inject.detail).toContain("↑");
  const orbit = { ...state, orbit: { ...state.orbit, stable: true, periapsis: 125_000 } };
  const cut = flightGuidance(orbit, "FREE_FLIGHT", false);
  expect(cut.power).toBe("ArrowDown");
  expect(cut.detail).toContain("↓");
  const done = flightGuidance({ ...orbit, throttle: 0 }, "FREE_FLIGHT", false);
  expect(done.power).toBeUndefined();
  expect(done.detail).toMatch(/T.*R/);
});

test("切向速度已够但仍快速下降时，收油后提示抬头制动，避免停在等待收油", () => {
  const motion = { position: { x: 0, y: EARTH.radius + 148_000 }, velocity: { x: 8_030, y: -311 } };
  const state = { ...base, ...motion, orbit: orbitalElements(motion), altitude: 148_000, ignited: true,
    currentStage: 2, mass: 10_000 };
  expect(state.orbit.periapsis).toBeLessThan(100_000);
  const turn = flightGuidance({ ...state, angle: -0.8 }, "INSERTION", false);
  expect(turn.turn).toBe("ArrowLeft");
  expect(turn.targetPitch).toBeGreaterThan(70);
  const brake = flightGuidance(state, "INSERTION", false);
  expect(brake.power).toBe("ArrowUp");
  expect(brake.detail).toContain("↑");
});

test("进入交会弹道后按预报提示收油和切图，已点火的逃逸态不误导玩家按 Space", () => {
  const state = { ...base, currentStage: 2, throttle: 1, ignited: true,
    orbit: { ...base.orbit, apoapsis: 13_400_000 } };
  const trim = flightGuidance(state, "FREE_FLIGHT", false, undefined, undefined, "moon-impact");
  expect(trim.title).toContain("月");
  expect(trim.power).toBe("ArrowDown");
  const coast = flightGuidance({ ...state, throttle: 0 }, "FREE_FLIGHT", false, undefined, undefined, "moon-impact", true);
  expect(coast.detail).toContain("返回火箭视角");
  expect(coast.stage).toBeFalsy();
  const drifting = flightGuidance(state, "FREE_FLIGHT", false, undefined, undefined, "closed");
  expect(drifting.power).toBe("ArrowDown");
  expect(drifting.title).not.toContain("稳定");
  const escape = flightGuidance({ ...state, throttle: 0, orbit: { ...state.orbit, apoapsis: Infinity } }, "FREE_FLIGHT", false);
  expect(escape.detail).toContain("↑");
  expect(escape.detail).not.toContain("Space");
});

test.each([12, 18, 24, 36])("手飞只按屏幕提示，按下和松开均延迟 %i 帧，完成两次分级和关机入轨", delay => {
  const game = new FlightGame(config, false);
  game.command("EnterLaunch");
  game.command("CloseHelp");
  const { sim } = game.session;
  const queue: FlightGuidance[] = [];
  let previous: FlightGuidance | undefined;
  let presses = 0, recoveries = 0, stages = 0, simultaneous = 0;
  for (let frame = 0; frame < 9_000; frame++) {
    if (frame > 0 && frame % 300 === 0) game.command("KeyM");
    const { state, phase, autopilot, pilotPhase, wait, primary } = game.frame();
    const guide = flightGuidance(state, phase, autopilot, pilotPhase, wait, primary?.end, game.mapMode);
    if ([guide.power, guide.turn, guide.stage].filter(Boolean).length > 1) simultaneous++;
    queue.push(guide);
    if (queue.length > delay) {
      const cue = queue.shift()!;
      for (const axis of ["turn", "power"] as const) {
        const key = cue[axis], old = previous?.[axis];
        if (key === old) continue;
        if (old) game.command(old, false);
        if (key) { game.command(key); presses++; }
      }
      if (cue.stage && cue.title !== previous?.title) {
        if (game.command("Space") === "separated") stages++;
        presses++;
      }
      previous = cue;
    }
    if (game.advance(1 / 60) === "recovered") recoveries++;
    if (sim.mission.freeFlight && sim.state.throttle === 0) break;
  }
  expect(simultaneous).toBe(0);
  expect(recoveries).toBe(0);
  expect(presses).toBeLessThan(24);
  expect(stages).toBe(2);
  expect(sim.controls.autopilot).toBe(false);
  expect(sim.mission.freeFlight).toBe(true);
  expect(sim.state.throttle).toBe(0);
  expect(sim.state.orbit.stable).toBe(true);
  expect(sim.state.orbit.periapsis).toBeGreaterThanOrEqual(100_000);
});
