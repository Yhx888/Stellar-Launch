import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import * as THREE from "three";
import config from "../src/data/rocket.json";
import { FlightGame } from "../src/game/application";
import { localPitch } from "../src/game/flightCoach";
import { FlightPredictions } from "../src/game/prediction";
import { MAP_SCALE, rocketLength, rocketPose } from "../src/render/framing";
import { OrbitLine, TrailGeometry } from "../src/render/lines";
import { MOON_VISUAL_RADIUS, projectPredictionLine, projectRocketPosition, projectTrajectoryPoint } from "../src/render/projection";
import { FlightScene } from "../src/render/scene";
import { trajectoryFrame } from "../src/render/trajectory";
import { coastOrbit, createInitialFlightState, stepFlight } from "../src/simulation/flight";
import { orbitalElements } from "../src/simulation/orbit";
import { EARTH, MOON, moonPosition, moonVelocity } from "../src/simulation/physics";
import type { GravityModel, Vector2 } from "../src/simulation/types";
import { createHud } from "../src/ui/hud";
import { mapLayout } from "../src/ui/mapLayout";
import { mapReadings } from "../src/ui/mapReadings";

let world: THREE.Scene;
vi.mock("three", async original => ({
  ...await original<typeof import("three")>(),
  WebGLRenderer: class {
    domElement = { clientWidth: 1280, clientHeight: 720 };
    info = { render: { frame: 1, triangles: 1 }, memory: { geometries: 1 } };
    getContext() { return { isContextLost: () => false }; }
    setClearColor() {}
    setRenderTarget() {}
    setPixelRatio() {}
    setSize() {}
    compile() {}
    render(scene: THREE.Scene) { world = scene; }
    dispose() {}
  }
}));

afterEach(() => { vi.unstubAllGlobals(); });

const distance = (a: Vector2, b: Vector2) => Math.hypot(a.x - b.x, a.y - b.y);
const scale = (point: Vector2) => ({ x: point.x * MAP_SCALE, y: point.y * MAP_SCALE });

function descent(height = 20, vertical = 4, model: GravityModel = "continuous", elapsed = 8600) {
  const center = moonPosition(elapsed, model), v = moonVelocity(elapsed, model);
  const position = { x: center.x, y: center.y + MOON.radius + height };
  const velocity = { x: v.x + 3, y: v.y - vertical };
  return {
    ...createInitialFlightState(config, model), position, velocity, elapsed,
    altitude: Math.hypot(position.x, position.y) - EARTH.radius, orbit: orbitalElements({ position, velocity })
  };
}

test.each(["continuous", "patched", "perturbed"] as const)(
  "%s 使用本次飞行的月相对齐箭长、取景、姿态、月面事件和速度", model => {
    const state = descent(20, 4, model);
    const center = moonPosition(state.elapsed, model);
    const pose = rocketPose(state, scale(state.position), scale(center), 720, []);
    expect(rocketLength(state)).toBeCloseTo(77.65 * 720 / 320, 6);
    expect(pose.viewHeight / MAP_SCALE).toBeCloseTo(320, 9);
    expect(localPitch(state, true)).toBeCloseTo(90, 7);
    const path = coastOrbit(state, config);
    const frame = trajectoryFrame(state, path);
    const data = mapReadings(state, path, frame.follow);
    expect(frame.follow).toBe(1);
    expect(data.speed).toBeCloseTo(5, 6);
    expect(data.direction).toBeCloseTo(Math.atan2(-4, 3), 6);
    expect(data.impact?.point).toEqual(frame.forward.at(-1));
    expect(distance(frame.forward.at(-1)!, center)).toBeCloseTo(MOON.radius, 3);
  }
);

