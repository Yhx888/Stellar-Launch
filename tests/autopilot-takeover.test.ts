import { expect, test } from "vitest";
import config from "../src/data/rocket.json";
import { FlightGame } from "../src/game/application";
import { replayFlight } from "../src/game/session";
import { coastOrbit } from "../src/simulation/flight";
import { circularOrbitSpeed, orbitalElements } from "../src/simulation/orbit";
import { EARTH, MOON, MOON_SOI_RADIUS } from "../src/simulation/physics";
import { flightGuidance } from "../src/ui/guidance";

function inOrbit() {
  const game = new FlightGame(config, true);
  game.command("Orbit");
  return game;
}

test.each([13.6, 21.1])("近地顺行点火 %s 秒后没有交会，接管先制动回到安全轨道", seconds => {
  const game = inOrbit();
  const { sim } = game.session;
  game.command("Space");
  for (let i = 0; i < seconds * 10; i++) game.advance(.1);
  expect(Number.isFinite(sim.state.orbit.apoapsis)).toBe(seconds < 20);
  expect(coastOrbit(sim.state, config).approach).toBeUndefined();
  game.session.record();
  expect(game.command("KeyA")).toBe("automatic");
  game.advance(1 / 60);
  expect(sim.moonAutopilot.phase).toBe("ASCENT");
  expect(sim.effectiveTimeScale).toBe(1);
  const cue = flightGuidance(sim.state, sim.mission.phase, true, sim.moonAutopilot.phase);
  expect(cue.title).toContain("修正轨道");
  expect(cue.detail).not.toContain("顺行");
  for (let i = 0; i < 400 && sim.moonAutopilot.phase !== "WAIT"; i++) game.advance(.1);
  expect(sim.state.orbit.stable).toBe(true);
  expect(sim.state.throttle).toBe(0);
  expect(sim.moonAutopilot.phase).toBe("WAIT");
  expect(replayFlight(config, JSON.parse(JSON.stringify(game.session.stop()))).snapshot()).toEqual(sim.snapshot());
});

test.each([0, 1])("收油后擦过下降范围或完全错过月球时不能巡航，额外点火 %i 步", steps => {
  const game = inOrbit();
  const { sim } = game.session;
  game.command("Space");
  for (let i = 0; i < 127; i++) game.advance(.1);
  game.advance(steps / 120);
  const before = sim.state;
  expect(coastOrbit(before, config).end).toBe("moon-impact");
  expect(game.command("KeyA")).toBe("automatic");
  expect(sim.state).toBe(before);
  expect(sim.moonAutopilot.phase).toBe("ASCENT");
  for (let i = 0; i < 12; i++) game.advance(.1);
  expect(sim.state.throttle).toBe(0);
  const { approach } = coastOrbit(sim.state, config);
  if (steps === 0) {
    expect(approach?.kind).toBe("flyby");
    expect(approach!.altitude + MOON.radius).toBeGreaterThan(MOON_SOI_RADIUS * .95);
  } else expect(approach).toBeUndefined();
  expect(sim.effectiveTimeScale).toBe(1);
});

test("近地高速俯冲已无制动距离时不宣称可以自动纠偏", () => {
  const game = inOrbit();
  const { sim } = game.session;
  const velocity = { x: 10_000, y: -7_000 };
  sim.state = { ...sim.state, velocity, orbit: orbitalElements({ position: sim.state.position, velocity }) };
  expect(sim.state.orbit.apoapsis).toBe(Infinity);
  expect(coastOrbit(sim.state, config).end).toBe("earth-impact");
  expect(game.command("KeyA")).toBe("takeoverUnavailable");
  expect(sim.controls.autopilot).toBe(false);
});

const farRadius = 30_000_000;
test.each([circularOrbitSpeed(farRadius), 4300, 6000])("地月系统外无交会，速度 %s m/s 时明确拒绝接管", speed => {
  const game = inOrbit();
  const { sim } = game.session;
  const position = { x: farRadius, y: 0 };
  const velocity = { x: 0, y: -speed };
  sim.state = { ...sim.state, altitude: farRadius - EARTH.radius, position, velocity, orbit: orbitalElements({ position, velocity }) };
  const before = sim.state;
  expect(coastOrbit(before, config).approach).toBeUndefined();
  game.session.record();
  for (let i = 0; i < 4; i++) game.command("KeyT");
  expect(sim.effectiveTimeScale).toBe(64);
  expect(game.command("KeyA")).toBe("takeoverUnavailable");
  expect(sim.controls.autopilot).toBe(false);
  expect(sim.state).toBe(before);
  game.advance(.1);
  expect(sim.effectiveTimeScale).toBe(1);
  expect(sim.state.elapsed - before.elapsed).toBeCloseTo(.1, 9);
  expect(sim.moonAutopilot.phase).not.toBe("CRUISE");
  if (Number.isFinite(sim.state.orbit.apoapsis)) {
    expect(flightGuidance(sim.state, "FREE_FLIGHT", false).detail).toContain("尝试接管");
    if (!sim.state.orbit.stable) expect(flightGuidance(sim.state, "INSERTION", false).detail).toContain("尝试接管");
  }
  expect(replayFlight(config, JSON.parse(JSON.stringify(game.session.stop()))).snapshot()).toEqual(sim.snapshot());
  game.command("KeyR");
  expect(flightGuidance(sim.state, "FREE_FLIGHT", false).detail).toContain("按 A 自动奔月");
  expect(game.command("KeyA")).toBe("automatic");
});

test("真实奔月途中手动微调后重新接管，仍可完成月面软着陆", { timeout: 20_000 }, () => {
  const game = inOrbit();
  const { sim } = game.session;
  game.command("KeyA");
  for (let i = 0; i < 2000 && sim.state.altitude < 3_000_000; i++) game.advance(.1);
  expect(sim.moonAutopilot.phase).toBe("CRUISE");
  expect(game.command("ArrowRight")).toBe("manual");
  expect(sim.effectiveTimeScale).toBe(1);
  game.advance(.1);
  game.command("ArrowRight", false);
  expect(coastOrbit(sim.state, config).approach?.kind).toBe("impact");
  expect(game.command("KeyA")).toBe("automatic");
  game.advance(.1);
  expect(sim.moonAutopilot.phase).toBe("CRUISE");
  expect(sim.effectiveTimeScale).toBe(64);
  for (let i = 0; i < 2000 && !sim.state.landed; i++) game.advance(.1);
  expect(sim.state.landed).toBe(true);
});

test("缺少新气动标志的历史回放保留原有的接管相位和倍率", () => {
  const game = inOrbit();
  game.command("Space");
  for (let i = 0; i < 211; i++) game.advance(.1);
  game.session.record();
  game.command("KeyA");
  game.advance(.1);
  const tape = game.session.stop();
  delete tape.initial.state.aerodynamics;
  delete tape.initial.mission.checkpoint.aerodynamics;
  const replay = replayFlight(config, JSON.parse(JSON.stringify(tape)));
  expect(replay.moonAutopilot.phase).toBe("CRUISE");
  expect(replay.effectiveTimeScale).toBe(64);
});
