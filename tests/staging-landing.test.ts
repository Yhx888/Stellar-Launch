import { expect, test } from "vitest";
import config from "../src/data/rocket.json";
import { FlightSession, replayFlight } from "../src/game/session";
import { FixedStepSimulator } from "../src/game/simulator";
import { createInitialFlightState, separateStage, stepFlight } from "../src/simulation/flight";
import { EARTH, MOON, moonPosition, moonVelocity } from "../src/simulation/physics";
import { orbitalElements } from "../src/simulation/orbit";
import { relativeMotion } from "../src/simulation/world";

function ascent() {
  return { ...createInitialFlightState(config, "patched"), aerodynamics: "compressible" as const,
    elapsed: 40, position: { x: 0, y: EARTH.radius + 35_000 }, altitude: 35_000,
    angle: 1.2, ignited: true, throttle: 1, velocity: { x: 400, y: 1460 } };
}

test("两次分离分别守恒线动量，分离弹簧只沿箭轴施加冲量，根数与径向速度同步刷新", () => {
  let before = ascent();
  for (let i = 0; i < 2; i++) {
    const next = separateStage(before, config);
    const spent = next.detached!;
    expect(spent).toBeDefined();
    expect(next.ignited).toBe(false);
    expect(next.position).toEqual(before.position);
    expect(spent.position).toEqual(before.position);
    expect(spent.index).toBe(i);
    for (const key of ["x", "y"] as const) {
      const total = next.mass * next.velocity[key] + config.stages[i]!.wetMass * spent.velocity[key];
      expect(total).toBeCloseTo(before.mass * before.velocity[key], 6);
      const axis = key === "x" ? Math.cos(before.angle) : Math.sin(before.angle);
      expect(next.velocity[key] - spent.velocity[key]).toBeCloseTo(1.5 * axis, 9);
    }
    expect(next.orbit).toEqual(orbitalElements(next));
    expect(next.prevRadialVel).toBeCloseTo(next.velocity.y, 8);
    expect(next.dynamicPressure).toBeGreaterThan(0);
    expect(next.acceleration).toBeGreaterThan(9);
    before = { ...next, aerodynamics: "compressible", ignited: true };
  }
  expect(separateStage(before, config)).toBe(before);
});

test("离架前不能靠分级弹簧起飞，历史飞行无额外冲量", () => {
  const pad = createInitialFlightState(config, "patched");
  const old = { ...ascent(), aerodynamics: undefined };
  for (const start of [pad, old]) {
    const next = separateStage(start, config);
    expect(next.detached).toBeUndefined();
    expect(next.velocity).toEqual(start.velocity);
  }
});

test("关机的废级独立下落，主箭再点火不带走废级，数秒后停止跟踪", () => {
  const initial = separateStage(ascent(), config);
  let coast = initial, burn = { ...initial, ignited: true };
  for (let i = 0; i < 120; i++) {
    coast = stepFlight(coast, config, 1 / 120);
    burn = stepFlight(burn, config, 1 / 120);
  }
  expect(burn.detached).toBeDefined();
  expect(burn.detached).toEqual(coast.detached);
  expect(burn.detached!.velocity.y).toBeLessThan(initial.detached!.velocity.y - 9);
  expect(burn.position.y - burn.detached!.position.y).toBeGreaterThan(21);
  expect(coast.position.y - coast.detached!.position.y).toBeGreaterThan(0);
  for (let i = 0; i < 600; i++) burn = stepFlight(burn, config, 1 / 120);
  expect(burn.detached).toBeUndefined();
});

test("分级动画期间录制、暂存、恢复和回放互不串改，错误废级快照被拒绝", () => {
  const session = new FlightSession(new FixedStepSimulator(config, "patched"));
  session.sim.state = ascent();
  session.input("Space");
  const saved = session.sim.snapshot();
  expect(saved.state.detached).toBeDefined();
  expect(saved.state.detached!.position).not.toBe(session.sim.state.detached!.position);
  session.record();
  session.input("Space");
  for (let i = 0; i < 30; i++) session.advance(1 / 60);
  const tape = JSON.parse(JSON.stringify(session.stop()));
  expect(replayFlight(config, tape).snapshot()).toEqual(session.sim.snapshot());
  session.input("KeyR");
  expect(session.sim.state.detached).toBeDefined();
  for (const patch of [{index: 2}, {velocity: null}, {releasedAt: 200}, {angle: "NaN"}]) {
    const state = { ...saved.state, detached: { ...saved.state.detached, ...patch } };
    expect(() => replayFlight(config, { ...tape, initial: { ...saved, state } })).toThrow(/快照/);
  }
});

