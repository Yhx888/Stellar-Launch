import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import * as THREE from "three";
import config from "../src/data/rocket.json";
import { applyKeyAction, nudgeFlightForKey } from "../src/game/controls";
import { FlightPredictions } from "../src/game/prediction";
import { FixedStepSimulator } from "../src/game/simulator";
import { EARTH_RADIUS, FlightScene, MAP_SCALE, OrbitLine, TrailGeometry } from "../src/render/scene";
import { orbitalElements } from "../src/simulation/orbit";
import { EARTH, MOON, distanceToMoonSurface, moonPosition, moonVelocity } from "../src/simulation/physics";
import type { Motion } from "../src/simulation/types";
import { lunarDeparture } from "./flight-cases";

let world: THREE.Scene;
let camera: THREE.OrthographicCamera;
const width = 1280, height = 720;
vi.mock("three", async original => ({
  ...await original<typeof import("three")>(),
  WebGLRenderer: class {
    domElement = { clientWidth: width, clientHeight: height };
    info = { render: { frame: 0, triangles: 1 }, memory: { geometries: 0 } };
    getContext() { return { isContextLost: () => false }; }
    setClearColor() {}
    setPixelRatio() {}
    setSize() {}
    compile() {}
    render(scene: THREE.Scene, current: THREE.OrthographicCamera) {
      this.info.render.frame++;
      world = scene;
      camera = current;
      world.updateMatrixWorld();
      camera.updateMatrixWorld();
    }
    dispose() {}
  }
}));

function flight() {
  vi.stubGlobal("devicePixelRatio", 1);
  const view = new FlightScene({} as HTMLCanvasElement, config);
  onTestFinished(() => view.dispose());
  const sim = new FixedStepSimulator(config, "patched");
  const predictions = new FlightPredictions(config);
  const draw = () => view.update(predictions.read(sim.state, view.burnPreview), sim.state.elapsed);
  return { sim, view, draw };
}

afterEach(() => { vi.unstubAllGlobals(); });

function trailLine() {
  return world.children.find((o): o is THREE.Line<TrailGeometry> =>
    o instanceof THREE.Line && o.geometry instanceof TrailGeometry)!;
}

function trailError(index: number, sample: Motion, now: number, follow: number) {
  const trail = trailLine();
  const { geometry } = trail;
  const slot = geometry.getIndex()!.getX(geometry.drawRange.start + index);
  const actual = trail.localToWorld(new THREE.Vector3().fromBufferAttribute(geometry.getAttribute("position"), slot));
  const from = moonPosition(sample.elapsed);
  const to = moonPosition(sample.elapsed + (now - sample.elapsed) * follow);
  const x = (sample.position.x + to.x - from.x) * MAP_SCALE;
  const y = (sample.position.y + to.y - from.y) * MAP_SCALE;
  return Math.hypot(actual.x - x, actual.y - y) * height / (2 * camera.top);
}

test("奔月途中历史航迹随预报渐进换系，贴近月面后不产生公转漂移", { timeout: 30_000 }, () => {
  const { sim, view, draw } = flight();
  sim.controls.autopilot = true;
  const descendTo = (metres: number) => {
    for (let i = 0; i < 3000 && distanceToMoonSurface(sim.state.position, sim.state.elapsed) > metres; i++) {
      sim.update(.1);
    }
    draw();
    return sim.state;
  };
  const transfer = descendTo(4_100_000);
  const approach = descendTo(3_600_000);
  const follow = view.cameraInfo.follow;
  expect(follow).toBeGreaterThan(0);
  expect(follow).toBeLessThan(1);
  expect.soft(trailError(0, transfer, approach.elapsed, follow)).toBeLessThan(.01);
  const previous = descendTo(140);
  expect(view.cameraInfo.follow).toBe(1);
  sim.update(.1);
  draw();
  const { geometry } = trailLine();
  const count = geometry.drawRange.count;
  expect(count).toBeGreaterThanOrEqual(2);
  expect.soft(trailError(count - 2, previous, sim.state.elapsed, 1)).toBeLessThan(.01);
  // 这一步不足以新增采样，但已记录的点仍要跟着月面走。
  sim.update(1 / 120);
  draw();
  expect.soft(geometry.drawRange.count).toBe(count);
  expect.soft(trailError(count - 2, previous, sim.state.elapsed, 1)).toBeLessThan(.01);
  expect(descendTo(.01).landed).toBe(true);
  expect(trailLine().visible).toBe(false);
  view.resetFlightVisuals();
  expect(geometry.drawRange.count).toBe(0);
});

test("离月返地时历史航迹保持地心坐标，切图后清除旧点", () => {
  const { sim, view, draw } = flight();
  sim.enterFreeFlight();
  const { x, y } = lunarDeparture.position;
  sim.state = { ...sim.state, ...lunarDeparture, altitude: Math.hypot(x, y) - EARTH.radius };
  sim.timeScale = 64;
  draw();
  sim.update(.1);
  draw();
  expect(view.cameraInfo.follow).toBe(0);
  expect(trailLine().geometry.drawRange.count).toBe(2);
  expect(trailError(0, lunarDeparture, sim.state.elapsed, 0)).toBeLessThan(.01);
  view.toggleMapMode();
  draw();
  expect(trailLine().visible).toBe(false);
  expect(trailLine().geometry.drawRange.count).toBe(0);
});