test("连续引力在半随月状态下，真实月心、交会图标和速度箭头共用同一时刻变换", () => {
  vi.stubGlobal("devicePixelRatio", 1);
  const view = new FlightScene({} as HTMLCanvasElement, config);
  onTestFinished(() => view.dispose());
  view.toggleMapMode();
  const state = descent(2_763_000, 1200), model = state.gravityModel;
  const input = new FlightPredictions(config).read(state, false);
  view.update(input, 0);
  const frame = trajectoryFrame(state, input.primary!);
  const now = moonPosition(state.elapsed, model);
  const arrival = moonPosition(frame.epoch(input.primary!.encounterTime!), model);
  const disc = world.children.find(o => o instanceof THREE.Mesh && o.material.defines?.LUNAR)!;
  const ring = world.children.find(o => o instanceof THREE.LineLoop)!;
  expect(frame.follow).toBeCloseTo(.5, 8);
  const behind = frame.backward(input.primary!.behind);
  expect(behind.every((p, i) => !i || distance(behind[i - 1]!, p) > 0)).toBe(true);
  expect(distance(disc.position, scale(now))).toBeLessThan(1e-7);
  expect(distance(ring.position, scale(arrival))).toBeLessThan(1e-7);
  expect(distance(frame.forward.at(-1)!, arrival)).toBeCloseTo(MOON.radius, 3);
  const reading = mapReadings(state, input.primary, view.cameraInfo.follow);
  expect(reading.impact?.point).toEqual(frame.forward.at(-1));
  const v = moonVelocity(state.elapsed, model);
  expect(reading.speed).toBeCloseTo(Math.hypot(v.x * .5 + 3, v.y * .5 - 1200), 6);
});

test.each([
  ["moon-impact", 2000, 10_000, 800, 0, 0],
  ["moon-impact", 0, 500_000, -1400, 500, Math.PI],
  ["time", 12000, 500_000, 1400, 100, 0],
  ["range", 0, 500_000, 1600, 500, 0],
  ["earth-impact", 12000, 500_000, 1600, 100, 0]
] as const)("%s 从第 %i 秒起算，月高 %i 米、横移 %i m/s 时推力线和主线同向起步，保留终点", (
  end, elapsed, height, horizontal, down, angle
) => {
  vi.stubGlobal("devicePixelRatio", 1);
  const view = new FlightScene({} as HTMLCanvasElement, config);
  onTestFinished(() => view.dispose());
  const base = descent(height, down, "continuous", elapsed);
  const velocity = { x: moonVelocity(elapsed, "continuous").x + horizontal, y: base.velocity.y };
  const state = { ...base, velocity, angle, currentStage: 2, mass: 10000, ignited: true, throttle: 1,
    orbit: orbitalElements({ position: base.position, velocity }) };
  const forecast = new FlightPredictions(config);
  const input = forecast.read(state, true), burn = input.burn!;
  expect(input.primary!.end).toBe("moon-impact");
  expect(burn.end).toBe(end);
  const frame = trajectoryFrame(state, input.primary!);
  expect(frame.follow).toBeGreaterThan(0);
  const line = (z: number) => world.children.find((o): o is OrbitLine => o instanceof OrbitLine && o.position.z === z)!;
  const vertices = (line: OrbitLine) => {
    const ends = line.geometry.getAttribute("instanceEnd");
    return Array.from({ length: line.geometry.instanceCount }, (_, i) => ({
      x: line.position.x + ends.getX(i), y: line.position.y + ends.getY(i)
    }));
  };
  for (const map of [false, true]) {
    if (map) view.toggleMapMode();
    view.update(forecast.read(state, false), 0);
    const primary = vertices(line(.2));
    view.update(input, 0);
    const powered = vertices(line(.1));
    expect(vertices(line(.2))).toEqual(primary);
    expect(powered).toHaveLength(burn.samples.length - 1);
    const start = scale(state.position);
    const heading = (p: Vector2) => Math.atan2(p.y - start.y, p.x - start.x);
    const turn = heading(primary[0]!) - heading(powered[0]!);
    expect(Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn)))).toBeLessThan(.015);
    // 反复掠过近月区时，不能因为重选参考系在橙线上打出折角或把中间一段卷进地球。
    let last = start, direction = heading(powered[0]!), bend = 0, radius = Infinity;
    for (const point of powered) {
      const next = Math.atan2(point.y - last.y, point.x - last.x);
      bend = Math.max(bend, Math.abs(Math.atan2(Math.sin(next - direction), Math.cos(next - direction))));
      radius = Math.min(radius, Math.hypot(point.x, point.y));
      direction = next;
      last = point;
    }
    expect(bend).toBeLessThan(.08);
    expect(radius / MAP_SCALE).toBeGreaterThan(EARTH.radius - 3);
    const tip = powered.at(-1)!, sample = burn.samples.at(-1)!;
    if (end === "moon-impact") {
      const moon = moonPosition(frame.epoch(sample.elapsed), "continuous");
      expect(Math.abs(distance(tip, scale(moon)) / MAP_SCALE - MOON.radius)).toBeLessThan(1);
    } else {
      expect(distance(tip, scale(sample.position)) / MAP_SCALE).toBeLessThan(3);
    }
    expect(view.inspectFrame(state).missing).toBe(false);
    view.update(forecast.read(state, false), 0);
    expect(vertices(line(.2))).toEqual(primary);
  }
});

