import { expect, test } from "vitest";
import config from "../src/data/rocket.json";
import { FlightGame } from "../src/game/application";
import { FlightPredictions } from "../src/game/prediction";
import { coastOrbit, createInitialFlightState, massForStage } from "../src/simulation/flight";
import { orbitalElements } from "../src/simulation/orbit";
import { EARTH } from "../src/simulation/physics";
import { predictTransfer } from "../src/simulation/transfer";
import { relativeMotion } from "../src/simulation/world";
import type { Vector2 } from "../src/simulation/types";
import { dot, magnitude } from "../src/simulation/vector";

function sweep(points: readonly Vector2[]) {
  let angle = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i-1]!, b = points[i]!;
    angle += Math.atan2(a.x*b.y - a.y*b.x, dot(a,b));
  }
  return angle;
}

test("正式自动入轨过零时保留后向弧，只在实飞预报未扫过的方位延伸，稳定后只留一圈", () => {
  const game = new FlightGame(config, false, "continuous");
  for (const code of ["EnterLaunch", "CloseHelp", "KeyA"]) game.command(code);
  let previous = 0, crossing = false, clipped = false;
  for (let i = 0; i < 3600; i++) {
    game.advance(1/60);
    const { state } = game.session.sim;
    if (state.orbit.periapsis < -25_000) continue;
    const path = game.frame().primary!;
    if (state.orbit.stable) {
      expect(path.end).toBe("closed");
      expect(path.behind).toHaveLength(0);
      expect(path.points.at(-1)).toEqual(state.position);
      break;
    }
    expect(path.end).toBe("earth-impact");
    expect(path.behind[0]).toEqual(state.position);
    expect(magnitude(path.points.at(-1)!)).toBeCloseTo(EARTH.radius, 3);
    const span = sweep(path.behind);
    if (state.orbit.periapsis < 0) {
      expect(magnitude(path.behind.at(-1)!)).toBeCloseTo(EARTH.radius, 3);
    } else {
      const min = Math.min(...path.behind.map(magnitude));
      expect(min).toBeGreaterThanOrEqual(EARTH.radius + state.orbit.periapsis - .001);
      if (!crossing) {
        expect(Math.abs(span - previous)).toBeLessThan(.3);
        crossing = true;
      }
      expect(span).toBeGreaterThan(1.8);
      expect(span - sweep(path.points)).toBeLessThanOrEqual(2*Math.PI + 1e-8);
      if (span < 2.5) clipped = true;
    }
    previous = span;
  }
  expect(crossing && clipped && game.session.sim.state.orbit.stable).toBe(true);
});

test.each([-1,1])("切向 %i 的近地点越过地面，后向弧连续抵达最近点，不改变真实再入时间或落点", direction => {
  const game = new FlightGame(config, true, "continuous");
  game.command("Orbit");
  const base = game.session.sim.state;
  let previous: Vector2 | undefined;
  for (const height of [-.001, .001, 30_000]) {
    const r = magnitude(base.position), a = (r + EARTH.radius + height) / 2;
    const velocity = { x: direction * Math.sqrt(EARTH.mu*(2/r - 1/a)), y: 0 };
    const orbit = orbitalElements({ position: base.position, velocity });
    const state = { ...base, elapsed: 163, orbit, velocity };
    const path = coastOrbit(state,config);
    const expected = predictTransfer(state, 36_000, 60e6, 4096, { mass:base.mass, stage:config.stages[2]! },true);
    expect(path.end).toBe("earth-impact");
    expect(path.samples.at(-1)).toEqual(expected.samples.at(-1));
    expect(path.behind[0]).toEqual(state.position);
    const end = path.behind.at(-1)!;
    expect(magnitude(end)).toBeCloseTo(EARTH.radius + Math.max(height,0), 4);
    if (previous && height < 1) expect(Math.hypot(previous.x-end.x, previous.y-end.y)).toBeLessThan(1200);
    previous = end;
  }
});

test("低近地点前后短按推力改变径向速度，后向弧不能从零突然铺满一圈", () => {
  const game = new FlightGame(config, true, "continuous");
  game.command("Orbit");
  const base = game.session.sim.state;
  const position = { x: 0, y: EARTH.radius + 65_000 };
  const a = (position.y + EARTH.radius + 150_000) / 2;
  for (const radial of [-.001, 0, .001]) {
    const velocity = { x: Math.sqrt(EARTH.mu * (2/position.y - 1/a)), y: radial };
    const orbit = orbitalElements({position,velocity});
    const path = coastOrbit({ ...base, altitude:65_000, position, velocity, orbit }, config);
    expect(path.end).toBe("earth-impact");
    expect(Math.abs(sweep(path.behind))).toBeLessThan(.001);
  }
});