test("冻结预报后平移至圆轨道另一端，逐档放大仍保持屏内顶点精度", () => {
  const { sim, view, draw } = flight();
  sim.enterFreeFlight();
  view.toggleMapMode();
  draw();
  const path = view.forecast!;
  // 取圆轨道 190° 附近的采样点，让横纵两个坐标都有量化误差。
  const far = path.points[Math.floor(path.points.length * 19 / 36)]!;
  const point = new THREE.Vector3(far.x * MAP_SCALE, far.y * MAP_SCALE);
  const screen = point.clone().project(camera);
  view.panBy(-screen.x * width / 2, screen.y * height / 2);
  draw();
  let worst = 0;
  for (let i = 0; i < 52; i++) {
    view.zoomBy(1.25);
    draw();
    const report = view.inspectFrame(sim.state);
    expect(report.missing).toBe(false);
    worst = Math.max(worst, report.pathError);
  }
  expect(view.forecast).toBe(path);
  expect(point.distanceTo(camera.position.clone().setZ(0))).toBeLessThan(1e-8);
  expect(worst).toBeLessThan(.01);
});

test("惯性地图重定轨迹原点时复用缓冲，同一原点不重复上传", () => {
  const line = new OrbitLine(0xffffff, 1);
  const start = line.geometry.getAttribute("instanceStart") as THREE.InterleavedBufferAttribute;
  const storage = start.data.array;
  const path = [{ x: 0, y: 6_521_000 }, { x: -1_132_360, y: -6_421_931 }];
  const origin = { x: -11, y: -64 };
  try {
    const projected = line.project(path, origin);
    expect(start.getX(0)).toBe(11);
    const version = start.data.version;
    line.rebase(origin);
    expect(start.data.version).toBe(version);
    const far = projected[1]!.clone();
    line.rebase(far);
    expect(start.data.version).toBe(version + 1);
    expect(line.geometry.getAttribute("instanceStart").array).toBe(storage);
    expect(line.geometry.getAttribute("instanceEnd").getY(0)).toBe(0);
    expect(projected[1]).toEqual(far);
  } finally {
    line.geometry.dispose();
    line.material.dispose();
  }
});

test("低轨绕过月球下方时，相邻物理帧的地平线不会翻转", () => {
  const { sim, draw } = flight();
  sim.enterFreeFlight();
  const moon = moonPosition(0), drift = moonVelocity(0);
  const r = MOON.radius + 60_500;
  const position = { x: moon.x - 6, y: moon.y - r };
  const velocity = { x: drift.x + Math.sqrt(MOON.mu / r), y: drift.y };
  sim.state = { ...sim.state, position, velocity, altitude: Math.hypot(position.x, position.y) - EARTH.radius,
    orbit: orbitalElements({ position, velocity }) };
  draw();
  const before = camera.rotation.z;
  sim.update(1 / 120);
  expect(sim.state.position.x).toBeGreaterThan(moonPosition(sim.state.elapsed).x);
  draw();
  const delta = camera.rotation.z - before;
  expect(Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta)))).toBeLessThan(.001);
});

test("远离发射港逆推再入时，真实地平线仍在画面内，港口倒影不遮天", () => {
  const { sim, draw } = flight();
  sim.enterFreeFlight();
  const advance = (frames: number) => { for (let i = 0; i < frames; i++) sim.update(.1); };
  const hold = (key: string, frames: number) => {
    sim.controls = applyKeyAction(sim.controls, key, true);
    sim.state = nudgeFlightForKey(sim.state, key);
    advance(frames);
    sim.controls = applyKeyAction(sim.controls, key, false);
  };
  hold("ArrowLeft", 170);
  advance(50);
  sim.activateStage();
  advance(50);
  hold("ArrowDown", 12);
  sim.timeScale = 16;
  for (let i = 0; i < 6000 && sim.state.altitude > 150 && !sim.state.crashed; i++) {
    if (sim.state.altitude < 10_000) sim.timeScale = 1;
    advance(1);
  }
  expect(sim.state.altitude).toBeLessThan(150);
  expect(sim.state.position.x).toBeGreaterThan(2_000_000);
  draw();
  const earth = world.children.find(o => o instanceof THREE.Mesh && o.geometry instanceof THREE.CircleGeometry
    && o.geometry.parameters.radius === EARTH_RADIUS);
  expect(earth?.visible).toBe(true);
  expect(world.getObjectByName("镜海")!.visible).toBe(false);
  expect(world.getObjectByName("倒影星屑")!.visible).toBe(false);
  const gap = Math.hypot(camera.position.x, camera.position.y) - EARTH_RADIUS;
  expect(Math.abs(gap)).toBeLessThan(camera.top);
});

test("模拟视角缩小并拖动后，远地点文字避开偏离屏幕中心的船标", () => {
  const { sim, view, draw } = flight();
  sim.activateStage();
  for (let i = 0; i < 500; i++) sim.update(1 / 60);
  view.toggleMapMode();
  draw();
  for (let i = 0; i < 9; i++) view.zoomBy(.8);
  draw();
  view.panBy(0, 95);
  draw();
  const arrow = world.getObjectByName("航向")!.position.clone().project(camera);
  const marker = view.mapMarker("ap")!;
  const dx = marker.x + marker.labelOffset - (1 + arrow.x) * width / 2;
  const dy = marker.y + (marker.above ? -28 : 28) - (1 - arrow.y) * height / 2;
  expect(Math.abs(dx) >= 74 || Math.abs(dy) >= 26).toBe(true);
});