test("擦月边缘相差 0.02 m/s 时，掠过与触月两侧都不让瞬时换系挪动整条预报", () => {
  const line = (down: number) => {
    const s = descent(300_000, down);
    const position = { x: s.position.x - 600_000, y: s.position.y };
    const velocity = { x: s.velocity.x + 1797, y: s.velocity.y };
    const state = { ...s, position, velocity, orbit: orbitalElements({ position, velocity }) };
    const path = coastOrbit(state, config);
    const frame = trajectoryFrame(state, path);
    return { path, frame, data: mapReadings(state, path, frame.follow) };
  };
  const pass = line(88.8767), hit = line(88.8967);
  expect(pass.path.approach?.kind).toBe("flyby");
  expect(pass.frame.follow).toBe(0);
  expect(hit.path.end).toBe("moon-impact");
  expect(distance(hit.frame.forward.at(-1)!, hit.path.points.at(-1)!)).toBeLessThan(1);
  expect(Math.abs(pass.data.speed - hit.data.speed)).toBeLessThan(.03);
  expect(hit.data.impact?.point).toEqual(hit.frame.forward.at(-1));
});

test("远离月球的低速航线跨过近月显示范围时使用同一个惯性参考系", () => {
  for (const gap of [4_262_999, 4_263_000, 4_263_001]) {
    const state = descent(gap, -800);
    const path = coastOrbit(state, config);
    const frame = trajectoryFrame(state, path);
    expect(frame.follow).toBe(0);
    expect(frame.forward).toBe(path.points);
    expect(mapReadings(state, path).speed).toBeCloseTo(Math.hypot(state.velocity.x, state.velocity.y), 5);
  }
});

test.each([1200, 2350, 3300, 6000])("月面进近 %i m/s 时前向弧和后向弧在船标两侧保持相同切向", speed => {
  const state = descent(1_800_000, speed);
  const path = coastOrbit(state, config), frame = trajectoryFrame(state, path);
  const rear = frame.backward(path.behind);
  const heading = (a: Vector2, b: Vector2) => Math.atan2(b.y - a.y, b.x - a.x);
  expect(frame.follow).toBeGreaterThan(0);
  expect(frame.follow).toBeLessThan(1);
  expect(rear[0]).toEqual(frame.forward[0]);
  const turn = heading(rear[1]!, rear[0]!) - heading(frame.forward[0]!, frame.forward[1]!);
  expect(Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn)))).toBeLessThan(.015);
});

