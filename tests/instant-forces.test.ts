import { expect, test } from "vitest";
import config from "../src/data/rocket.json";
import { FlightSession, replayFlight } from "../src/game/session";
import { FixedStepSimulator } from "../src/game/simulator";
import { EARTH, atmosphericDensity, dragAcceleration, gravityAcceleration } from "../src/simulation/physics";

function flight() {
  return new FlightSession(new FixedStepSimulator(config, "patched"));
}

test("同一帧点火、调油与分离都按当时的推力和地面支持结算", () => {
  const session = flight();
  const { sim } = session;
  const ready = sim.state;
  const g = EARTH.mu / EARTH.radius ** 2;
  const thrust = config.stages[0]!.thrust / ready.mass;
  session.input("Space");
  expect(sim.state.acceleration).toBeCloseTo(thrust - g, 8);
  session.input("ArrowDown");
  expect(sim.state.acceleration).toBeCloseTo(.98 * thrust - g, 8);
  for (let i = 0; i < 39; i++) session.input("ArrowDown");
  expect(sim.state.acceleration).toBe(0);
  session.input("ArrowUp");
  expect(sim.state.acceleration).toBeGreaterThan(0);
  session.input("Space");
  expect(sim.state.acceleration).toBe(0);
  expect(sim.state.elapsed).toBe(0);
  expect(sim.state.position).toEqual(ready.position);
  expect(ready.acceleration).toBe(0);
});

test("空中分离再点火与转向立即更新加速度，飞行时钟、速度和位置不偷跑", () => {
  const session = flight();
  const { sim } = session;
  session.input("Space");
  for (let n=0; n<1000 && sim.state.altitude < 35_000; n++) session.advance(1/60);
  session.input("Space");
  const coast = sim.state;
  expect(coast.currentStage).toBe(1);
  for (const key of ["Space", "ArrowRight", "ArrowDown"]) {
    session.input(key);
    const { angle, mass, throttle, altitude, position, velocity, elapsed, acceleration } = sim.state;
    const stage = config.stages[1]!;
    const drag = dragAcceleration(velocity, altitude, mass, stage.dragCoefficient, stage.referenceArea, angle);
    const gravity = gravityAcceleration(position);
    const thrust = stage.thrust * throttle / mass;
    expect(acceleration).toBeCloseTo(Math.hypot(gravity.x + drag.x + thrust * Math.cos(angle),
      gravity.y + drag.y + thrust * Math.sin(angle)), 8);
    expect({ position, velocity, elapsed }).toEqual({ position: coast.position, velocity: coast.velocity, elapsed: coast.elapsed });
  }
});

test("返回近地轨道及收油检查点的首帧直接显示实际动压与加速度", () => {
  const session = flight();
  const { sim } = session;
  session.input("Orbit");
  const orbit = sim.state;
  expect(orbit.acceleration).toBeCloseTo(EARTH.mu / (EARTH.radius + orbit.altitude) ** 2, 6);
  expect(orbit.dynamicPressure).toBeCloseTo(.5 * atmosphericDensity(orbit.altitude) * orbit.velocity.x ** 2, 9);
  session.record();
  session.input("Space");
  for (let i=0; i<50; i++) session.input("ArrowDown");
  session.input("KeyR");
  expect(sim.state.throttle).toBe(0);
  expect(sim.state.acceleration).toBe(orbit.acceleration);
  expect(replayFlight(config, JSON.parse(JSON.stringify(session.stop()))).snapshot()).toEqual(sim.snapshot());
});

test("无新气动标识的历史分段引力回放沿用原有的步间读数", () => {
  const session = flight();
  session.record();
  session.input("Orbit");
  session.input("Space");
  session.input("ArrowRight");
  const tape = session.stop();
  delete tape.initial.state.aerodynamics;
  delete tape.initial.mission.checkpoint.aerodynamics;
  expect(replayFlight(config, tape).state.acceleration).toBe(0);
});