test("连续分离时先前一级仍独立滑行，记录、恢复和两段失效时刻互不影响", () => {
  const sim = new FixedStepSimulator(config, "patched");
  const session = new FlightSession(sim);
  sim.state = ascent();
  session.input("Space");
  session.input("Space");
  for (let i=0; i<20; i++) session.advance(1/60);
  const first = sim.state.detached!;
  session.input("Space");
  expect(sim.state.earlierStage).toEqual(first);
  const saved = sim.snapshot();
  expect(saved.state.earlierStage!.position).not.toBe(first.position);
  session.record();
  session.input("Space");
  for (let i=0; i<71; i++) session.advance(1/60);
  expect(sim.state.earlierStage).toBeUndefined();
  expect(sim.state.detached?.index).toBe(1);
  const tape = JSON.parse(JSON.stringify(session.stop()));
  expect(replayFlight(config,tape).snapshot()).toEqual(sim.snapshot());
  session.input("KeyR");
  expect(sim.state.earlierStage).toEqual(first);
  for (const patch of [{index: 1}, {velocity: null}, {releasedAt: sim.state.elapsed+2}]) {
    const state = { ...saved.state, earlierStage: { ...first, ...patch } };
    expect(() => replayFlight(config,{ ...tape, initial: { ...saved,state } })).toThrow(/快照/);
  }
});

function touchdown(inward: number, sideways: number, angle: number) {
  const t = 58;
  const moon = moonPosition(t), v = moonVelocity(t);
  const position = { x: moon.x, y: moon.y + MOON.radius + .01 };
  const velocity = { x: v.x + sideways, y: v.y - inward };
  const state = { ...createInitialFlightState(config, "patched"), aerodynamics: "compressible" as const,
    position, velocity, altitude: Math.hypot(position.x, position.y) - EARTH.radius, elapsed: t, angle };
  return stepFlight(state, config, 1 / 120);
}

test("触月报告保留制动前的法向和横向速度，着陆后才与移动月面同步", () => {
  const landed = touchdown(3, -4, Math.PI / 2 + .19);
  expect(landed.landed).toBe(true);
  expect(relativeMotion(landed, "moon").speed).toBeLessThan(1e-7);
  expect(landed.contact).toBeDefined();
  expect(landed.contact!.descent).toBeCloseTo(3.0054, 3);
  expect(landed.contact!.drift).toBeCloseTo(-4, 4);
  expect(landed.contact!.tilt).toBeCloseTo(.19, 4);
  const collision = touchdown(3, 19, Math.PI / 2);
  expect(collision.crashed).toBe(true);
  expect(collision.contact!.drift).toBeCloseTo(19, 4);
  expect(collision.landed).toBe(false);
});

test("坏的接地读数不会通过回放校验，也不能附到飞行中的箭体", () => {
  const sim = new FixedStepSimulator(config, "patched");
  const session = new FlightSession(sim);
  sim.state = touchdown(3, 1, Math.PI / 2);
  session.record();
  const tape = JSON.parse(JSON.stringify(session.stop()));
  expect(replayFlight(config, tape).snapshot()).toEqual(sim.snapshot());
  const state = tape.initial.state;
  for (const contact of [null, {}, {descent: 0, drift: 22, tilt: 0}, {descent: -2, drift: 2, tilt: 0}]) {
    expect(() => replayFlight(config, { ...tape, initial: { ...tape.initial, state: { ...state, contact } } })).toThrow(/快照/);
  }
  tape.initial.mission.checkpoint.contact = { descent: 2, drift: 1, tilt: 0 };
  expect(() => replayFlight(config, tape)).toThrow(/快照/);
});
