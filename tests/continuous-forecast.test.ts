import { expect, test } from "vitest";
import config from "../src/data/rocket.json";
import { FlightGame } from "../src/game/application";
import { FlightPredictions } from "../src/game/prediction";
import { coastOrbit, createInitialFlightState, massForStage, stepFlight } from "../src/simulation/flight";
import { orbitalElements } from "../src/simulation/orbit";
import { EARTH, MOON, MOON_SOI_RADIUS } from "../src/simulation/physics";
import type { FlightState, Motion, Vector2 } from "../src/simulation/types";

const distance = (a: Vector2, b: Vector2) => Math.hypot(a.x - b.x, a.y - b.y);
const rate = -Math.sqrt((EARTH.mu + MOON.mu) / MOON.orbitRadius ** 3);

// 用双体相对角速度独立核算月球，避免预报和实飞同时误用旧月相却互相通过。
function moon(t: number) {
  const angle = MOON.initialAngle + t * rate;
  return { x: MOON.orbitRadius * Math.cos(angle), y: MOON.orbitRadius * Math.sin(angle) };
}

const gap = (s: Motion) => distance(s.position, moon(s.elapsed)) - MOON.radius;

function at(position: Vector2, velocity: Vector2, elapsed = 8600) {
  return {
    ...createInitialFlightState(config, "continuous"), position, velocity, elapsed,
    currentStage: 2, mass: massForStage(config, 2), altitude: Math.hypot(position.x, position.y) - EARTH.radius,
    orbit: orbitalElements({ position, velocity })
  };
}

function nearMoon(height: number, horizontal: number, vertical: number, x = 0) {
  const m = moon(8600);
  return at({ x: m.x + x, y: m.y + MOON.radius + height }, {
    x: horizontal - rate * m.y, y: vertical + rate * m.x
  });
}

function flyToSample(state: FlightState, target: Motion) {
  expect(target).toBeDefined();
  const steps = Math.floor((target.elapsed - state.elapsed) * 120);
  expect(steps).toBeLessThan(120_000);
  for (let i = 0; i < steps && !state.crashed && !state.landed; i++) state = stepFlight(state, config, 1 / 120);
  expect(state.impact).toBeUndefined();
  return stepFlight(state, config, target.elapsed - state.elapsed);
}

test.each([[.04, 0, 1.6], [10, 5, 2.5], [600, 20, 12.6], [12_000, 550, 3]])(
  "在离地 %i 米的低空短弧中保留真实弧顶，不能把上升段直接连到落点", (height, x, y) => {
    let state = at({ x: 0, y: EARTH.radius + height }, { x, y });
    const path = coastOrbit(state, config);
    let top = height;
    for (let i = 0; i < 300 && !state.crashed; i++) {
      state = stepFlight(state, config, 1 / 120);
      top = Math.max(top, state.altitude);
      if (state.prevRadialVel <= 0) break;
    }
    expect(path.end).toBe("earth-impact");
    const peak = Math.max(...path.points.map(p => Math.hypot(p.x, p.y) - EARTH.radius));
    expect(Math.abs(peak - top)).toBeLessThan(.001);
    expect(path.samples.every((s, i) => !i || s.elapsed > path.samples[i - 1]!.elapsed)).toBe(true);
  }
);

test("时长在 4.3 秒的舍入边界时，推力段末尾不生成同一时刻的零长线段", () => {
  const state = { ...at({ x: 0, y: EARTH.radius + 4356 }, { x: 120, y: 300 }), ignited: true, throttle: .85 };
  const path = new FlightPredictions(config).read(state, true).burn!;
  expect(path.samples.every((s, i) => !i || s.elapsed > path.samples[i - 1]!.elapsed)).toBe(true);
});

test("手动转向余速仍在时，两秒推力预估与 240 个实飞步的关机点完全一致", () => {
  let state = {
    ...at({ x: 0, y: EARTH.radius + 150_000 }, { x: 8700, y: -35 }),
    angle: -.13, angularVelocity: .18, ignited: true, throttle: .85
  };
  const path = new FlightPredictions(config).read(state, true).burn!;
  for (let i = 0; i < 240; i++) state = stepFlight(state, config, 1 / 120);
  const index = path.samples.findIndex(sample => Math.abs(sample.elapsed - state.elapsed) < 1e-7);
  expect(index).toBeGreaterThan(0);
  expect(path.samples[index]!.position).toEqual(state.position);
  expect(path.samples[index]!.velocity).toEqual(state.velocity);
  expect(path.samples[index + 1]!.elapsed).toBeGreaterThan(state.elapsed);
  expect(path.samples.every(s => s.gravityModel === "continuous")).toBe(true);
});

