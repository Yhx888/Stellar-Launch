import { expect, test } from "vitest";
import config from "../src/data/rocket.json";
import { FlightGame } from "../src/game/application";
import { MoonMissionAutopilot, shortestAngleDifference } from "../src/game/autopilot";
import { replayFlight } from "../src/game/session";
import { createInitialFlightState, moonInstruments } from "../src/simulation/flight";
import { MOON, moonPosition, moonVelocity } from "../src/simulation/physics";
import { relativeMotion } from "../src/simulation/world";

test("离月面 20 m 手动加油一秒再交回自动驾驶，箭体保持朝上并完成软着陆", { timeout: 15_000 }, () => {
  const game = new FlightGame(config, true);
  game.command("Orbit");
  game.command("KeyA");
  const { sim } = game.session;
  for (let i = 0; i < 18_000 && relativeMotion(sim.state, "moon").gap > 20; i++) game.advance(1 / 60);
  expect(relativeMotion(sim.state, "moon").gap).toBeGreaterThan(19);
  expect(sim.moonAutopilot.phase).toBe("DESCENT");
  game.session.record();
  expect(game.command("ArrowUp")).toBe("manual");
  for (let i = 0; i < 60; i++) game.advance(1 / 60);
  game.command("ArrowUp", false);
  expect(moonInstruments(sim.state).descent).toBeLessThan(-10);
  expect(game.command("KeyA")).toBe("automatic");
  let tilt = 0;
  let event;
  for (let i = 0; i < 2_400 && !event; i++) {
    event = game.advance(1 / 60);
    tilt = Math.max(tilt, Math.abs(moonInstruments(sim.state).tilt));
  }
  expect(event).toBe("landed");
  expect(tilt).toBeLessThan(.05);
  expect(sim.state.contact!.descent).toBeLessThan(5);
  expect(replayFlight(config, JSON.parse(JSON.stringify(game.session.stop()))).snapshot()).toEqual(sim.snapshot());
});

test.each([0, 2.7, -1.4])("低空上升时按当地法线回正，旧回放保留原制导方向，方位 %s", angle => {
  const moon = moonPosition(0), speed = moonVelocity(0);
  const position = { x: moon.x + (MOON.radius + 15) * Math.cos(angle), y: moon.y + (MOON.radius + 15) * Math.sin(angle) };
  const velocity = { x: speed.x + 11 * Math.cos(angle), y: speed.y + 11 * Math.sin(angle) };
  const state = { ...createInitialFlightState(config, "patched"), position, velocity, angle };
  const pilot = new MoonMissionAutopilot(config);
  pilot.sync(state);
  const old = pilot.plan({ ...state, aerodynamics: undefined });
  expect(Math.abs(shortestAngleDifference(angle, old.targetAngle))).toBeCloseTo(Math.PI, 6);
  const plan = pilot.plan(state);
  expect(plan.phase).toBe("DESCENT");
  expect(shortestAngleDifference(angle, plan.targetAngle)).toBeCloseTo(0, 6);
  expect(plan.throttle).toBe(0);
  expect(plan.ignite).toBe(false);
});

test("低空环月时仍须沿切向制动，不能因法向推力归零持续绕月滑行", () => {
  const moon = moonPosition(0), speed = moonVelocity(0);
  const radius = MOON.radius + 12_000;
  const position = { x: moon.x, y: moon.y + radius };
  const velocity = { x: speed.x + Math.sqrt(MOON.mu / radius), y: speed.y };
  const state = { ...createInitialFlightState(config, "patched"), position, velocity, angle: Math.PI };
  const pilot = new MoonMissionAutopilot(config);
  pilot.sync(state);
  const plan = pilot.plan(state);
  expect(plan.throttle).toBeGreaterThan(0);
  expect(shortestAngleDifference(Math.PI, plan.targetAngle)).toBeCloseTo(0, 6);
});
