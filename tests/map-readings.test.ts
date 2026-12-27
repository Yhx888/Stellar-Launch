import { expect, test } from "vitest";
import config from "../src/data/rocket.json";
import { FixedStepSimulator } from "../src/game/simulator";
import { trajectoryFollow, trajectoryFrame } from "../src/render/trajectory";
import { coastOrbit, createInitialFlightState } from "../src/simulation/flight";
import { orbitalElements } from "../src/simulation/orbit";
import { EARTH, MOON, moonPosition, moonVelocity } from "../src/simulation/physics";
import { trajectory } from "../src/simulation/transfer";
import type { Motion } from "../src/simulation/types";
import { mapReadings } from "../src/ui/mapReadings";
import { flightGuidance } from "../src/ui/guidance";
import { escaping, lunarDeparture, lunarImpact, returning } from "./flight-cases";

function flight(motion: Motion) {
  const { position } = motion;
  return { ...createInitialFlightState(config, "patched"), ...motion,
    altitude: Math.hypot(position.x, position.y) - EARTH.radius, orbit: orbitalElements(motion) };
}

function nearMoon(height: number, descent: number) {
  const elapsed = 127;
  const moon = moonPosition(elapsed), v = moonVelocity(elapsed);
  return flight({ elapsed, position: { x: moon.x, y: moon.y + MOON.radius + height },
    velocity: { x: v.x + 3, y: v.y - descent } });
}

test("待发与着陆静止时无速度方向，地心读数仍保留月球的真实公转速度", () => {
  const pad = mapReadings(createInitialFlightState(config, "patched"));
  expect(pad.speed).toBe(0);
  expect(pad.direction).toBeUndefined();
  expect(pad.event).toBeUndefined();
  expect(pad.earth.label).toBe("地球 · 0 m · 0 m/s");
  const atMoon = nearMoon(0, 0);
  const landed = mapReadings({ ...atMoon, landed: true, velocity: moonVelocity(atMoon.elapsed) });
  expect(landed.earth.speed).toBeCloseTo(Math.abs(MOON.angularSpeed) * MOON.orbitRadius, 7);
  expect(landed.moon.speed).toBe(0);
  expect(landed.speed).toBe(0);
  expect(landed.direction).toBeUndefined();
});

test("刚离架时一米每秒以内的速度不误报静止", () => {
  const sim = new FixedStepSimulator(config, "patched");
  sim.ignite();
  sim.update(1 / 360);
  const reading = mapReadings(sim.state);
  expect(reading.direction).toBeCloseTo(Math.PI / 2, 6);
  expect(reading.speedLabel).toBe("<1 m/s");
  expect(reading.earth.label).toContain("<1 m/s");
});

test("地心轨道速度方向取速度矢量，不受箭体姿态影响，闭合轨道不报撞击", () => {
  const sim = new FixedStepSimulator(config, "patched");
  sim.enterFreeFlight();
  const state = { ...sim.state, angle: Math.PI };
  const reading = mapReadings(state, coastOrbit(state, config));
  expect(reading.direction).toBeCloseTo(0, 8);
  expect(reading.speed).toBeCloseTo(state.velocity.x, 8);
  expect(reading.earth.altitude).toBeCloseTo(150_000, 6);
  expect(reading.earth.label).toBe("地球 · 150.0 km · 7.82 km/s");
  expect(reading.speedLabel).toBe("7.82 km/s");
  expect(reading.event).toBeUndefined();
});

test.each([[18.1624, "18.16"], [18.0032, ">18.00"], [17.991, "17.99"]] as const)(
  "触月前一帧的地图与驾驶指引均保留离地余量和接地限速附近的合速 %s", (speed, expected) => {
    const state = nearMoon(.174, Math.sqrt(speed*speed - 9));
    const label = expected + " m/s";
    const reading = mapReadings(state);
    expect(reading.speedLabel).toBe(label);
    expect(reading.moon.label).toBe("月球 · 0.17 m · " + label);
    const guide = flightGuidance(state, "FREE_FLIGHT", false);
    expect(guide.detail).toContain("0.17 m");
    expect(guide.detail).toContain(label);
  });

