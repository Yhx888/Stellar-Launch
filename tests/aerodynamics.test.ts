import { expect, test } from "vitest";
import config from "../src/data/rocket.json";
import { FlightGame } from "../src/game/application";
import { replayFlight } from "../src/game/session";
import { advanceMotion } from "../src/simulation/dynamics";
import { coastOrbit, createInitialFlightState, forecastFlight, massForStage, stepFlight } from "../src/simulation/flight";
import { orbitalElements } from "../src/simulation/orbit";
import { airData, atmosphericDensity, EARTH, speedOfSound } from "../src/simulation/physics";
import type { FlightState, Vector2 } from "../src/simulation/types";

function flight(altitude: number, velocity: Vector2, angle: number, currentStage = 0): FlightState {
  const position = { x: 0, y: EARTH.radius + altitude };
  return {
    ...createInitialFlightState(config, "patched"), position, velocity, altitude, angle, currentStage,
    mass: massForStage(config, currentStage), orbit: orbitalElements({ position, velocity })
  };
}

const distance = (a: Vector2, b: Vector2) => Math.hypot(a.x - b.x, a.y - b.y);

test("声速按分层温度连续变化，攻角按箭体相对来流的有符号短角计算", () => {
  expect(speedOfSound(0)).toBeCloseTo(340.3, 1);
  expect(speedOfSound(11_000)).toBeCloseTo(295.1, 1);
  expect(speedOfSound(32_000)).toBeGreaterThan(speedOfSound(15_000));
  for (const h of [11_000, 20_000, 32_000, 47_000, 51_000, 71_000, 85_000]) {
    expect(Math.abs(speedOfSound(h + .01) - speedOfSound(h - .01))).toBeLessThan(.001);
  }
  const velocity = { x: -speedOfSound(11_000), y: 0 };
  const state = flight(11_000, velocity, -Math.PI + .09);
  expect(airData(state).mach).toBeCloseTo(1, 8);
  expect(airData(state).angleOfAttack).toBeCloseTo(.09, 8);
  for (const sample of [{ ...state, altitude: 180_000 }, { ...state, velocity: { x: 0, y: 0 } }]) {
    expect(airData(sample)).toEqual({ mach: 0, angleOfAttack: 0 });
  }
});

test("同一高度实际受力有连续跨音速阻力峰，动压不含人为马赫补偿", () => {
  const stage = config.stages[0]!;
  const coefficient = (mach: number) => {
    const speed = mach * 340.294;
    // 贴地水平飞行会在第一步撞地，留出一米高度隔离接触条件。
    const state = flight(1, { x: speed, y: 0 }, 0);
    const dt = 1e-5;
    const moved = advanceMotion(state, stage, dt);
    const q = atmosphericDensity(1) * speed ** 2 / 2;
    expect(Math.abs(moved.dynamicPressure / q - 1)).toBeLessThan(1e-5);
    return (speed - moved.velocity.x) / dt * state.mass / (q * stage.referenceArea);
  };
  expect(coefficient(.45)).toBeCloseTo(stage.dragCoefficient, 5);
  expect(coefficient(1.05)).toBeGreaterThan(coefficient(.6) * 1.25);
  expect(coefficient(1.05)).toBeGreaterThan(coefficient(2.5) * 1.25);
  for (const m of [.8, 1, 1.1, 1.3, 2, 3]) {
    expect(Math.abs(coefficient(m + .0001) - coefficient(m - .0001))).toBeLessThan(.001);
  }
});

test("偏离来流增加阻力并产生反向恢复力矩，左右对称，真空不受影响", () => {
  const yaw = (angle: number, h = 6_000) => advanceMotion(
    flight(h, { x: 650, y: 0 }, angle), config.stages[0]!, 1 / 120
  );
  const left = yaw(.7), right = yaw(-.7);
  expect(650 - left.velocity.x).toBeGreaterThan(1.12 * (650 - yaw(0).velocity.x));
  expect(left.velocity.x).toBeCloseTo(right.velocity.x, 4);
  expect(left.angularVelocity).toBeLessThan(0);
  expect(right.angularVelocity).toBeGreaterThan(0);
  expect(yaw(.7, 75_000).angularVelocity).toBeGreaterThan(left.angularVelocity / 100);
  expect(yaw(.7, 200_000).angularVelocity).toBe(0);
  expect(yaw(.7, 200_000).velocity).toEqual(yaw(0, 200_000).velocity);
});

test("推力预报在细采样下也遵守调用方间隔，并准确保留最后一个非整步样本", () => {
  const state = { ...flight(1_200, { x: 10, y: 277 }, 1.42), ignited: true, throttle: .85 };
  const forecast = forecastFlight(state, config, .213, .01, 2);
  expect(forecast.end).toBe("time");
  expect(forecast.samples.at(-1)!.elapsed).toBeCloseTo(.213, 10);
  for (let i = 1; i < forecast.samples.length; i++) {
    const dt = forecast.samples[i]!.elapsed - forecast.samples[i - 1]!.elapsed;
    expect(dt).toBeGreaterThan(0);
    expect(dt).toBeLessThanOrEqual(.01);
  }
});