test.each([[0, 75_000, -1.07], [1000, 25_000, 1.07], [1000, 75_000, 1.07], [2000, 25_000, -1.07]])(
  "绕月经过低点时后续交会不使显示参考系跳变，起始时刻 %i 秒、月面高度 %i 米", (elapsed, height, ratio) => {
    const s = descent(height, .05, "continuous", elapsed);
    const v = moonVelocity(elapsed, "continuous");
    const velocity = { x: v.x + ratio * Math.sqrt(MOON.mu / (MOON.radius + height)), y: s.velocity.y };
    let state = { ...s, velocity, orbit: orbitalElements({ position: s.position, velocity }) };
    const frame = () => {
      const path = coastOrbit(state, config);
      return { follow: trajectoryFrame(state, path).follow, end: path.samples.at(-1)!.elapsed };
    };
    const before = frame();
    for (let i = 0; i < 24; i++) state = stepFlight(state, config, 1 / 120);
    const after = frame();
    expect(Math.abs(after.follow - before.follow)).toBeLessThan(.001);
    expect(Math.abs(after.end - before.end)).toBeLessThan(10);
  }
);

test("切换引力记录后即使起始位置速度和时钟碰巧相同，也不展示旧月相的事件", () => {
  const state = descent(20, 4, "patched");
  const path = coastOrbit(state, config);
  expect(mapReadings({ ...state, gravityModel: "continuous" }, path).event).toBeUndefined();
});

test("旧投影诊断允许明确指定新月相，触月点在月面边缘", () => {
  const s = descent(0);
  const center = projectTrajectoryPoint(moonPosition(s.elapsed, s.gravityModel));
  const projected = projectRocketPosition(s.position, s.altitude, s.elapsed, s.gravityModel);
  const line = projectPredictionLine([s.position], s.position, s.altitude, 1, s.elapsed, .65, s.gravityModel);
  expect(distance(center, projected)).toBeCloseTo(MOON_VISUAL_RADIUS, 7);
  expect(distance(projected, line[0]!)).toBeLessThan(1e-7);
});

test("低速进近时历史点按本次公转角速度重投影，速度变化不会把旧点扯离航线", () => {
  const trail = new TrailGeometry();
  onTestFinished(() => trail.dispose());
  const earlier = descent(2_765_000, 1200, "continuous", 8598);
  const state = descent(2_763_000, 1200);
  const offset = new THREE.Vector2();
  trail.track(earlier, scale(moonPosition(earlier.elapsed, earlier.gravityModel)), 0, 40, true, offset);
  trail.track(state, scale(moonPosition(state.elapsed, state.gravityModel)), .5, 40, true, offset);
  const past = new THREE.Vector3().fromBufferAttribute(trail.getAttribute("position"), 0);
  const center = moonPosition(8599, state.gravityModel);
  const expected = scale({ x: center.x, y: center.y + MOON.radius + 2_765_000 });
  expect(distance({ x: offset.x + past.x, y: offset.y + past.y }, expected)).toBeLessThan(.00001);
});

test("模拟视角的月球标签跟随实际月心，仪表读取同一月面距离", () => {
  const state = descent(), m = moonPosition(state.elapsed, state.gravityModel);
  const view = {
    width: 1280, height: 720, zoom: 1, pixels: 100, metres: 1e6, free: true, follow: 1,
    offsetX: 640 - m.x / 1e4, offsetY: 350 + m.y / 1e4, overlapsPath: () => false
  };
  const layout = mapLayout(view, state, mapReadings(state));
  expect(layout.labels.moon?.x).toBeCloseTo(640, 5);
  const elements = new Map<string, { textContent: string }>();
  const get = (id: string) => {
    const element = elements.get(id) ?? {
      textContent: "", style: { setProperty() {} }, classList: { toggle() {} }, setAttribute() {}, getAttribute() {}
    };
    elements.set(id, element);
    return element;
  };
  vi.stubGlobal("document", { getElementById: get, querySelectorAll: () => [] });
  const game = new FlightGame(config, true);
  game.command("Orbit");
  createHud()({ ...game.frame(), state }, {
    mapMode: false, cameraInfo: view, mapMarker: () => undefined, encounterMarker: undefined,
    extensionMarker: undefined, burnExtensionMarker: undefined
  });
  expect(get("lunar-height").textContent).toBe("20.00 m");
});