test.each([false, true])("离月面 10 米时能看清弧顶，低速进近与 120 Hz 实飞触月一致，推力预估 %s", powered => {
  let state = { ...nearMoon(10, 1, powered ? -2 : 3.8), ignited: powered, throttle: powered ? .0283 : 0 };
  const frame = new FlightPredictions(config).read(state, powered);
  const path = (powered ? frame.burn : frame.primary)!;
  let highest = gap(state);
  for (let i = 0; i < 1500 && !state.landed && !state.crashed; i++) {
    if (powered && i === 240) {
      const cutoff = path.samples.find(s => Math.abs(s.elapsed - state.elapsed) < 1e-7)!;
      expect(distance(cutoff.position, state.position)).toBeLessThan(.001);
      state = { ...state, ignited: false, throttle: 0 };
    }
    state = stepFlight(state, config, 1 / 120);
    highest = Math.max(highest, gap(state));
  }
  expect(state.impact).toBe("moon");
  expect(path.end).toBe("moon-impact");
  expect(Math.abs(Math.max(...path.samples.map(gap)) - highest)).toBeLessThan(.02);
  const contact = path.samples.at(-1)!;
  expect(gap(contact)).toBeCloseTo(0, 3);
  expect(Math.abs(contact.elapsed - state.elapsed)).toBeLessThan(.005);
  expect(distance(contact.position, state.position)).toBeLessThan(1);
});

test("近地稳定轨道保留完整一圈指引，离开近地后按两颗天体引力预报", () => {
  const radius = EARTH.radius + 350_000;
  const position = { x: 0, y: radius };
  const stable = coastOrbit(at(position, { x: Math.sqrt(EARTH.mu / radius), y: 0 }), config);
  expect(stable.end).toBe("closed");
  expect(stable.points.at(-1)).toEqual(position);
  const state = at(position, { x: 6800, y: 1900 });
  const path = coastOrbit(state, config);
  const target = path.samples.find(p => p.elapsed > state.elapsed + 600)!;
  const actual = flyToSample(state, target);
  expect(distance(target.position, actual.position)).toBeLessThan(1);
  expect(distance(target.velocity, actual.velocity)).toBeLessThan(.005);
});

test("接近月心圆轨道的初态也按真实双引力积分，不强制首尾闭合", () => {
  const radius = MOON.radius + 220_000;
  const state = nearMoon(radius - MOON.radius, Math.sqrt(MOON.mu / radius), 0);
  const path = coastOrbit(state, config);
  expect(path.end).not.toMatch(/closed|invalid|budget/);
  expect(path.samples.every(s => s.gravityModel === "continuous")).toBe(true);
  const end = path.samples.at(-1)!;
  const m = moon(end.elapsed);
  expect(Math.hypot(end.position.x - m.x, end.position.y - m.y - radius)).toBeGreaterThan(20);
  const target = path.samples.find(p => p.elapsed > state.elapsed + 900)!;
  expect(distance(target.position, flyToSample(state, target).position)).toBeLessThan(1);
});

test("高速掠月出射后继续沿地心惯性系前行，接近事件在月面以外且不假闭合", () => {
  const state = nearMoon(300_000, 3600, 0, -600_000);
  const path = coastOrbit(state, config);
  expect(path.approach?.kind).toBe("flyby");
  const closest = path.approach!.sample;
  expect(gap(closest)).toBeGreaterThan(0);
  expect(gap(closest)).toBeCloseTo(path.approach!.altitude, 3);
  expect(path.samples.some(s => s.elapsed > closest.elapsed && gap(s) + MOON.radius > MOON_SOI_RADIUS)).toBe(true);
  expect(path.samples.every((s, i) => gap(s) >= 0 && (!i || s.elapsed > path.samples[i - 1]!.elapsed))).toBe(true);
  expect(path.end).not.toMatch(/closed|invalid|budget/);
});

test.each([
  { turn: 537, coast: 117, burn: 22, periapsis: 98_467.74 },
  { turn: 523, coast: 160, burn: 23, periapsis: 98_828.32 },
  { turn: 521, coast: 132, burn: 24, periapsis: 98_205.24 }
])("手动短点火后近地点 $periapsis 米的缓慢再入仍在原预算内抵达真实地表", { timeout: 20_000 }, scenario => {
  const game = new FlightGame(config, true, "continuous");
  const advance = (frames: number) => {
    for (let i = 0; i < frames; i++) game.advance(1 / 60);
  };
  game.command("Orbit");
  game.command("ArrowRight");
  advance(scenario.turn);
  game.command("ArrowRight", false);
  advance(scenario.coast);
  game.command("KeyX");
  advance(scenario.burn);
  game.command("KeyX");
  const frame = game.frame(), path = frame.primary!;
  expect(frame.state.orbit.periapsis).toBeCloseTo(scenario.periapsis, 1);
  expect(path.end).toBe("earth-impact");
  expect(path.samples.length).toBeLessThan(4096);
  let actual = frame.state;
  for (let i = 0; i < 9000 * 120 && !actual.crashed && !actual.landed; i++) actual = stepFlight(actual, config, 1 / 120);
  const last = path.samples.at(-1)!;
  expect(actual.impact).toBe("earth");
  expect(distance(last.position, actual.position)).toBeLessThan(1);
  expect(Math.abs(last.elapsed - actual.elapsed)).toBeLessThan(.005);
});

