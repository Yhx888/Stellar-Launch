import { expect, test } from "vitest";
import config from "../src/data/rocket.json";
import { FlightGame } from "../src/game/application";
import { shortestAngleDifference } from "../src/game/autopilot";
import { moonInstruments, refreshForces } from "../src/simulation/flight";
import { orbitalElements } from "../src/simulation/orbit";
import { EARTH, MOON, moonPosition, moonVelocity } from "../src/simulation/physics";
import type { FlightState } from "../src/simulation/types";
import { relativeMotion } from "../src/simulation/world";

function lunarPosition(state: FlightState) {
  const moon = moonPosition(state.elapsed, state.gravityModel);
  return { x: state.position.x - moon.x, y: state.position.y - moon.y };
}

test("实飞进月先沿逆速方向制动，保留进近弧度并在低空消除横移", { timeout: 20_000 }, () => {
  const game = new FlightGame(config, false, "continuous");
  game.command("EnterLaunch");
  game.command("CloseHelp");
  game.command("KeyA");
  const { sim } = game.session;
  let entry: FlightState | undefined, approach: FlightState | undefined, low: FlightState | undefined;
  let deltaV = 0;
  for (let i = 0; i < 18_000 && !sim.state.landed; i++) {
    const before = sim.state;
    if (game.advance(1 / 60) === "recovered") throw Error("进近中意外恢复");
    if (sim.moonAutopilot.phase !== "DESCENT") continue;
    const state = sim.state, h = relativeMotion(state, "moon").gap;
    entry ??= state;
    if (h <= 1_292_000) approach ??= state;
    if (h <= 150_000) low ??= state;
    // 按实际仿真时长累计推力冲量，避免高倍率帧的长燃烧被低估。
    deltaV += config.stages[2]!.thrust / state.mass * (before.throttle + state.throttle) / 2 * (state.elapsed - before.elapsed);
  }
  expect(sim.state.landed).toBe(true);
  const a = lunarPosition(entry!), b = lunarPosition(approach!), c = lunarPosition(sim.state);
  // 不经过屏幕变换，直接量取中途位置到入月点与接地点连线的垂距。
  const bend = Math.abs((b.x-a.x)*(c.y-a.y) - (b.y-a.y)*(c.x-a.x)) / Math.hypot(c.x-a.x, c.y-a.y);
  expect(bend).toBeGreaterThan(100_000);
  const { drift, descent, tilt } = moonInstruments(approach!);
  expect(Math.abs(drift)).toBeGreaterThan(150);
  expect(Math.abs(shortestAngleDifference(tilt, Math.atan2(drift, descent)))).toBeLessThan(Math.PI / 18);
  expect(Math.abs(moonInstruments(low!).drift)).toBeLessThan(1);
  expect(deltaV).toBeLessThan(3100);
});

test.each([-2300, 2300])("月高 800 km、横移 %i m/s 时交还驾驶，提前平滑削减侧速", drift => {
  const game = new FlightGame(config, true, "continuous");
  game.command("Orbit");
  const { sim } = game.session;
  const moon = moonPosition(0, "continuous"), speed = moonVelocity(0, "continuous");
  const normal = .8, x = Math.cos(normal), y = Math.sin(normal), radius = MOON.radius + 800_000;
  const position = { x: moon.x + radius*x, y: moon.y + radius*y };
  const velocity = { x: speed.x + drift*y - 2800*x, y: speed.y - drift*x - 2800*y };
  sim.state = refreshForces({ ...sim.state, position, velocity, angle: normal + 2.7,
    altitude: Math.hypot(position.x, position.y) - EARTH.radius, orbit: orbitalElements({ position, velocity })
  }, config);
  expect(game.command("KeyA")).toBe("automatic");
  let mid: number | undefined, maxTurn = 0;
  for (let i = 0; i < 30 * 120 && !sim.state.landed; i++) {
    const before = sim.state;
    if (game.advance(1 / 30) === "recovered") throw Error("高速接管中意外恢复");
    maxTurn = Math.max(maxTurn, Math.abs(shortestAngleDifference(before.angle, sim.state.angle)) * 30);
    if (relativeMotion(sim.state, "moon").gap < 500_000) mid ??= Math.abs(moonInstruments(sim.state).drift);
  }
  expect(sim.state.landed).toBe(true);
  expect(maxTurn).toBeLessThan(6.5);
  expect(mid).toBeGreaterThan(250);
  expect(mid).toBeLessThan(1800);
});
