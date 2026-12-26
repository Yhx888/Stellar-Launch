import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import * as THREE from "three";
import config from "../src/data/rocket.json";
import { applyKeyAction, nudgeFlightForKey } from "../src/game/controls";
import { FlightPredictions } from "../src/game/prediction";
import { FlightGame } from "../src/game/application";
import { FIXED_DT } from "../src/game/clock";
import { FixedStepSimulator } from "../src/game/simulator";
import { EARTH_RADIUS, FlightScene, MAP_SCALE, OrbitLine, TrailGeometry, TrailLine } from "../src/render/scene";
import { orbitalElements } from "../src/simulation/orbit";
import { stepFlight } from "../src/simulation/flight";
import { EARTH, MOON, distanceToMoonSurface, moonPosition, moonVelocity } from "../src/simulation/physics";
import type { Motion } from "../src/simulation/types";
import { lunarDeparture } from "./flight-cases";

let world: THREE.Scene;
let camera: THREE.OrthographicCamera;
const width = 1280, height = 720;
let renderWidth = width, renderHeight = height;
vi.mock("three", async original => ({
  ...await original<typeof import("three")>(),
  WebGLRenderer: class {
    domElement = { get clientWidth() { return renderWidth; }, get clientHeight() { return renderHeight; } };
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

afterEach(() => {
  renderWidth = width;
  renderHeight = height;
  vi.unstubAllGlobals();
});

test.each([[1024,768],[1280,720],[1440,900]])("第七课交会时显示对应任务时刻的月球圆心和半径，%i × %i", (w,h) => {
  renderWidth = w;
  renderHeight = h;
  const { view } = flight();
  const game = new FlightGame(config,false,"continuous");
  game.command("Lessons");
  game.command("Lesson7");
  for (let i=0; i<1080; i++) game.advance(1/60);
  view.toggleMapMode();
  view.update(game.frame(),18);
  const info = view.cameraInfo;
  const center = moonPosition(game.frame().primary!.approach!.sample.elapsed,"continuous");
  expect(info.encounterDisc?.x).toBeCloseTo(info.offsetX + center.x*info.pixels/info.metres,6);
  expect(info.encounterDisc?.y).toBeCloseTo(info.offsetY - center.y*info.pixels/info.metres,6);
  expect(info.encounterDisc?.radius).toBeCloseTo(MOON.radius*info.pixels/info.metres,6);
});

test.each([[5,670,685,"ap",1024,768],[6,466,479,"pe",1024,768],[6,449,459,"pe",1280,720],
  [6,505,516,"pe",1440,900],[7,499,508,"ap",1440,900]] as const)(
  "第 %i 课第 %i 帧起，轨道拱点小幅移动时标签不能左右闪回", (lesson,begin,end,key,w,h) => {
    renderWidth = w;
    renderHeight = h;
    const { view } = flight();
    const game = new FlightGame(config,false,"continuous");
    game.command("Lessons");
    game.command("Lesson"+lesson);
    view.lessonMode = true;
    view.toggleMapMode();
    let swaps = 0, samples = 0;
    let previous: THREE.Vector2 | undefined;
    for (let i = 1; i <= end; i++) {
      game.advance(1/60);
      if (i < begin - 45) continue;
      const frame = game.frame();
      view.update(frame,i/60);
      const mark = view.mapMarker(key);
      if (i < begin || !mark) continue;
      const point = new THREE.Vector2(mark.x+mark.labelOffset,mark.y+mark.labelDy);
      if (previous && previous.distanceTo(point)>45) swaps++;
      previous = point;
      samples++;
      const location = view.forecast!;
      const raw = key === "ap" ? frame.state.orbit.apoapsis : frame.state.orbit.periapsis;
      const pos = [...location.points,...location.behind].find(p =>
        Math.hypot((p.x*MAP_SCALE-camera.position.x)/camera.right*w/2+w/2-mark.x,
          -(p.y*MAP_SCALE-camera.position.y)/camera.top*h/2+h/2-mark.y)<.0001);
      expect(pos).toBeDefined();
      expect(Math.abs(Math.hypot(pos!.x,pos!.y)-EARTH.radius-raw)).toBeLessThan(500);
    }
    expect(samples).toBeGreaterThanOrEqual(end-begin-2);
    expect(swaps).toBeLessThanOrEqual(1);
  });

test.each([[5,677,685,"pe"],[7,449,603,"ap"]] as const)("最小窗口第 %i 课的拱点提示不遮住主线或推力预报", (lesson,begin,end,key) => {
  renderWidth = 1024;
  renderHeight = 768;
  const { view } = flight();
  const game = new FlightGame(config,false,"continuous");
  game.command("Lessons");
  game.command("Lesson"+lesson);
  view.lessonMode = true;
  view.toggleMapMode();
  const covered: number[] = [];
  let present = 0;
  for (let i = 1; i <= end; i++) {
    game.advance(1/60);
    if (i < begin) continue;
    view.update(game.frame(),i/60);
    const mark = view.mapMarker(key);
    if (!mark) continue;
    present++;
    if (view.cameraInfo.overlapsPath(mark.x+mark.labelOffset,mark.y+mark.labelDy,56,13)) covered.push(i);
  }
  expect(present).toBeGreaterThan(0);
  expect(covered).toEqual([]);
});

function trailLine() {
  return world.children.find((o): o is TrailLine => o instanceof TrailLine)!;
}

function trailError(index: number, sample: Motion, now: number, follow: number) {
  const trail = trailLine();
  const geometry = trail.source;
  const slot = geometry.getIndex()!.getX(geometry.drawRange.start + index);
  const actual = new THREE.Vector3().fromBufferAttribute(geometry.getAttribute("position"), slot);
  if (geometry.drawRange.count > 1) {
    const drawn = new THREE.Vector3().fromBufferAttribute(
      trail.geometry.getAttribute(index === 0 ? "instanceStart" : "instanceEnd"), Math.max(0, index-1));
    if (!drawn.equals(actual) || trail.geometry.instanceCount !== geometry.drawRange.count-1) return Infinity;
  }
  trail.localToWorld(actual);
  const from = moonPosition(sample.elapsed);
  const to = moonPosition(sample.elapsed + (now - sample.elapsed) * follow);
  const x = (sample.position.x + to.x - from.x) * MAP_SCALE;
  const y = (sample.position.y + to.y - from.y) * MAP_SCALE;
  return Math.hypot(actual.x - x, actual.y - y) * height / (2 * camera.top);
}

test("低空冻结时拉远，轨迹颜色随天空变化；历史线不穿过地月，回近景恢复原色", () => {
  const { sim, view, draw } = flight();
  draw();
  sim.activateStage();
  for (let i = 0; i < 8; i++) { sim.update(.1); draw(); }
  const forecast = world.children.filter((o): o is OrbitLine => o instanceof OrbitLine && o.visible);
  const colours = () => forecast.map(o => o.material.color.getHex());
  expect(forecast.length).toBeGreaterThan(0);
  const day = colours();
  view.frameBody();
  draw();
  expect(colours()).not.toEqual(day);
  expect(trailLine().position.z).toBeLessThan(-7);
  view.resetCamera();
  draw();
  expect(colours()).toEqual(day);
});

test("火箭近景对折返入镜的远段降低墨色，保留原始线段，模拟视角恢复完整可见度", () => {
  const { sim, view, draw } = flight();
  sim.activateStage();
  sim.update(.1);
  draw();
  const strokes = world.children.filter((o): o is OrbitLine => o instanceof OrbitLine);
  const main = strokes.find(line => line.position.z === .2)!;
  expect(main.material.opacity).toBeLessThan(.55);
  while (sim.state.altitude < 4_000) sim.update(.1);
  view.toggleBurnPreview();
  draw();
  const previous = view.forecast;
  const count = main.geometry.instanceCount;
  expect(count).toBeGreaterThan(10);
  expect(main.material.opacity).toBeGreaterThan(.68);
  for (const stroke of strokes) expect(stroke.material.uniforms.returnFade?.value).toBeGreaterThan(.7);
  view.toggleMapMode();
  draw();
  expect(view.forecast).toBe(previous);
  expect(main.geometry.instanceCount).toBe(count);
  for (const stroke of strokes) expect(stroke.material.uniforms.returnFade?.value).toBe(0);
});

test("过早分级后的拱点文字避开正在脱离的级段，不能盖住喷口", () => {
  const { sim, view, draw } = flight();
  sim.activateStage();
  while (sim.state.altitude < 8) sim.update(1/60);
  sim.activateStage();
  view.zoomBy(1.25);
  for (let i = 0; i < 42; i++) {
    sim.update(1/60);
    draw();
    const part = world.getObjectByName("分离级段")!;
    const marker = view.mapMarker("ap");
    if (!marker || !part.visible) continue;
    const origin = part.localToWorld(new THREE.Vector3(0,1.3,0)).project(camera);
    const x = (1 + origin.x) * width/2, y = (1 - origin.y) * height/2;
    expect(Math.abs(x-marker.x-marker.labelOffset) >= 93 || Math.abs(y-marker.y-marker.labelDy) >= 51).toBe(true);
  }
});

test("从发射台第一步开始记录，缩放和切换模拟视角不截断历史", () => {
  const { sim, view, draw } = flight();
  const pad = sim.state;
  draw();
  sim.activateStage();
  sim.update(1 / 60);
  draw();
  expect(sim.state.altitude).toBeLessThan(50);
  const geometry = trailLine().source;
  expect(geometry.drawRange.count).toBe(2);
  expect(trailError(0, pad, sim.state.elapsed, 0)).toBeLessThan(.01);
  for (let i = 0; i < 180; i++) {
    sim.update(1 / 60);
    draw();
  }
  const count = geometry.drawRange.count;
  view.zoomBy(3);
  draw();
  view.toggleMapMode();
  draw();
  view.toggleMapMode();
  draw();
  expect(geometry.drawRange.count).toBe(count);
  expect(trailError(0, pad, sim.state.elapsed, 0)).toBeLessThan(.01);
  view.resetFlightVisuals();
  draw();
  expect(geometry.drawRange.count).toBe(1);
});

test.each([30, 60, 144])("64 倍速和 %i Hz 下，历史线末点每帧都连接真实位置", rate => {
  const { sim, view } = flight();
  sim.enterFreeFlight();
  sim.timeScale = 64;
  let worst = 0;
  for (let i = 0; i < rate * 2; i++) {
    sim.update(1 / rate);
    view.update({ state: sim.state }, i / rate);
    const end = trailLine().source.drawRange.count - 1;
    worst = Math.max(worst, trailError(end, sim.state, sim.state.elapsed, 0));
  }
  expect(worst).toBeLessThan(.01);
});

test("64 倍速飞完一圈后，重新进入视口的旧航迹贴合首段实飞位置", { timeout: 20_000 }, () => {
  const { sim, view } = flight();
  sim.enterFreeFlight();
  sim.timeScale = 64;
  const radius = EARTH.radius + sim.state.altitude;
  const period = 2 * Math.PI * Math.sqrt(radius ** 3 / EARTH.mu);
  const start: THREE.Vector3[] = [];
  for (let i = 0; sim.state.elapsed < period && i < 5200; i++) {
    if (i < 40) start.push(new THREE.Vector3(sim.state.position.x, sim.state.position.y).multiplyScalar(MAP_SCALE));
    view.update({ state: sim.state }, i / 60);
    sim.update(1 / 60);
  }
  expect(sim.state.elapsed).toBeGreaterThanOrEqual(period);
  const trail = trailLine(), geometry = trail.source;
  const { count, start: first } = geometry.drawRange;
  const points = geometry.getAttribute("position");
  const segment = new THREE.Line3(), nearest = new THREE.Vector3();
  let worst = 0;
  for (const point of start) {
    const local = trail.worldToLocal(point).setZ(-.5);
    let error = Infinity;
    for (let i = 0; i < count; i++) {
      segment.start.copy(segment.end);
      segment.end.fromBufferAttribute(points, geometry.getIndex()!.getX(first + i));
      if (i) error = Math.min(error, segment.closestPointToPoint(local, true, nearest).distanceTo(local));
    }
    worst = Math.max(worst, error * height / (2 * camera.top));
  }
  expect(worst).toBeLessThan(.15);
});

test("在模拟视角中飞过的弧段与火箭视角连续，放大和缩小不改变采样", () => {
  const { sim, view } = flight();
  const reference = new FlightScene({} as HTMLCanvasElement, config);
  onTestFinished(() => reference.dispose());
  sim.enterFreeFlight();
  sim.timeScale = 16;
  view.zoomBy(3);
  reference.zoomBy(.45);
  for (let i = 0; i <= 180; i++) {
    if (i === 30 || i === 150) view.toggleMapMode();
    sim.update(1 / 60);
    reference.update({ state: sim.state }, i / 60);
    const expected = trailLine().source;
    view.update({ state: sim.state }, i / 60);
    if (view.mapMode) expect(trailLine().visible).toBe(false);
    if (i !== 180) continue;
    const actual = trailLine().source;
    expect(actual.drawRange.count).toBeGreaterThan(30);
    expect(actual.drawRange).toEqual(expected.drawRange);
    expect(actual.getAttribute("position").array).toEqual(expected.getAttribute("position").array);
  }
});

test("历史缓冲填满后保留出发点、急转和末点，所有折线顶点都来自原始采样", () => {
  const geometry = new TrailGeometry();
  onTestFinished(() => geometry.dispose());
  const positions = geometry.getAttribute("position"), order = geometry.getIndex()!;
  const offset = new THREE.Vector2();
  const samples = Array.from({ length: 2300 }, (_, i) => ({
    elapsed: i, velocity: { x: 0, y: 0 },
    position: { x: 1000 * Math.min(211, i), y: 1000 * Math.max(0, i - 211) }
  }));
  for (const state of samples) geometry.track(state, { x: 0, y: 0 }, 0, 1, true, offset);
  expect(geometry.getAttribute("position")).toBe(positions);
  expect(geometry.getIndex()).toBe(order);
  const indices = [];
  for (let i = 0; i < geometry.drawRange.count; i++) {
    const slot = order.getX(geometry.drawRange.start + i);
    const x = (positions.getX(slot) + offset.x) / MAP_SCALE;
    const y = (positions.getY(slot) + offset.y) / MAP_SCALE;
    const index = Math.round((x + y) / 1000);
    const raw = samples[index]!.position;
    expect(Math.hypot(x - raw.x, y - raw.y)).toBeLessThan(.3);
    expect(index).toBeGreaterThan(indices.at(-1) ?? -1);
    indices.push(index);
  }
  expect(indices[0]).toBe(0);
  expect(indices).toContain(211);
  expect(indices.at(-1)).toBe(samples.length - 1);
});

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
  const geometry = trailLine().source;
  const count = geometry.drawRange.count;
  expect(count).toBeGreaterThanOrEqual(2);
  expect.soft(trailError(count - 2, previous, sim.state.elapsed, 1)).toBeLessThan(.01);
  // 这一步不足以新增采样，但已记录的点仍要跟着月面走。
  sim.update(1 / 120);
  draw();
  expect.soft(geometry.drawRange.count).toBe(count);
  expect.soft(trailError(count - 2, previous, sim.state.elapsed, 1)).toBeLessThan(.01);
  expect.soft(trailError(count - 1, sim.state, sim.state.elapsed, 1)).toBeLessThan(.01);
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
  let replay = sim.state;
  view.zoomBy(320 / 130);
  draw();
  sim.update(.1);
  draw();
  expect(view.cameraInfo.follow).toBe(0);
  // 这一帧横跨 16.6 km。实飞仍只有首尾两个记录，屏内曲线还须经过帧内 120 Hz 的位置。
  const trail = trailLine(), geometry = trail.source;
  const { count, start } = geometry.drawRange;
  const slot = (i: number) => geometry.getIndex()!.getX(start + i);
  expect(slot(0)).toBe(0);
  expect(slot(count - 1)).toBe(1);
  expect(count).toBeGreaterThan(2);
  expect(trailError(0, lunarDeparture, sim.state.elapsed, 0)).toBeLessThan(.01);
  expect(trailError(count - 1, sim.state, sim.state.elapsed, 0)).toBeLessThan(.01);
  const path = Array.from({ length: count }, (_, i) =>
    trail.localToWorld(new THREE.Vector3().fromBufferAttribute(geometry.getAttribute("position"), slot(i))));
  const segment = new THREE.Line3(), nearest = new THREE.Vector3();
  let visible = 0;
  for (let i = 0; i < Math.round(.1 * 64 / FIXED_DT); i++) {
    replay = stepFlight(replay, config, FIXED_DT);
    const point = new THREE.Vector3(replay.position.x * MAP_SCALE, replay.position.y * MAP_SCALE, path[0]!.z);
    if (Math.abs(point.x - camera.position.x) > camera.right || Math.abs(point.y - camera.position.y) > camera.top) continue;
    let error = Infinity;
    for (let j = 1; j < path.length; j++) {
      segment.set(path[j-1]!, path[j]!);
      error = Math.min(error, segment.closestPointToPoint(point, true, nearest).distanceTo(point));
    }
    expect(error * height / (2 * camera.top)).toBeLessThan(.01);
    visible++;
  }
  expect(visible).toBeGreaterThan(4);
  view.toggleMapMode();
  draw();
  expect(trailLine().visible).toBe(false);
  expect(trailLine().source.drawRange.count).toBe(0);
  expect(trailLine().geometry.instanceCount).toBe(0);
});

test("同帧从地图切回并按 B，第一次绘制就按实际天体取景，F 可以取消", () => {
  const { view, sim, draw } = flight();
  sim.enterFreeFlight();
  view.toggleMapMode();
  draw();
  const before = sim.snapshot();
  view.toggleMapMode();
  view.frameBody();
  draw();
  const earthSize = 3.5 * (2*EARTH.radius + sim.state.altitude);
  expect(2*camera.top / MAP_SCALE).toBeCloseTo(earthSize,5);
  view.toggleMapMode();
  draw();
  view.toggleMapMode();
  view.frameBody();
  view.resetCamera();
  draw();
  expect(2*camera.top / MAP_SCALE).toBeCloseTo(320,5);
  expect(sim.snapshot()).toEqual(before);
});

test.each(["zoom","pan","both","reset"])("同帧切到模拟视角后立即 %s 按全图范围和指针锚点计算", action => {
  const { view, sim, draw } = flight();
  sim.enterFreeFlight();
  draw();
  const reference = new FlightScene({} as HTMLCanvasElement,config);
  onTestFinished(() => reference.dispose());
  const input = new FlightPredictions(config).read(sim.state,false);
  const adjust = (camera: FlightScene) => {
    if (action !== "pan") camera.zoomBy(.8,750,210);
    if (action !== "zoom") camera.panBy(110,-85);
    if (action === "reset") camera.resetCamera();
  };
  reference.toggleMapMode();
  reference.update(input,0);
  adjust(reference);
  reference.update(input,0);
  const target = { x:camera.position.x, y:camera.position.y, span:camera.top };
  view.toggleMapMode();
  adjust(view);
  draw();
  expect(camera.top).toBeCloseTo(target.span,8);
  expect(camera.position.x).toBeCloseTo(target.x,8);
  expect(camera.position.y).toBeCloseTo(target.y,8);
  expect(view.cameraInfo.free).toBe(action !== "reset");
  expect(view.inspectFrame(sim.state).pathError).toBeLessThan(.01);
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
  const dy = marker.y + marker.labelDy - (1 - arrow.y) * height / 2;
  expect(Math.abs(dx) >= 74 || Math.abs(dy) >= 26).toBe(true);
});