// 60 Hz 连续奔月截帧，按画面指引继续当前推力两秒或立即关机。用独立 120 Hz 实飞记录终点。
test.each([
  {
    name: "近地低空再入", powered: true, elapsed: 5615.649999960356,
    position: { x: 1947505.210967858, y: 6220192.22566834 }, velocity: { x: 7919.435159569062, y: -2462.0659042864827 },
    angle: -6.5828124654862705, angularVelocity: -.0011284151588323932,
    end: "earth-impact", time: 12933.223160571002, endpoint: { x: 1327127.6694871928, y: 6231241.702011045 }
  }, {
    name: "推力预估掠月返地", powered: true, elapsed: 5621.816666626933,
    position: { x: 1998756.8671886737, y: 6204070.453456752 }, velocity: { x: 8702.370824677704, y: -2767.479205308539 },
    angle: -6.589460938776538, angularVelocity: -.0010242818029852533,
    end: "earth-impact", time: 18393.62124633311, endpoint: { x: -6117269.78962554, y: 1780070.5943682988 }
  }, {
    name: "主线掠月返地", powered: false, elapsed: 5623.8166666269035,
    position: { x: 2016415.1202454085, y: 6198435.446805837 }, velocity: { x: 8955.846022972353, y: -2867.6121568134517 },
    angle: -6.591486361295483, angularVelocity: -.0009946417309559096,
    end: "earth-impact", time: 18391.790746176437, endpoint: { x: -6118264.317034513, y: 1776649.3032960151 }
  }, {
    name: "推力预估触月", powered: true, elapsed: 5621.949999960264,
    position: { x: 1999918.3103172537, y: 6203701.012278826 }, velocity: { x: 8719.275940980731, y: -2774.138848816371 },
    angle: -6.589597832931969, angularVelocity: -.001022250961562663,
    end: "moon-impact", time: 13274.095768053854, endpoint: { x: -6758535.139729127, y: -16993422.480356462 }
  }
])("$name 不在地心轨道计时结束时提前截断", scenario => {
  const { position, velocity, elapsed, angle, angularVelocity, powered } = scenario;
  const state = { ...at(position, velocity, elapsed), angle, angularVelocity, ignited: true, throttle: .85 };
  const frame = new FlightPredictions(config).read(state, powered);
  const path = (powered ? frame.burn : frame.primary)!;
  expect(path.end).toBe(scenario.end);
  const last = path.samples.at(-1)!;
  expect(distance(last.position, scenario.endpoint)).toBeLessThan(1);
  expect(Math.abs(last.elapsed - scenario.time)).toBeLessThan(.005);
});

// 从 60 Hz 自动任务的奔月点火后 10 秒接管。记录关机位置，再独立用 120 Hz 实飞至触地。
test.each([
  {
    name: "ArrowUp 54 帧，60 Hz 下第 114 帧关机", elapsed: 5623.616666626906,
    position: { x: 2014656.042615044, y: 6198998.652196424 }, velocity: { x: 8966.927662198123, y: -2869.0212963319727 },
    angle: -6.59034567370621, angularVelocity: -0.0002159913129165583,
    time: 20988.563068241547, endpoint: { x: 180255.18589614859, y: 6368449.5026621325 }
  },
  {
    name: "ArrowRight 19 帧，60 Hz 下第 131 帧关机", elapsed: 5623.899999960236,
    position: { x: 2017158.0127219136, y: 6198184.9412542535 }, velocity: { x: 8962.025751798592, y: -2884.475916165563 },
    angle: -6.655325189493883, angularVelocity: -0.009192787055516011,
    time: 19876.337620302493, endpoint: { x: -4035512.9441393362, y: 4929936.741752765 }
  },
  {
    name: "KeyA，120 Hz 下第 257 帧关机", elapsed: 5623.85833329357,
    position: { x: 2016788.4123000845, y: 6198315.988228182 }, velocity: { x: 8961.162254579353, y: -2869.5845556882405 },
    angle: -6.590393025025326, angularVelocity: -0.00017716323975309141,
    time: 19177.78234082832, endpoint: { x: -5389061.367909207, y: 3398184.5995926345 }
  },
  {
    name: "ArrowRight 157 帧，120 Hz 下第 262 帧关机", elapsed: 5623.899999960236,
    position: { x: 2017155.16913853, y: 6198178.067540921 }, velocity: { x: 8956.543716704917, y: -2897.1861094454875 },
    angle: -6.77635007112198, angularVelocity: -0.058702382722979306,
    time: 19013.64355797835, endpoint: { x: -5642901.406657227, y: 2957584.2701004986 }
  }
])("短暂接管后掠月返地的落点与实飞一致，$name", scenario => {
  const { position, velocity, elapsed, angle, angularVelocity } = scenario;
  const path = coastOrbit({ ...at(position, velocity, elapsed), angle, angularVelocity }, config);
  expect(path.approach?.kind).toBe("flyby");
  expect(path.end).toBe("earth-impact");
  const last = path.samples.at(-1)!;
  expect(distance(last.position, scenario.endpoint)).toBeLessThan(1);
  expect(Math.abs(last.elapsed - scenario.time)).toBeLessThan(.005);
});