// 60 Hz 自动奔月连续点火的两帧。第一帧继续两秒会撞月，后者关机只会擦过月面。
function departure(burn: boolean) {
  const position = burn ? { x: 1860465.7886644257, y: 6242880.840182613 }
    : { x: 1878196.8145559337, y: 6237616.498171684 };
  const velocity = burn ? { x: 8737.753987441707, y: -2584.71752425339 }
    : { x: 8993.237329165073, y: -2679.7102151816616 };
  return {
    ...createInitialFlightState(config, "patched"), position, velocity, orbit: orbitalElements({ position, velocity }),
    elapsed: burn ? 5606.783333293818 : 5608.783333293789,
    altitude: Math.hypot(position.x, position.y) - EARTH.radius,
    currentStage: 2, mass: massForStage(config, 2), ignited: true, throttle: .85,
    angle: burn ? -6.569164001271759 : -6.571195360737375,
    angularVelocity: burn ? -.0010273137994488016 : -.0009975293348771837
  };
}

test("推力预估进入月球影响球后继续到真实触月，不能在旧地心轨道周期耗尽时截断", () => {
  const path = new FlightPredictions(config).read(departure(true), true).burn!;
  expect(path.end).toBe("moon-impact");
  expect(path.approach?.kind).toBe("impact");
  const contact = path.samples.at(-1)!;
  expect(relativeMotion(contact, "moon").gap).toBeCloseTo(0, 3);
  expect(contact.elapsed).toBeCloseTo(18410.06786, 2);
});

test("同一区域关机主线继续到飞掠，只有出现相对月面的径向反转才能标记最近点", () => {
  const state = departure(false);
  const path = new FlightPredictions(config).read(state, false).primary!;
  expect(path.approach?.kind).toBe("flyby");
  expect(path.approach!.altitude).toBeGreaterThan(0);
  expect(path.approach!.altitude).toBeLessThan(100);
  const index = path.samples.indexOf(path.approach!.sample);
  expect(relativeMotion(path.samples[index - 1]!, "moon").radial).toBeLessThan(0);
  expect(relativeMotion(path.samples[index + 1]!, "moon").radial).toBeGreaterThan(0);
  expect(path.samples.every((sample, i) => !i || sample.elapsed > path.samples[i - 1]!.elapsed)).toBe(true);
});

test("显式请求固定时长或步数的积分仍遵守各自上限", () => {
  const state = departure(false);
  const period = 2 * Math.PI * Math.sqrt(state.orbit.semiMajorAxis ** 3 / EARTH.mu);
  const path = predictTransfer(state, period, 60e6, 4096, { mass: state.mass, stage: config.stages[2]! });
  expect(path.end).toBe("time");
  expect(path.samples.at(-1)!.elapsed).toBeCloseTo(state.elapsed + period, 7);
  expect(path.approach).toBeUndefined();
  expect(predictTransfer(state, period, 60e6, 30).end).toBe("budget");
});

test.each([[4000, 800, 0], [16_000, -1000, 1], [35_000, 900, 2]])(
  "高度 %i 米在远地点两侧切换时，含阻力落点连续并保留两端和远地点", (altitude, horizontal, stage) => {
    const forecasts = new FlightPredictions(config);
    const position = { x: 0, y: EARTH.radius + altitude };
    const paths = [.00001, -.00001].map(y => {
      const velocity = { x: horizontal, y }, orbit = orbitalElements({ position, velocity });
      const state = {
        ...createInitialFlightState(config, "patched"), altitude, position, velocity, orbit,
        angle: Math.atan2(0, horizontal) + .25, angularVelocity: .12,
        currentStage: stage, mass: massForStage(config, stage)
      };
      const path = forecasts.read(state, false).primary!;
      expect(path.end).toBe("earth-impact");
      expect(path.points[0]).toEqual(position);
      expect(path.behind[0]).toEqual(position);
      for (const arc of [path.behind, path.points]) {
        expect(Math.hypot(arc.at(-1)!.x, arc.at(-1)!.y)).toBeCloseTo(EARTH.radius, 3);
      }
      const heights = [...path.behind, ...path.points].map(p => Math.hypot(p.x, p.y) - EARTH.radius);
      expect(Math.max(...heights)).toBeCloseTo(orbit.apoapsis, 3);
      return path.samples.at(-1)!;
    });
    expect(Math.abs(paths[0]!.position.x - paths[1]!.position.x)).toBeLessThan(.01);
    expect(Math.abs(paths[0]!.elapsed - paths[1]!.elapsed)).toBeLessThan(.00001);
  }
);