test("低空带角速度跨音速点火六秒后滑行，预报关机样本和触地都对齐 120 Hz 实飞", () => {
  const start = { ...flight(1_200, { x: 10, y: 277 }, 1.42), angularVelocity: -.18, ignited: true, throttle: .85 };
  const forecast = forecastFlight(start, config, 360, .25, 6);
  const cutoff = forecast.samples.find(s => Math.abs(s.elapsed - 6) < 1e-8)!;
  let state = start;
  for (let i = 0; i < 720; i++) state = stepFlight(state, config, 1 / 120);
  expect(distance(cutoff.position, state.position)).toBeLessThan(.02);
  expect(distance(cutoff.velocity, state.velocity)).toBeLessThan(.002);
  state = { ...state, throttle: 0 };
  for (let i = 0; i < 43_200 && !state.crashed; i++) state = stepFlight(state, config, 1 / 120);
  expect(state.impact).toBe("earth");
  expect(forecast.end).toBe("earth-impact");
  const end = forecast.samples.at(-1)!;
  expect(distance(end.position, state.position)).toBeLessThan(1);
  expect(Math.abs(end.elapsed - state.elapsed)).toBeLessThan(.005);
});

test.each([0, 1, 2])("第 %i 级再入预报跟踪姿态、质量与攻角，触地时刻和位置匹配实飞", stage => {
  const start = { ...flight(65_000, { x: 3800, y: -1800 }, -1.7, stage), angularVelocity: .19 };
  const path = coastOrbit(start, config);
  const aligned = coastOrbit({ ...start, angle: Math.atan2(-1800, 3800), angularVelocity: 0 }, config);
  let state = start;
  for (let i = 0; i < 24_000 && !state.crashed; i++) state = stepFlight(state, config, 1 / 120);
  const end = path.samples.at(-1)!;
  expect(state.impact).toBe("earth");
  expect(path.end).toBe("earth-impact");
  expect(Math.abs(end.elapsed - aligned.samples.at(-1)!.elapsed)).toBeGreaterThan(.1);
  expect(distance(end.position, state.position)).toBeLessThan(1);
  expect(Math.abs(end.elapsed - state.elapsed)).toBeLessThan(.005);
  expect(distance(end.velocity, state.velocity)).toBeLessThan(.1);
});

test("近地点仍有 60 km 的低轨受阻力再入，不能假闭合或在接触前耗尽步数", () => {
  const radius = EARTH.radius + 144_000;
  const a = (radius + EARTH.radius + 60_000) / 2;
  const velocity = { x: Math.sqrt(EARTH.mu * (2 / radius - 1 / a)), y: 0 };
  let state = { ...flight(144_000, velocity, -.9, 2), angularVelocity: .19 };
  expect(state.orbit.periapsis).toBeCloseTo(60_000, 4);
  const path = coastOrbit(state, config);
  expect(path.end).toBe("earth-impact");
  for (let i = 0; i < 300_000 && !state.crashed; i++) state = stepFlight(state, config, 1 / 120);
  expect(state.impact).toBe("earth");
  const end = path.samples.at(-1)!;
  expect(distance(end.position, state.position)).toBeLessThan(1);
  expect(Math.abs(end.elapsed - state.elapsed)).toBeLessThan(.005);
});

test("从真空下降至大气层时预报已考虑后续阻力和姿态阻尼，不到大气边缘才跳变", () => {
  let state = { ...flight(320_000, { x: 1900, y: -2700 }, -.35, 1), angularVelocity: -.19 };
  const before = coastOrbit(state, config);
  let entry: Vector2 | undefined;
  for (let i = 0; i < 30_000 && !state.crashed; i++) {
    state = stepFlight(state, config, 1 / 120);
    if (!entry && state.altitude < EARTH.atmosphereHeight) entry = coastOrbit(state, config).points.at(-1)!;
  }
  expect(state.impact).toBe("earth");
  expect(distance(entry!, state.position)).toBeLessThan(1);
  expect(distance(before.points.at(-1)!, state.position)).toBeLessThan(1);
});

test("新旧分段引力记录按各自气动版本重放，重发保留版本，拒绝未知或检查点错配", () => {
  const game = new FlightGame(config, false);
  const { session } = game;
  expect(session.sim.state.aerodynamics).toBe("compressible");
  session.record();
  session.input("Restart");
  session.input("Space");
  for (let i = 0; i < 300; i++) session.advance(1 / 60);
  const tape = JSON.parse(JSON.stringify(session.stop()));
  expect(replayFlight(config, tape).snapshot()).toEqual(session.sim.snapshot());
  tape.initial.state.aerodynamics = "unknown";
  expect(() => replayFlight(config, tape)).toThrow(/快照/);
  delete tape.initial.state.aerodynamics;
  expect(() => replayFlight(config, tape)).toThrow(/快照/);
  delete tape.initial.mission.checkpoint.aerodynamics;
  const old = replayFlight(config, tape);
  expect(old.state.altitude).toBeCloseTo(4187.434948, 5);
  expect(old.state.velocity.y).toBeCloseTo(544.878734, 5);
  expect(Math.abs(old.state.altitude - session.sim.state.altitude)).toBeGreaterThan(1);
});