test("近月随动时显示月面相对速度，触月时间仍是实际仿真时差", () => {
  const state = nearMoon(20, 4);
  const primary = coastOrbit(state, config);
  const display = trajectoryFrame(state, primary);
  expect(display.follow).toBe(1);
  const reading = mapReadings(state, primary);
  expect(reading.speed).toBeCloseTo(5, 8);
  expect(reading.direction).toBeCloseTo(Math.atan2(-4, 3), 8);
  expect(reading.moon.label).toBe("月球 · 20 m · 5 m/s");
  expect(reading.event).toMatchObject({ kind: "moon-impact", point: display.forward.at(-1), label: "触月 · 00:04" });
  expect(reading.event!.seconds).toBeCloseTo(primary.samples.at(-1)!.elapsed - state.elapsed, 8);
});

test("参考系过渡时速度与主线同向，复用已知随动比例不会遍历或复制轨迹", () => {
  const state = nearMoon(2_763_000, 1200);
  const primary = coastOrbit(state, config);
  const display = trajectoryFrame(state, primary);
  expect(trajectoryFollow(state, primary)).toBeCloseTo(.5, 8);
  const samples = new Proxy(primary.samples, {
    get(list, key, receiver) {
      if (key === Symbol.iterator || key === "map" || key === "slice") throw new Error("重复读取轨迹");
      return Reflect.get(list, key, receiver);
    }
  });
  const reading = mapReadings(state, { ...primary, samples }, display.follow);
  const velocity = moonVelocity(state.elapsed);
  const x = state.velocity.x - velocity.x * .5, y = state.velocity.y - velocity.y * .5;
  expect(reading.speed).toBeCloseTo(Math.hypot(x, y), 7);
  expect(reading.direction).toBeCloseTo(Math.atan2(y, x), 8);
  expect(reading.event!.point).toEqual(display.forward.at(-1));
  expect(reading).toEqual(mapReadings(state, primary));
});

test("返地前先报掠月，分别标出最近点与真正的撞地终点，不串用倒计时", () => {
  const state = flight(returning);
  const primary = coastOrbit(state, config);
  const reading = mapReadings(state, primary);
  expect(reading.event).toMatchObject({ kind: "flyby", point: primary.approach!.sample.position,
    label: "掠月 3838 km · 33:45" });
  expect(reading.impact).toMatchObject({ kind: "earth-impact", point: primary.points.at(-1), label: "撞地 · 06:21:45" });
  expect(reading.event!.seconds).toBeCloseTo(primary.approach!.sample.elapsed - state.elapsed, 8);
  expect(reading.impact!.seconds).toBeCloseTo(primary.samples.at(-1)!.elapsed - state.elapsed, 8);
});

test.each([[lunarDeparture, "earth-impact"], [lunarImpact, "moon-impact"], [escaping, "flyby"]] as const)(
  "出入月球影响球时保留地心矢量和真实事件 %s", (motion, kind) => {
    const state = flight(motion);
    const primary = coastOrbit(state, config);
    const reading = mapReadings(state, primary);
    expect(reading.direction).toBeCloseTo(Math.atan2(state.velocity.y, state.velocity.x), 8);
    expect(reading.event!.kind).toBe(kind);
    expect(reading.event!.point).toEqual(kind === "flyby" ? primary.approach!.sample.position : primary.points.at(-1));
    if (kind === "flyby") expect(reading.impact).toBeUndefined();
  });

test("只有真实接触或已确认的掠月才能标注事件，不把预报截止点和损坏样本当作落点", () => {
  const state = nearMoon(20, 4);
  const path = coastOrbit(state, config);
  for (const end of ["range", "time", "budget", "invalid", "inactive"] as const) {
    const cut = { ...trajectory(path.samples, end), encounterTime: path.encounterTime };
    expect(mapReadings(state, cut).event).toBeUndefined();
  }
  const falseEnd = { ...state, elapsed: state.elapsed + 10 };
  expect(mapReadings(state, trajectory([state, falseEnd], "earth-impact")).event).toBeUndefined();
  expect(mapReadings(state, trajectory([state, falseEnd], "moon-impact")).event).toBeUndefined();
  expect(mapReadings({ ...state, elapsed: state.elapsed + 20 }, path).event).toBeUndefined();
  expect(mapReadings({ ...state, crashed: true }, path).event).toBeUndefined();
  expect(mapReadings({ ...state, velocity: { x: 0, y: 6200 } }, path).event).toBeUndefined();
});
