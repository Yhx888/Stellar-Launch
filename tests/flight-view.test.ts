import { afterEach, expect, test, vi } from "vitest";
import * as THREE from "three";
import config from "../src/data/rocket.json";
import { applyKeyAction, nudgeFlightForKey } from "../src/game/controls";
import { FlightPredictions } from "../src/game/prediction";
import type { FlightState } from "../src/simulation/types";
import { FixedStepSimulator } from "../src/game/simulator";
import { FlightScene, MAP_SCALE, OrbitLine, rocketVisualCenterY, rocketLength } from "../src/render/scene";
import { mapOrbit, orbitalElements } from "../src/simulation/orbit";
import { returning, escaping, lunarImpact, lunarDeparture } from "./flight-cases";
import { approachLabel, trajectoryLabel } from "../src/ui/format";
import { EARTH, MOON, moonPosition, moonVelocity } from "../src/simulation/physics";

// 只替换显卡入口，实际运行镜头、缓冲区更新、分级和两种视角的投影。
let world: THREE.Scene;
let camera: THREE.OrthographicCamera;
const skyStyle = new Map<string, string>();
let width = 1280;
let reads = 0;
const compile = vi.fn();
vi.mock("three", async importOriginal => ({
  ...await importOriginal<typeof import("three")>(),
  WebGLRenderer: class {
    shadowMap = {};
    compile = compile;
    info = { render: { frame: 0, triangles: 1 }, memory: { geometries: 0 } };
    getContext() { return { isContextLost: () => false }; }
    domElement = { get clientWidth() { reads++; return width; }, get clientHeight() { reads++; return 720; },
      style: { setProperty() {} },
      parentElement: { style: { setProperty: (key: string, value: string) => skyStyle.set(key, value) } } };
    setClearColor() {}
    setSize() {}
    setPixelRatio() {}
    render(scene: THREE.Scene, view: THREE.OrthographicCamera) {
      this.info.render.frame++;
      world = scene;
      camera = view;
      scene.updateMatrixWorld();
      view.updateMatrixWorld();
    }
    dispose() {}
  }
}));

const forecasts = new FlightPredictions(config);
function render(view: FlightScene, state: FlightState, time: number) {
  view.update(forecasts.read(state, view.burnPreview), time);
}

function launch(model?: FlightState["gravityModel"]) {
  vi.stubGlobal("devicePixelRatio", 1);
  const view = new FlightScene({} as HTMLCanvasElement, config);
  const sim = new FixedStepSimulator(config, model);
  sim.activateStage();
  const to = (height: number) => {
    for (let i = 0; i < 4000 && sim.state.altitude < height && !sim.state.crashed; i++) sim.update(1 / 60);
    expect(sim.state.altitude).toBeGreaterThanOrEqual(height);
  };
  const hold = (code: string, frames: number) => {
    sim.controls = applyKeyAction(sim.controls, code, true);
    sim.state = nudgeFlightForKey(sim.state, code);
    for (let i = 0; i < frames; i++) {
      sim.update(1 / 60);
      if (sim.state.orbit.stable && !sim.mission.freeFlight) sim.mission.unlockFreeFlight();
    }
    sim.controls = applyKeyAction(sim.controls, code, false);
  };
  return { sim, view, to, hold };
}

afterEach(() => { width = 1280; vi.unstubAllGlobals(); });

test("近岸与高云按飞行位置分层移动，同帧暂停、切图和恢复不伪造视差", () => {
  const { sim, view, to } = launch("patched");
  const value = (key: string) => Number(skyStyle.get(key));
  render(view, sim.state, 0);
  expect(value("--shore-drop")).toBe(0);
  to(450);
  render(view, sim.state, 1);
  expect(value("--shore-drop")).toBeGreaterThan(.2);
  const low = value("--cloud-rise");
  to(16_000);
  render(view, sim.state, 12);
  const high = value("--cloud-rise");
  expect(high).toBeGreaterThan(low);
  const offset = (x: number) => {
    render(view, { ...sim.state, position: { ...sim.state.position, x } }, 12);
    return value("--cloud-shift");
  };
  expect(offset(1000)).toBeLessThan(offset(-1000));
  view.toggleMapMode();
  render(view, sim.state, 12);
  expect(value("--sky")).toBe(0);
  view.toggleMapMode();
  render(view, sim.state, 89);
  expect(value("--cloud-rise")).toBe(high);
  sim.restart();
  render(view, sim.state, 89);
  expect(value("--shore-drop")).toBe(0);
  view.dispose();
});

test("发射港和三级箭体均为平面剪纸，级段网格的真实上下边缘与镜头测量基准相同", () => {
  const { sim, view } = launch("patched");
  render(view, sim.state, 0);
  const rocket = world.children.find(o => o instanceof THREE.Group && o.children.some(c => c instanceof THREE.Group))!;
  expect(world.children.some(c => c instanceof THREE.Light)).toBe(false);
  const sections = rocket.children.filter(o => o instanceof THREE.Group);
  const bounds = sections.map(group => {
    const part = group.children[0] as THREE.Mesh;
    expect(part.material).toBeInstanceOf(THREE.MeshBasicMaterial);
    part.geometry.computeBoundingBox();
    const box = part.geometry.boundingBox!;
    expect(box.max.z - box.min.z).toBe(0);
    return [box.min.y + group.position.y, box.max.y + group.position.y] as const;
  });
  expect(bounds[0]![0]).toBeCloseTo(0, 6);
  expect(bounds[2]![1]).toBeCloseTo(rocketVisualCenterY(0) * 2, 6);
  for (let i = 1; i < 3; i++) expect(bounds[i]![0]).toBeCloseTo(bounds[i - 1]![1], 6);
  const deck = world.getObjectByName("海上发射港") as THREE.Mesh;
  expect(deck).toBeDefined();
  deck.geometry.computeBoundingBox();
  expect(deck.geometry.boundingBox!.min.z).toEqual(deck.geometry.boundingBox!.max.z);
  view.dispose();
});

test("组装时各级衔接处保持连续的箭身宽度，只有最下方露出喷口", () => {
  const { sim, view } = launch("patched");
  render(view, sim.state, 0);
  const radius = config.stages.map(stage => {
    const mesh = world.getObjectByName(stage.name) as THREE.Mesh;
    const points = mesh.geometry.getAttribute("position");
    mesh.geometry.computeBoundingBox();
    const edge = (y: number) => {
      let half = 0;
      for (let i=0; i<points.count; i++) {
        if (Math.abs(points.getY(i)-y) < 1e-5) half = Math.max(half, Math.abs(points.getX(i)));
      }
      return half;
    };
    return { top: edge(mesh.geometry.boundingBox!.max.y), bottom: edge(0) };
  });
  expect(radius[0]!.bottom).toBeLessThan(radius[0]!.top);
  for (const i of [1,2]) expect(radius[i]!.bottom).toBeCloseTo(radius[i-1]!.top, 5);
  view.dispose();
});

test("箭身保留单拱稿的轮廓、纯色圆窗与窄分舱线，无玻璃反光", () => {
  const { sim, view } = launch("patched");
  render(view,sim.state,0);
  const u = rocketVisualCenterY(0) * 2/234;
  const palettes = config.stages.map((part,i) => {
    const model = world.getObjectByName(part.name) as THREE.Mesh;
    const points = model.geometry.getAttribute("position"), rgb = model.geometry.getAttribute("color");
    const palette = new Set<number>();
    const c = new THREE.Color();
    let radius = 0;
    const windowY = 163*u - (2.67+2.17);
    for(let j=0; j<points.count; j++) {
      const color = c.fromBufferAttribute(rgb,j).getHex();
      palette.add(color);
      radius = Math.max(radius,Math.abs(points.getX(j)));
      if (i === 2 && Math.hypot(points.getX(j),points.getY(j)-windowY) < 9.45*u) {
        expect(color).toBe(0x184f60);
      }
    }
    expect(radius/u).toBeCloseTo(i === 0 ? 39 : 19, 3);
    return palette;
  });
  for (const colors of palettes) {
    expect(colors.has(0x184f60)).toBe(true);
    expect(colors.has(0xe45d41)).toBe(true);
    expect(colors.size).toBeLessThanOrEqual(4);
  }
  view.dispose();
});

test("模拟视角从待发到初升、触月前后和撤销推力预估时取景连续", () => {
  const { view, sim, to } = launch("patched");
  view.toggleMapMode();
  let t = 0;
  const draw = (state = sim.state) => {
    render(view,state,t += 1/60);
    return camera.top;
  };
  const pad = draw();
  sim.update(1/60);
  expect(draw()).toBeCloseTo(pad, 8);
  to(250);
  view.toggleBurnPreview();
  for (let i=0; i<60; i++) draw();
  const wide = draw();
  view.toggleBurnPreview();
  expect(draw()/wide).toBeGreaterThan(.95);
  for (let i=0; i<60; i++) draw();
  expect(draw()).toBeLessThan(.8*wide);
  const moon = moonPosition(0), v = moonVelocity(0);
  const position = { x: moon.x, y: moon.y + MOON.radius + .001 };
  const last = { ...sim.state, position, velocity: { x: v.x, y: v.y-1 }, elapsed: 0, ignited: false,
    altitude: Math.hypot(position.x,position.y) - EARTH.radius };
  view.resetFlightVisuals();
  const before = draw(last);
  expect(draw({ ...last, landed: true, velocity: v })/before).toBeCloseTo(1,5);
  view.dispose();
});

test("离架后提前分级即能看见脱离物，越过百米不会突然出现或截断尾焰", () => {
  const { view, sim, to } = launch("patched");
  to(32);
  sim.activateStage();
  sim.activateStage();
  let last = 0;
  for (let i=0;i<24;i++) {
    render(view,sim.state,sim.state.elapsed);
    const spent = world.getObjectByName("分离级段") as THREE.Mesh;
    expect(spent.visible).toBe(true);
    const bridge = world.getObjectByName("海上发射港")!;
    const low = new THREE.Box3().setFromObject(spent).min.project(camera);
    const deck = new THREE.Box3().setFromObject(bridge).max.project(camera);
    expect(low.y).toBeGreaterThanOrEqual(deck.y - .002);
    const flame = world.getObjectByName("尾焰")!;
    expect(flame.scale.y).toBeGreaterThanOrEqual(last-.19);
    last = flame.scale.y;
    sim.update(1/60);
  }
  view.dispose();
});

test("短间隔连续两次分级时延续上一帧比例，两段分别落后与退出", () => {
  const { view, sim, to } = launch("patched");
  to(35_000);
  const radius = () => {
    render(view, sim.state, sim.state.elapsed);
    return world.getObjectByName(config.stages[2]!.name)!.parent!.parent!.scale.x / camera.top;
  };
  sim.activateStage();
  for (let i=0; i<8; i++) sim.update(1/60);
  sim.activateStage();
  for (let i=0; i<8; i++) sim.update(1/60);
  const before = radius();
  sim.activateStage();
  expect(radius()).toBeCloseTo(before,6);
  const old = world.getObjectByName("先前分离级段")!;
  expect(old.visible).toBe(true);
  expect(world.getObjectByName("分离级段")!.visible).toBe(true);
  sim.activateStage();
  for (let i=0; i<77; i++) sim.update(1/60);
  radius();
  expect(old.visible).toBe(false);
  expect(world.getObjectByName("分离级段")!.visible).toBe(true);
  view.dispose();
});

test("两次分级前后都维持同一把米尺，剩余箭体不额外放大", () => {
  const { sim, view, to } = launch("patched");
  for (const h of [35_000, 105_000]) {
    to(h);
    const width = () => {
      render(view,sim.state,sim.state.elapsed);
      const ship = world.getObjectByName(config.stages[2]!.name)!.parent!.parent!;
      return ship.scale.x / camera.top;
    };
    const before = width();
    sim.activateStage();
    expect(width()).toBeCloseTo(before,5);
    sim.activateStage();
    let last = width();
    for (let i=0;i<65;i++) {
      sim.update(1/60);
      const next = width();
      expect(Math.abs(Math.log(next/last))).toBeLessThan(.05);
      last = next;
    }
    expect(last).toBeCloseTo(before, 9);
  }
  view.dispose();
});

test("刚分离就点火时尾焰止于两级之间，除去分离物和地面约束后恢复原长", () => {
  const { sim, view, to } = launch("patched");
  for (const height of [35_000, 105_000]) {
    to(height);
    sim.activateStage();
    sim.activateStage();
    for (let i=0; i<36; i++) {
      sim.update(1 / 60);
      render(view, sim.state, sim.state.elapsed);
      const flame = world.getObjectByName("尾焰")!;
      const spent = world.getObjectByName("分离级段") as THREE.Mesh;
      const tip = flame.localToWorld(new THREE.Vector3(0,1.2,0)).project(camera);
      const nose = new THREE.Box3().setFromObject(spent).max.project(camera);
      expect(tip.y).toBeGreaterThanOrEqual(nose.y - .0001);
      if (i === 35) expect(flame.scale.y).toBeGreaterThan(1);
    }
  }
  view.dispose();
});

test("离架时撤回检修臂，蒸汽随离架高度消散，地图和重发不会残留", () => {
  const { sim, view, to } = launch("patched");
  render(view, sim.state, 0);
  const arm = world.getObjectByName("检修臂")!, vapor = world.getObjectByName("导流蒸汽")!;
  expect(arm).toBeDefined();
  expect(vapor.visible).toBe(false);
  const ready = arm.position.x;
  to(20);
  render(view, sim.state, .4);
  expect(arm.position.x).toBeLessThan(ready - .7);
  expect(vapor.visible).toBe(true);
  view.toggleMapMode();
  render(view, sim.state, .4);
  expect(arm.parent!.visible).toBe(false);
  view.toggleMapMode();
  to(1000);
  render(view, sim.state, 3);
  expect(vapor.visible).toBe(false);
  sim.restart();
  view.resetFlightVisuals();
  render(view, sim.state, 3);
  expect(arm.position.x).toBe(ready);
  expect(vapor.visible).toBe(false);
  view.dispose();
});

test("脱落的一级与二级沿自身运动离开喷口，地图、恢复和重新装配不会留下废级", () => {
  const { sim, view, to } = launch("patched");
  for (const height of [35_000, 105_000]) {
    to(height);
    render(view, sim.state, sim.state.elapsed);
    sim.activateStage();
    render(view, sim.state, sim.state.elapsed);
    const spent = world.getObjectByName("分离级段")!;
    expect(spent).toBeDefined();
    expect(spent.visible).toBe(true);
    const screenY = () => spent.localToWorld(new THREE.Vector3()).project(camera).y;
    const first = screenY();
    sim.activateStage();
    for (let i = 0; i < 20; i++) sim.update(1 / 60);
    render(view, sim.state, sim.state.elapsed);
    expect(screenY()).toBeLessThan(first - .03);
    expect(view.inspectFrame(sim.state).lengthError).toBeLessThan(.01);
    view.toggleMapMode();
    render(view, sim.state, sim.state.elapsed);
    expect(spent.visible).toBe(false);
    view.toggleMapMode();
    for (let i = 0; i < 90; i++) sim.update(1 / 60);
    render(view, sim.state, sim.state.elapsed);
    expect(spent.visible).toBe(false);
  }
  sim.restart();
  view.resetFlightVisuals();
  render(view, sim.state, 0);
  expect(world.getObjectByName("分离级段")!.visible).toBe(false);
  view.dispose();
});

test("正拱和倒拱在真实水线上闭合，首页月影在桥边留白内，升空后水线不脱离桥墩", () => {
  const { view, sim, to } = launch("patched");
  sim.restart();
  for (width of [1024,1280,1440,1920]) {
    view.resize();
    view.update(forecasts.read(sim.state,false),0,true);
    const mirror = world.getObjectByName("镜海") as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
    const portal = world.getObjectByName("拱桥倒影")!;
    expect(portal).toBeDefined();
    const globe = mirror.material.uniforms.reflection!.value as THREE.Vector3;
    const bound = new THREE.Box3().setFromObject(portal);
    const west = (bound.min.project(camera).x+1)*width/2;
    expect(globe.x - globe.z).toBeGreaterThan(26);
    expect(globe.x + globe.z).toBeLessThan(west);
    expect(globe.y - globe.z).toBeGreaterThan(18);
    expect(globe.y + globe.z).toBeLessThan(mirror.material.uniforms.shore!.value);
  }
  sim.activateStage();
  for (const h of [0, 28, 190, 450]) {
    to(h);
    render(view,sim.state,1);
    const mirror = world.getObjectByName("镜海") as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
    const waterline = new THREE.Box3().setFromObject(world.getObjectByName("拱桥倒影")!).max.project(camera);
    expect(Math.abs((1+waterline.y)*360-mirror.material.uniforms.shore!.value)).toBeLessThan(.1);
  }
  view.dispose();
});

test("日轮单拱稿只有正中一个桥洞，水下倒拱同样保持两侧实心", () => {
  const { view, sim } = launch("patched");
  sim.restart();
  view.update(forecasts.read(sim.state,false),0,true);
  const unit = rocketVisualCenterY(0) * 2 / 234;
  for (const [name, sign] of [["海上发射港", 1], ["拱桥倒影", -1]] as const) {
    const layer = world.getObjectByName(name)!;
    const hits = (x: number) => {
      const point = layer.localToWorld(new THREE.Vector3(x * unit, (-148 + sign * 8) * unit, 5));
      return new THREE.Raycaster(point, new THREE.Vector3(0,0,-1)).intersectObject(layer).length;
    };
    for (let x=-300; x<=600; x+=12) {
      if (Math.abs(x) < 126) expect(hits(x), name + x).toBe(0);
      if (Math.abs(x) > 138) expect(hits(x), name + x).toBeGreaterThan(0);
    }
  }
  view.dispose();
});

test("日轮版画首页按确认稿对齐火箭、太阳、水线和月影，窗口变宽时日轮不变形", () => {
  const { view, sim } = launch("patched");
  sim.restart();
  const n = (prop: string) => parseFloat(skyStyle.get(prop)!);
  for (width of [1152,1280,1920]) {
    view.resize();
    view.update(forecasts.read(sim.state,false), 0, true);
    const tide = world.getObjectByName("镜海") as THREE.Mesh<THREE.BufferGeometry,THREE.ShaderMaterial>;
    const image = tide.material.uniforms.reflection!.value as THREE.Vector3;
    const rocket = world.children.find(o => o instanceof THREE.Group && o.children.some(c => c instanceof THREE.Group))!;
    const base = rocket.localToWorld(new THREE.Vector3()).project(camera);
    const top = rocket.localToWorld(new THREE.Vector3(0, rocketVisualCenterY(0)*2,0)).project(camera);
    expect((1+top.x)*width/2).toBeCloseTo(974*width/1440, 2);
    expect((1-top.y)*360).toBeCloseTo(193*.8, 2);
    expect((1-base.y)*360).toBeCloseTo(427*.8, 2);
    expect(n("--sun-x")).toBeCloseTo(974*width/1440, 2);
    expect(n("--sun-y")).toBeCloseTo(358*.8, 2);
    expect(n("--sun-radius")).toBeCloseTo(269*.8, 2);
    expect(tide.material.uniforms.shore!.value).toBeCloseTo(325*.8, 2);
    expect(image.x).toBeCloseTo(464*width/1440, 2);
    expect(image.y).toBeCloseTo(167*.8, 2);
    expect(image.z).toBeCloseTo(101*.8, 2);
  }
  view.dispose();
});

test("水面反光与日轮对齐，在桥洞离开画面前保持宽度，地图中完全收起", () => {
  const { view, sim, to } = launch("patched");
  view.update(forecasts.read(sim.state,false),0,true);
  const tide = world.getObjectByName("镜海") as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  const sun = tide.material.uniforms.sunPath!.value as THREE.Vector2;
  expect(sun.x).toBeCloseTo(parseFloat(skyStyle.get("--sun-x")!),2);
  expect(sun.y).toBeCloseTo(136*.8,2);
  render(view,sim.state,0);
  const span = sun.y;
  expect(sun.x).toBeCloseTo(width/2,2);
  to(180);
  render(view,sim.state,1);
  expect(sun.y).toBeCloseTo(span,3);
  view.toggleMapMode();
  render(view,sim.state,2);
  expect(tide.visible).toBe(false);
  view.dispose();
});

test("桥影在入水处半透明，末端淡去，月影也透出海水底色", () => {
  const { sim, view } = launch("patched");
  render(view,sim.state,0);
  const echo = world.getObjectByName("拱桥倒影") as THREE.Mesh;
  const pos = echo.geometry.getAttribute("position");
  const colors = echo.geometry.getAttribute("color");
  const alpha = Array.from({length: pos.count}, (_,i) => [pos.getY(i), colors.getW(i)] as const)
    .sort((a,b) => a[0]-b[0]);
  expect(alpha[0]![1]).toBeLessThan(.025);
  expect(alpha.at(-1)![1]).toBeGreaterThan(.2);
  expect(alpha.at(-1)![1]).toBeLessThan(.39);
  for (let i=1; i<alpha.length; i++) expect(alpha[i]![1]).toBeGreaterThanOrEqual(alpha[i-1]![1] - 1e-5);
  const tide = world.getObjectByName("镜海") as THREE.Mesh<THREE.BufferGeometry,THREE.ShaderMaterial>;
  const moonOpacity = tide.material.uniforms.imageOpacity!.value;
  expect(moonOpacity).toBeLessThan(.9);
  expect(moonOpacity).toBeGreaterThan(.5);
  view.dispose();
});

test("最小桌面宽度的发射台月影在左侧面板下面，给正下方的倒 T 驾驶台留出空隙", () => {
  width = 1024;
  const { sim, view } = launch("patched");
  render(view,sim.state,0);
  const mirror = world.getObjectByName("镜海") as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  const globe = mirror.material.uniforms.reflection!.value as THREE.Vector3;
  expect(globe.x - 1.15 * globe.z).toBeGreaterThan(18);
  expect(globe.x + globe.z).toBeLessThan(width / 2 - 212);
  expect(globe.z).toBeGreaterThan(42);
  expect(globe.y - globe.z).toBeGreaterThan(10);
  expect(720 - globe.y - globe.z).toBeGreaterThan(554);
  view.dispose();
});

test("倒影随实际离架高度分解为星光，暂停不动，切图和远离海岸后没有倒影", () => {
  const { view, sim, to } = launch("patched");
  render(view, sim.state, 0);
  const tide = world.getObjectByName("镜海") as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  const stars = world.getObjectByName("倒影星屑") as THREE.Points;
  expect(tide).toBeDefined();
  expect(tide.visible).toBe(true);
  expect(tide.material.uniforms.lunar!.value).toBe(false);
  expect(tide.material.uniforms.progress!.value).toBe(0);
  expect(stars.visible).toBe(false);
  to(160);
  render(view, sim.state, 1);
  const active = tide.material.uniforms.progress!.value;
  expect(active).toBeGreaterThan(.2);
  expect(active).toBeLessThan(.75);
  expect(stars.visible).toBe(true);
  const buffer = stars.geometry.getAttribute("position");
  render(view, sim.state, 65);
  expect(tide.material.uniforms.progress!.value).toBe(active);
  view.toggleMapMode();
  render(view, sim.state, 65);
  expect(stars.visible || tide.visible).toBe(false);
  view.toggleMapMode();
  to(3_000);
  render(view, sim.state, 68);
  expect(stars.visible || tide.visible).toBe(false);
  sim.restart();
  render(view, sim.state, 70);
  expect(tide.material.uniforms.progress!.value).toBe(0);
  expect(stars.geometry.getAttribute("position")).toBe(buffer);
  expect(view.inspectFrame(sim.state).centerError).toBeLessThan(.01);
  view.dispose();
});

test("月面近景在平面内对齐当地水平，触月时星屑聚成地球倒影，地图保留惯性方向", () => {
  const { view, sim } = launch("patched");
  sim.enterFreeFlight();
  const m = moonPosition(0);
  for (const angle of [2.45, -.2, -2.9]) {
    const position = { x: m.x + Math.cos(angle)*MOON.radius, y: m.y + Math.sin(angle)*MOON.radius };
    const state = { ...sim.state, landed: true, position, angle, velocity: moonVelocity(0),
      altitude: Math.hypot(position.x, position.y) - EARTH.radius };
    render(view, state, 0);
    const moon = world.children.find(o => o instanceof THREE.Mesh && o.material.defines?.LUNAR)!;
    const center = moon.position.clone().project(camera);
    expect(center.x).toBeCloseTo(0, 5);
    expect(center.y).toBeLessThan(0);
    const mirror = world.getObjectByName("镜海") as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
    expect(mirror.visible).toBe(true);
    expect(mirror.material.uniforms.lunar!.value).toBe(true);
    expect(mirror.material.uniforms.progress!.value).toBeCloseTo(0, 4);
    expect(view.inspectFrame(state).lengthError).toBeLessThan(.01);
    view.toggleMapMode();
    render(view, state, 0);
    expect(mirror.visible).toBe(false);
    expect(camera.rotation.z).toBe(0);
    view.toggleMapMode();
  }
  view.dispose();
});

test("月面末段展开侧视着陆腿，脚垫收在喷口平面，切图与返轨收回", () => {
  const { sim, view } = launch("patched");
  sim.enterFreeFlight();
  const m = moonPosition(0);
  const position = { x: m.x, y: m.y + MOON.radius };
  const surface = { ...sim.state, landed: true, position, altitude: Math.hypot(position.x, position.y) - EARTH.radius,
    angle: Math.PI / 2, velocity: moonVelocity(0) };
  render(view, surface, 0);
  const legs = world.getObjectByName("着陆腿")!;
  expect(legs).toBeDefined();
  expect(legs.visible).toBe(true);
  const bottom = new THREE.Box3().setFromObject(legs).min.y;
  expect(bottom).toBeCloseTo(position.y * MAP_SCALE, 7);
  view.toggleMapMode();
  render(view, surface, 0);
  expect(legs.visible).toBe(false);
  view.toggleMapMode();
  render(view, sim.state, 0);
  expect(legs.visible).toBe(false);
  view.dispose();
});

test("倾斜触月时以真实轮廓最低点接地，箭尖和着陆腿不会穿过月面", () => {
  const { sim, view } = launch("patched");
  sim.enterFreeFlight();
  const moon = moonPosition(0);
  const position = { x: moon.x, y: moon.y + MOON.radius };
  const surface = { ...sim.state, landed: true, position, altitude: Math.hypot(position.x, position.y) - EARTH.radius,
    velocity: moonVelocity(0) };
  for (const degrees of [52.1, -32, 89, -121, 156, 180]) {
    const state = { ...surface, angle: Math.PI/2 + degrees*Math.PI/180 };
    render(view, state, 0);
    const bottom = Math.min(...["着陆腿", config.stages[2]!.name].map(name => {
      const model = world.getObjectByName(name) as THREE.Mesh;
      const points = model.geometry.getAttribute("position");
      let low = Infinity;
      for (let i = 0; i < points.count; i++) {
        const p = new THREE.Vector3().fromBufferAttribute(points, i).applyMatrix4(model.matrixWorld);
        low = Math.min(low, p.y);
      }
      return low;
    }));
    expect(bottom, String(degrees)).toBeCloseTo(position.y * MAP_SCALE, 7);
    expect(view.inspectFrame(state).centerError).toBeLessThan(.01);
  }
  view.dispose();
});

test("垂直降落最后三百米地平线和岩拱持续靠近，缩放后也不会反向退远", () => {
  const { sim, view } = launch("patched");
  sim.enterFreeFlight();
  const moon = moonPosition(0);
  for (const zoom of [1, .45, 3]) {
    view.resetCamera();
    render(view,sim.state,0);
    view.zoomBy(zoom);
    let previous = Infinity;
    for (let h=310; h>=0; h-=2) {
      const position = { x: moon.x, y: moon.y + MOON.radius + h };
      const state = { ...sim.state, position, altitude: Math.hypot(position.x,position.y)-EARTH.radius,
        angle: Math.PI/2, velocity: moonVelocity(0), landed: h===0 };
      view.update({ state },0);
      const line = parseFloat(skyStyle.get("--arch-top")!) + 416/720*parseFloat(skyStyle.get("--arch-height")!);
      expect(line, `倍率 ${zoom} 离地 ${h} m`).toBeLessThanOrEqual(previous+.003);
      previous = line;
    }
    expect(previous).toBeCloseTo(360 + 29.25 / 320 * 360 * zoom,1);
  }
  view.dispose();
});

test("月面岩拱在末段随脚下地平线移动，切图和返回地球时彻底退出", () => {
  const { sim, view } = launch("patched");
  sim.enterFreeFlight();
  const moon = moonPosition(0);
  const level = (gap: number) => {
    const position = { x: moon.x, y: moon.y + MOON.radius + gap };
    const state = { ...sim.state, landed: gap === 0, position, altitude: Math.hypot(position.x, position.y) - EARTH.radius,
      angle: Math.PI/2, velocity: moonVelocity(0) };
    render(view, state, 0);
    return Number(skyStyle.get("--lunar-arch"));
  };
  expect(level(3000)).toBe(0);
  expect(level(360)).toBeGreaterThan(0);
  expect(level(360)).toBeLessThan(1);
  expect(level(80)).toBe(1);
  const y = parseFloat(skyStyle.get("--arch-top")!);
  expect(level(0)).toBe(1);
  const top = parseFloat(skyStyle.get("--arch-top")!);
  expect(top).toBeLessThan(y);
  expect(top + 416/720 * parseFloat(skyStyle.get("--arch-height")!)).toBeCloseTo(360+29.25/320*360, 1);
  view.toggleMapMode();
  expect(level(0)).toBe(0);
  view.toggleMapMode();
  expect(level(0)).toBe(1);
  render(view,sim.state,1);
  expect(skyStyle.get("--lunar-arch")).toBe("0");
  view.dispose();
});

test("首帧前已提交月球和预报材质的编译，换视角时不重复预热", () => {
  compile.mockClear();
  const { view, sim } = launch();
  expect(compile).toHaveBeenCalledTimes(1);
  const scene: THREE.Scene = compile.mock.calls[0]![0];
  expect(scene.children.some(o => o instanceof THREE.Mesh && o.material.defines?.LUNAR)).toBe(true);
  expect(scene.children.filter(o => o instanceof OrbitLine)).toHaveLength(3);
  view.toggleMapMode();
  render(view, sim.state, 0);
  expect(compile).toHaveBeenCalledTimes(1);
  view.dispose();
});

test("日间火箭视角与全局地图各自同步弹道和推力图例的颜色", () => {
  const { view, sim, to } = launch();
  to(3000);
  view.toggleBurnPreview();
  render(view, sim.state, 0);
  expect(skyStyle.get("--path-ink")).toBe("#064863");
  expect(skyStyle.get("--burn-ink")).toBe("#cf532c");
  view.toggleMapMode();
  render(view, sim.state, 0);
  expect(skyStyle.get("--path-ink")).toBe("#e4f9ed");
  expect(skyStyle.get("--burn-ink")).toBe("#ffb65c");
  view.dispose();
});

test("视口只在尺寸变更时读取，帧内标记、取景和验收复用同一尺寸", () => {
  const { sim, view } = launch("patched");
  sim.enterFreeFlight();
  view.toggleMapMode();
  reads = 0;
  render(view, sim.state, 1);
  view.mapMarker("ap");
  view.mapMarker("pe");
  view.inspectFrame(sim.state);
  expect.soft(reads).toBe(0);
  width = 1024;
  view.resize();
  render(view, sim.state, 2);
  expect(camera.right / camera.top).toBeCloseTo(1024 / 720);
  expect(reads).toBe(2);
  view.dispose();
});

test("大气只保留内外边界，三级箭体各自合批，细节不增加逐件绘制", () => {
  const { sim, view } = launch("patched");
  render(view, sim.state, 0);
  const air = world.children.find(o => o instanceof THREE.Mesh && o.geometry instanceof THREE.RingGeometry) as THREE.Mesh;
  expect.soft(air.geometry.index!.count / 3).toBeLessThanOrEqual(8192);
  const rocket = world.children.find(o => o instanceof THREE.Group && o.children.some(c => c instanceof THREE.Group))!;
  const stages = rocket.children.filter(o => o instanceof THREE.Group);
  expect(stages).toHaveLength(3);
  for (const stage of stages) {
    expect.soft(stage.children.length).toBeLessThanOrEqual(2);
  }
  view.dispose();
});

test("小于百分之一的微推力不会显示成大尾焰，箭体尺寸不受影响", () => {
  const { sim, view } = launch("patched");
  sim.enterFreeFlight();
  const state = { ...sim.state, ignited: true, throttle: .002 };
  render(view, state, 0);
  const rocket = world.children.find(o => o instanceof THREE.Group && o.children.some(c => c instanceof THREE.Group))!;
  const flame = rocket.children.find(o => o instanceof THREE.Mesh && o.children.length)!;
  expect(flame.visible).toBe(true);
  expect(flame.scale.y).toBeGreaterThan(0);
  expect(flame.scale.y).toBeLessThan(.1);
  expect(view.inspectFrame(state).lengthError).toBeLessThan(.01);
  view.dispose();
});

test("首页单独取景突出发射港，进入驾驶后立即恢复固定箭长和中心", () => {
  const { sim, view } = launch("patched");
  sim.restart();
  view.update(forecasts.read(sim.state, false), 0, true);
  const rocket = world.children.find(o => o instanceof THREE.Group && o.children.some(c => c instanceof THREE.Group))!;
  const tip = rocket.localToWorld(new THREE.Vector3(0, rocketVisualCenterY(0) * 2, 0)).project(camera);
  const base = rocket.localToWorld(new THREE.Vector3()).project(camera);
  expect((tip.y - base.y) * 360).toBeGreaterThan(160);
  expect(tip.x).toBeGreaterThan(0.25);
  expect(tip.y).toBeLessThan(0.85);
  render(view, sim.state, 0);
  expect(view.inspectFrame(sim.state).centerError).toBeLessThan(0.01);
  expect(view.inspectFrame(sim.state).lengthError).toBeLessThan(0.01);
  view.dispose();
});

test("离架后单拱平台只向下退，离屏前桥宽保持不变，转入远景不再跳回", () => {
  const { sim, view, to } = launch();
  const spans: number[] = [];
  let lastY = Infinity;
  for (const h of [0, 18, 66, 140, 212, 260]) {
    to(h);
    render(view, sim.state, sim.state.elapsed);
    const port = world.children.find(o => o instanceof THREE.Group && o.children.some(c =>
      c instanceof THREE.Mesh && c.material instanceof THREE.MeshBasicMaterial && c.material.vertexColors))!;
    const unit = rocketVisualCenterY(0)*2 / 234;
    const pier = port.localToWorld(new THREE.Vector3(-136 * unit, -148 * unit, 0)).project(camera);
    const edge = new THREE.Box3().setFromObject(port).min.project(camera);
    // 旧摄动模型下发射台在屏幕横向有微小位移，比例应以拱心为原点。
    const mid = port.localToWorld(new THREE.Vector3()).project(camera);
    expect(edge.x - mid.x).toBeCloseTo((pier.x - mid.x) * 328 / 136, 5);
    const deck = port.localToWorld(new THREE.Vector3()).project(camera);
    expect(deck.y).toBeLessThan(lastY);
    lastY = deck.y;
    spans.push(pier.x - edge.x);
    expect(spans.at(-1)).toBeCloseTo(spans[0]!, 5);
  }
  expect(lastY).toBeLessThan(-1);
  for (const h of [450, 810, 1500, 3000, 8000]) {
    to(h);
    render(view,sim.state,sim.state.elapsed);
    const deck = world.getObjectByName("海上发射港")! as THREE.Mesh<THREE.BufferGeometry,THREE.MeshBasicMaterial>;
    if (deck.parent!.visible && deck.material.opacity > .01) expect(deck.localToWorld(new THREE.Vector3()).project(camera).y).toBeLessThan(-1);
  }
  view.dispose();
});

test("手动缩到能看见桥的范围，发射台和水线在淡出前不回升", () => {
  const { sim, view } = launch("continuous");
  sim.setControls({ ...sim.controls, autopilot: true });
  view.zoomBy(.32);
  let deck = 0, water = 0;
  try {
    for (let frame = 0; frame < 200 && sim.state.altitude < 700; frame++) {
      view.update({ state: sim.state }, frame / 60);
      if (Number(skyStyle.get("--port-opacity")) > 0) {
        const y = 720 * .59 * Number(skyStyle.get("--coast-scale"));
        const shore = y + 720 * Number(skyStyle.get("--pier-depth"));
        expect(y).toBeGreaterThanOrEqual(deck);
        expect(shore).toBeGreaterThanOrEqual(water);
        deck = y;
        water = shore;
      }
      sim.update(1/60);
    }
    expect(water).toBeGreaterThan(deck);
    expect(water).toBeLessThan(720);
    expect(Number(skyStyle.get("--port-opacity"))).toBe(0);
  } finally {
    view.dispose();
  }
});

test.each([false, true])("固定近景离开发射港后地面不回屏，水色不返场，自动驾驶 %s", auto => {
  const { sim, view } = launch("continuous");
  if (auto) sim.setControls({ ...sim.controls, autopilot: true });
  let last = 0, previousHeight = 0, backtrack = 0, maxStep = 0, residual = 0, lowestAfterLiftoff = Infinity;
  try {
    for (let frame = 0; frame < 4000 && sim.state.altitude < 35_000; frame++) {
      const state = sim.state;
      view.update({ state }, frame / 60);
      const span = camera.top - camera.bottom;
      const horizon = (Math.hypot(camera.position.x, camera.position.y) - EARTH.radius * MAP_SCALE) * 720 / span;
      const daylight = Number(skyStyle.get("--bay"));
      if (state.altitude > 270) {
        lowestAfterLiftoff = Math.min(lowestAfterLiftoff, horizon);
        if (state.altitude > 390) residual = Math.max(residual, daylight * Number(skyStyle.get("--port-opacity") ?? 1));
        backtrack += Math.max(0, last - horizon);
      }
      if (previousHeight) maxStep = Math.max(maxStep, span / previousHeight - 1);
      previousHeight = span;
      last = horizon;
      sim.update(1 / 60);
    }
    expect(sim.state.altitude).toBeGreaterThanOrEqual(35_000);
    expect.soft(residual).toBe(0);
    expect.soft(backtrack).toBeLessThan(1);
    expect.soft(lowestAfterLiftoff).toBeGreaterThan(360);
    expect.soft(maxStep).toBe(0);
  } finally {
    view.dispose();
  }
});

test("连续预报保留数千个采样点和橙线截止端，缩放不因时间窗口改变而漏掉弧段", () => {
  const { sim, view } = launch("continuous");
  sim.enterFreeFlight();
  sim.activateStage();
  const state = sim.state;
  const samples = Array.from({length:4097},(_,i) => ({ ...state,elapsed:state.elapsed+i,
    position:{x:state.position.x+i*800, y:state.position.y+9e5*Math.sin(i/1024)} }));
  const primary = {samples,points:samples.map(s=>s.position),behind:[],end:"time" as const};
  const burn = { ...primary, end:"budget" as const };
  view.toggleMapMode();
  view.update({ state, primary, burn },0);
  const lines = world.children.filter((o): o is OrbitLine => o instanceof OrbitLine && o.visible);
  expect(lines).toHaveLength(2);
  for(const line of lines) {
    expect(line.geometry.instanceCount).toBe(4096);
    expect(line.material.alphaToCoverage).toBe(false);
    expect(line.material.depthWrite).toBe(false);
    expect(line.material.fragmentShader).toContain("smoothstep");
  }
  expect(view.burnExtensionMarker).toBeDefined();
  expect(view.inspectFrame(state).pathError).toBeLessThan(.01);
  view.update({state,primary},1);
  expect(view.burnExtensionMarker).toBeUndefined();
  view.dispose();
});

test("底部驾驶台不盖住待发时的月影和落月时的地球倒影", () => {
  const {sim,view}=launch("continuous");
  sim.restart();
  for (width of [1024,1280,1440]) {
    view.resize();
    for (const lunar of [false,true]) {
      const m=moonPosition(0,"continuous");
      const state = lunar ? { ...sim.state,currentStage:2,position:{x:m.x,y:m.y+MOON.radius},
        altitude:12e6,landed:true } : sim.state;
      view.update({state},0);
      const mirror = world.getObjectByName("镜海") as THREE.Mesh<THREE.BufferGeometry,THREE.ShaderMaterial>;
      const {x,y,z:r} = mirror.material.uniforms.reflection!.value as THREE.Vector3;
      // 倒 T 键区、读数栏和下边距合计 132 px。
      expect(Math.hypot(Math.max(0,width/2-204-x),Math.max(0,y-132))).toBeGreaterThan(r+5);
    }
  }
  view.dispose();
});

test("近月微推时同向的滑行与推力线保留可见橙边，天体取景只改变镜头", () => {
  const {sim,view}=launch("continuous");
  sim.enterFreeFlight();
  const moon=moonPosition(9876,"continuous"), v=moonVelocity(9876,"continuous");
  const position={x:moon.x,y:moon.y+MOON.radius+1_291_700};
  const velocity={x:v.x-.006,y:v.y-1816};
  const state={ ...sim.state,position,velocity,altitude:Math.hypot(position.x,position.y)-EARTH.radius,
    orbit:orbitalElements({position,velocity}),elapsed:9876,throttle:.002,ignited:true,angle:2.4 };
  view.toggleBurnPreview();
  render(view,state,1);
  const primary=view.forecast;
  const lines=world.children.filter((o):o is OrbitLine=>o instanceof OrbitLine && o.visible);
  const main=lines.find(o=>o.position.z===.2)!,burn=lines.find(o=>o.position.z===.1)!;
  expect(burn.material.linewidth-main.material.linewidth).toBeGreaterThanOrEqual(2);
  const model=world.getObjectByName(config.stages[2]!.name)!.parent!.parent!;
  const scale=model.scale.x;
  view.frameBody();
  render(view,state,1);
  expect(camera.top/MAP_SCALE).toBeGreaterThan(2*MOON.radius+1_291_700);
  expect(model.scale.x).toBe(scale);
  expect(view.forecast).toBe(primary);
  expect(view.inspectFrame(state).centerError).toBeLessThan(.001);
  view.resetCamera();
  render(view,state,1);
  expect(camera.top/MAP_SCALE).toBeCloseTo(160,7);
  view.dispose();
});

test("待发时主动缩到天体尺度会显示整颗地球，复位回到同样的发射台", () => {
  const {sim,view} = launch("continuous");
  sim.restart();
  view.zoomBy(320/45_000_000);
  render(view,sim.state,0);
  expect(skyStyle.get("--bay")).toBe("0.000");
  expect(skyStyle.get("--sky")).toBe("0.000");
  expect(world.getObjectByName("镜海")!.visible).toBe(false);
  const earth = world.children.find(o=>o instanceof THREE.Mesh && Math.abs(o.geometry.parameters?.radius - EARTH.radius*MAP_SCALE)<1e-9);
  expect(earth?.visible).toBe(true);
  view.resetCamera();
  render(view,sim.state,0);
  expect(skyStyle.get("--bay")).toBe("1.000");
  expect(world.getObjectByName("镜海")!.visible).toBe(true);
  view.dispose();
});

test("垂直点火时主线和推力线重合，仍能同时辨认两种颜色", () => {
  const { sim, view, to } = launch();
  view.toggleBurnPreview();
  to(450);
  for (let i = 0; i < 2; i++) {
    render(view, sim.state, 0);
    const lines = world.children.filter((o): o is OrbitLine => o instanceof OrbitLine && o.visible);
    const burn = lines.find(o => o.position.z === .1)!;
    const main = lines.find(o => o.position.z === .2)!;
    expect(burn.material.linewidth - main.material.linewidth).toBeGreaterThanOrEqual(2);
    view.toggleMapMode();
  }
  view.dispose();
});

test("海湾淡出时水线始终接近发射台，背景覆盖顶边，大气与地球同步显现", () => {
  const { sim, view, to } = launch("patched");
  for (const h of [25, 110, 230, 445, 850, 1420]) {
    to(h);
    render(view, sim.state, sim.state.elapsed);
    const horizon = .5 * (1 - new THREE.Vector3(0, EARTH.radius * MAP_SCALE, 0).project(camera).y);
    const waterline = .59 * Number(skyStyle.get("--coast-scale"));
    expect.soft(Math.abs(waterline - horizon)).toBeLessThan(.02);
    const air = world.children.find(o => o instanceof THREE.Mesh && o.geometry instanceof THREE.RingGeometry) as THREE.Mesh<THREE.RingGeometry, THREE.ShaderMaterial>;
    expect.soft(air.material.uniforms.opacity?.value ?? -1).toBeCloseTo(1 - Number(skyStyle.get("--bay")), 2);
  }
  view.dispose();
});

// 航段在数千万米外时不应套用近景像素间距。逐项核对每个顶点的单精度编码，并独立检查所有可见顶点。
function checkProjectedVertices(line: THREE.Vector3[], raw: readonly { x:number; y:number }[], map: boolean) {
  const x0 = raw[0]!.x*MAP_SCALE, y0 = raw[0]!.y*MAP_SCALE;
  let wrong = 0, visibleError = 0, extent = 0;
  for (const [i, p] of line.entries()) {
    const x = raw[i]!.x*MAP_SCALE, y = raw[i]!.y*MAP_SCALE;
    if (p.x !== x0 + Math.fround(x - x0) || p.y !== y0 + Math.fround(y - y0)) wrong++;
    const screen = p.clone().project(camera);
    const norm = Math.max(Math.abs(screen.x), Math.abs(screen.y));
    extent = Math.max(extent, norm);
    if (norm <= 1) visibleError = Math.max(visibleError, Math.hypot(x-p.x,y-p.y) * 360 / camera.top);
  }
  expect(wrong).toBe(0);
  expect(visibleError).toBeLessThan(.01);
  if (map) expect(extent).toBeLessThan(1);
}

function paths() {
  return world.children.filter((line): line is OrbitLine => line instanceof OrbitLine && line.visible)
    .map(line => {
      const start = line.geometry.getAttribute("instanceStart");
      const end = line.geometry.getAttribute("instanceEnd");
      return Array.from({ length: line.geometry.instanceCount + 1 }, (_, i) => {
        const attr = i ? end : start;
        const k = i ? i - 1 : 0;
        return new THREE.Vector3(attr.getX(k), attr.getY(k), 0).applyMatrix4(line.matrixWorld);
      });
    });
}

test.each(["ArrowRight", "ArrowLeft"])("实飞按住 %s 再反向修正，两种视角都保留两端、速度方向和完整弧形", (key) => {
  const { sim, view, to, hold } = launch();
  to(2300);
  hold(key, 48);
  hold("ArrowDown", 6);
  hold("ArrowUp", 6);
  to(16_000);
  for (const h of [16_000, 35_000, 66_000, 105_000, 134_000]) {
    to(h);
    if (h === 35_000 || h === 105_000) {
      sim.activateStage();
      render(view, sim.state, sim.state.elapsed);
      expect(paths()).toHaveLength(2);
      sim.activateStage();
      hold(key === "ArrowRight" ? "ArrowLeft" : "ArrowRight", 8);
    }
    const state = sim.state;
    const orbit = mapOrbit(state);
    for (const map of [false, true]) {
      if (view.mapMode !== map) view.toggleMapMode();
      render(view, state, state.elapsed);
      const lines = paths();
      expect(lines, `高度 ${h} 地图 ${map}`).toHaveLength(2);
      const rocket = world.children.find(o => o instanceof THREE.Group && o.children.some(c => c instanceof THREE.Group))!;
      const center = rocket.localToWorld(new THREE.Vector3(0, rocketVisualCenterY(state.currentStage), 0));
      for (const [index, line] of lines.entries()) {
        const raw = index ? orbit.points : orbit.behind;
        expect(line.length).toBe(raw.length);
        const first = line[0]!;
        if (!map) expect(Math.hypot(first.x - center.x, first.y - center.y)).toBeLessThan(0.00002);
        const end = line.at(-1)!;
        expect(Math.hypot(end.x, end.y) / MAP_SCALE).toBeCloseTo(EARTH.radius, 0);
        checkProjectedVertices(line, raw, map);
      }
    }
    view.toggleMapMode();
  }
  view.dispose();
});

test.each(["patched", "perturbed"] as const)("%s 全手动方向键和两次分级入轨，收油后两种视角闭合并能恢复到关机检查点", model => {
  const { sim, view, to, hold } = launch(model);
  to(2_000);
  hold("ArrowRight", 50);
  to(18_000);
  hold("ArrowRight", 55);
  to(35_000);
  sim.activateStage();
  sim.activateStage();
  to(49_000);
  hold("ArrowRight", 65);
  to(65_000);
  hold("ArrowDown", 120);
  to(105_000);
  sim.activateStage();
  sim.activateStage();
  to(106_000);
  hold("ArrowDown", 120);
  const coastTo = (time: number) => {
    while (sim.state.elapsed < time && !sim.state.crashed) sim.update(1 / 60);
    expect(sim.state.crashed).toBe(false);
  };
  coastTo(193);
  hold("ArrowRight", 3);
  coastTo(216);
  hold("ArrowUp", 644);
  hold("ArrowDown", 120);
  expect(sim.controls.autopilot).toBe(false);
  expect(sim.mission.freeFlight).toBe(true);
  expect(sim.state.orbit.stable).toBe(true);
  expect(sim.state.throttle).toBe(0);
  for (const map of [false, true]) {
    if (map) view.toggleMapMode();
    render(view, sim.state, sim.state.elapsed);
    const lines = paths();
    expect(lines).toHaveLength(1);
    expect(lines[0]!.at(-1)).toEqual(lines[0]![0]);
  }
  hold("ArrowUp", 30);
  sim.recover();
  expect(sim.state.throttle).toBe(0);
  expect(sim.state.orbit.stable).toBe(true);
  view.dispose();
});

test("月面接触阴影随真实落点转动，在地图上关闭", () => {
  const { sim, view } = launch();
  const moon = moonPosition(0);
  render(view, sim.state, 0);
  const disc = world.children.find(o => o instanceof THREE.Mesh && o.material.defines?.LUNAR) as THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>;
  for (const angle of [.63, 2.3]) {
    const x = Math.cos(angle), y = Math.sin(angle);
    const state = { ...sim.state, position: { x: moon.x + MOON.radius * x, y: moon.y + MOON.radius * y },
      landed: true, velocity: moonVelocity(0), angle };
    render(view, state, 0);
    const lander = disc.material.uniforms.lander!.value as THREE.Vector2;
    expect(lander.x).toBeCloseTo(x, 8);
    expect(lander.y).toBeCloseTo(y, 8);
    view.toggleMapMode();
    render(view, state, 0);
    expect(lander.length()).toBeGreaterThan(2);
    view.toggleMapMode();
  }
  view.dispose();
});

test("月面最后五公里能看清着陆轨迹，贴地时尾焰仍在月面上方", () => {
  const { sim, view } = launch();
  sim.enterFreeFlight();
  const moon = moonPosition(0);
  const v = moonVelocity(0);
  for (const height of [4600, 300, 100, 15]) {
    const position = { x: moon.x, y: moon.y + MOON.radius + height };
    const velocity = { x: v.x + 1, y: v.y - 550 };
    render(view, {
      ...sim.state, position, velocity, angle: Math.PI / 2, ignited: true, throttle: 0.75,
      altitude: Math.hypot(position.x, position.y) - EARTH.radius, orbit: orbitalElements({ position, velocity })
    }, 0);
    const line = paths()[0]!;
    if (height === 4600) expect(line[0]!.distanceTo(line.at(-1)!) * 360 / camera.top).toBeGreaterThan(100);
    const rocket = world.children.find(o => o instanceof THREE.Group && o.children.some(c => c instanceof THREE.Group))!;
    const flame = rocket.children.find(o => o instanceof THREE.Mesh && o.children.length)!;
    const tip = flame.localToWorld(new THREE.Vector3(0, 1.2, 0));
    expect(tip.y).toBeGreaterThanOrEqual((moon.y + MOON.radius) * 1e-5 - 1e-9);
  }
  view.dispose();
});

test("固定近景从发射台到月面都按米制显示，距月面 1292 km 时手动拉远才能同框", () => {
  const { sim, view } = launch("continuous");
  const check = (metres: number, span = 320) => {
    view.update({ state:sim.state }, sim.state.elapsed);
    const rocket = world.getObjectByName(config.stages[2]!.name)!.parent!.parent!;
    const body = new THREE.Box3();
    for (let i = sim.state.currentStage; i < 3; i++) body.expandByObject(world.getObjectByName(config.stages[i]!.name)!);
    const actual = body.getSize(new THREE.Vector3()).y / MAP_SCALE;
    expect(actual).toBeCloseTo(metres,4);
    expect(rocket.scale.x / MAP_SCALE).toBeCloseTo(10,7);
    expect(2 * camera.top / MAP_SCALE).toBeCloseTo(span,4);
    expect(view.inspectFrame(sim.state).centerError).toBeLessThan(.01);
    expect(view.inspectFrame(sim.state).lengthError).toBeLessThan(.01);
  };
  sim.restart();
  check(77.65);
  for (const h of [100,3_000,16_000,35_000,120_000,1_000_000,7_000_000]) {
    sim.state = { ...sim.state, position:{x:0,y:EARTH.radius+h}, altitude:h };
    check(77.65);
  }
  sim.activateStage();
  sim.activateStage();
  check(50.95);
  sim.activateStage();
  sim.activateStage();
  check(29.25);
  const m=moonPosition(9876,"continuous");
  for (const h of [3_000_000,1_291_700,10_000,20,0]) {
    const position = { x:m.x,y:m.y+MOON.radius+h };
    sim.state = { ...sim.state, elapsed:9876, position, altitude:Math.hypot(position.x,position.y)-EARTH.radius };
    check(29.25);
    if (h === 1_291_700) {
      expect((camera.position.y - (m.y+MOON.radius)*MAP_SCALE)/camera.top).toBeGreaterThan(7000);
      view.zoomBy(320/8_000_000);
      check(29.25,8_000_000);
      expect(2*MOON.radius*MAP_SCALE/(2*camera.top)).toBeCloseTo(.43425,5);
      expect(29.25*MAP_SCALE*720/(2*camera.top)).toBeLessThan(.01);
      view.resetCamera();
      check(29.25);
    }
  }
  view.dispose();
});

test("火箭视角保持几何中心和实际箭长，分级、开关预估、模拟视角往返都不触发变焦", () => {
  const { sim, view, to, hold } = launch();
  const check = () => {
    const { state } = sim;
    render(view, state, state.elapsed);
    const rocket = world.children.find(o => o instanceof THREE.Group && o.children.some(c => c instanceof THREE.Group))!;
    const middle = rocketVisualCenterY(state.currentStage);
    const center = rocket.localToWorld(new THREE.Vector3(0, middle, 0)).project(camera);
    const tip = rocket.localToWorld(new THREE.Vector3(0, rocketVisualCenterY(0) * 2, 0)).project(camera);
    expect(Math.hypot(center.x * 640, center.y * 360)).toBeLessThan(0.1);
    expect(Math.hypot(tip.x * 640, tip.y * 360)).toBeCloseTo(rocketLength(state)/2, 2);
    return camera.top;
  };
  const initial = check();
  to(2000);
  hold("ArrowRight", 48);
  for (const h of [3000, 16_000, 35_000, 105_000, 150_000]) {
    to(h);
    const size = check();
    if (h === 35_000 || h === 105_000) {
      sim.activateStage();
      check();
      sim.activateStage();
    }
    view.toggleBurnPreview();
    expect(check()).toEqual(size);
    view.toggleMapMode();
    render(view, sim.state, 0);
    view.toggleMapMode();
    expect(check()).toEqual(size);
  }
  expect(camera.top).toBe(initial);
  view.dispose();
});

test("火箭镜头按倍率改变箭长，但永远居中，手动缩放不被分离、滚轮位置或模拟视角覆盖", () => {
  const { sim, view, to } = launch("patched");
  const check = (zoom: number) => {
    render(view,sim.state,sim.state.elapsed);
    const rocket = world.getObjectByName(config.stages[2]!.name)!.parent!.parent!;
    const center = rocketVisualCenterY(sim.state.currentStage);
    const mid = rocket.localToWorld(new THREE.Vector3(0,center,0)).project(camera);
    const peak = rocket.localToWorld(new THREE.Vector3(0,2*rocketVisualCenterY(0),0)).project(camera);
    expect(Math.hypot(mid.x*640, mid.y*360)).toBeLessThan(.01);
    expect(Math.hypot(peak.x*640, peak.y*360)).toBeCloseTo(rocketLength(sim.state)*zoom/2, 3);
    expect(view.inspectFrame(sim.state).lengthError).toBeLessThan(.01);
  };
  check(1);
  const atPad = camera.top;
  view.zoomBy(2,40,64);
  view.panBy(210,120);
  check(2);
  expect(camera.top).toBeCloseTo(atPad/2,7);
  to(35000);
  sim.activateStage();
  sim.activateStage();
  check(2);
  view.toggleMapMode();
  render(view,sim.state,0);
  view.zoomBy(.8);
  view.toggleMapMode();
  check(2);
  view.resetCamera();
  check(1);
  view.dispose();
});

test("飞行静止时缩放也逐帧绘制，箭体保持居中，模拟视角仍锚定滚轮位置", () => {
  const { sim, view, to } = launch("patched");
  to(16_000);
  const input = forecasts.read(sim.state, false);
  const draw = (dt: number) => view.update(input, 1, false, dt);
  draw(0);
  view.zoomBy(2);
  expect(view.cameraMoving).toBe(true);
  draw(.09);
  expect(view.cameraInfo.zoom).toBeCloseTo(Math.SQRT2, 5);
  expect(view.inspectFrame(sim.state).centerError).toBeLessThan(.01);
  draw(.09);
  expect(view.cameraMoving).toBe(false);
  view.toggleMapMode();
  draw(0);
  const p = new THREE.Vector3(.5,-.5,0).unproject(camera);
  const top = camera.top;
  view.zoomBy(2,960,540);
  for (let i=0; i<12; i++) {
    draw(1/60);
    const q = p.clone().project(camera);
    expect(q.x).toBeCloseTo(.5,6);
    expect(q.y).toBeCloseTo(-.5,6);
    expect(view.inspectFrame(sim.state).pathError).toBeLessThan(.01);
  }
  expect(view.cameraMoving).toBe(false);
  expect(camera.top).toBeCloseTo(top/2,7);
  view.dispose();
});

test("模拟视角复位时平滑回到当帧全轨迹，结束后继续跟随飞船", () => {
  const { sim, view, to } = launch("patched");
  to(35_000);
  view.toggleMapMode();
  const draw = (dt: number) => view.update(forecasts.read(sim.state,false), sim.state.elapsed, false, dt);
  draw(0);
  const base = camera.top;
  view.zoomBy(8);
  draw(Infinity);
  view.panBy(186,92);
  draw(0);
  const start = camera.position.clone();
  view.resetCamera();
  draw(0);
  expect(camera.position.distanceTo(start)).toBeLessThan(1e-9);
  expect(view.cameraMoving).toBe(true);
  for (let i=0; i<6; i++) { sim.update(1/60); draw(1/60); }
  expect(camera.top).toBeGreaterThan(base/8);
  expect(camera.top).toBeLessThan(base);
  for (let i=0; i<20; i++) { sim.update(1/60); draw(1/60); }
  expect(view.cameraMoving || view.cameraInfo.free).toBe(false);
  expect(camera.position.y).toBeCloseTo(sim.state.position.y*MAP_SCALE,7);
  expect(view.inspectFrame(sim.state).mapExtent).toBeLessThan(1);
  view.dispose();
});

test("模拟视角能辨认细长轨迹穿过读数区域，即使该线段的两端均在屏幕外", () => {
  const line = new OrbitLine(0xffffee,1);
  line.project([{x:-50/MAP_SCALE, y:-50/MAP_SCALE},{x:50/MAP_SCALE,y:50/MAP_SCALE}]);
  expect(line.crossesBox(0,0,2,1)).toBe(true);
  expect(line.crossesBox(3,-3,2,1)).toBe(false);
  line.rebase({x:9,y:-18});
  expect(line.crossesBox(13,12,2,1)).toBe(true);
  line.project([]);
  expect(line.crossesBox(0,0,2,1)).toBe(false);
  line.geometry.dispose();
  line.material.dispose();
});

test("模拟视角定点缩放、拖动、飞行、切图与复位都保持真实投影和独立取景", () => {
  const { sim, view, to } = launch("patched");
  to(35000);
  const draw = () => render(view,sim.state,sim.state.elapsed);
  view.toggleMapMode();
  draw();
  const forecast = view.forecast;
  const p = new THREE.Vector3(.36,-.21,0).unproject(camera);
  const before = camera.top;
  const state = sim.state;
  view.zoomBy(2,640*1.36,360*1.21);
  draw();
  expect(camera.top).toBeCloseTo(before/2, 7);
  expect(p.clone().project(camera).x).toBeCloseTo(.36,6);
  expect(p.clone().project(camera).y).toBeCloseTo(-.21,6);
  view.panBy(-130,56);
  draw();
  const moved = p.clone().project(camera);
  expect(moved.x).toBeCloseTo(.36-130/640,6);
  expect(moved.y).toBeCloseTo(-.21-56/360,6);
  const focus = camera.position.clone(), fixed = camera.top;
  view.toggleBurnPreview();
  draw();
  expect(view.forecast).toBe(forecast);
  expect(sim.state).toBe(state);
  expect(view.cameraInfo.free).toBe(true);
  expect(view.cameraInfo.metres / view.cameraInfo.pixels).toBeCloseTo(2*camera.top/720/MAP_SCALE,5);
  view.toggleMapMode();
  draw();
  to(44000);
  view.toggleMapMode();
  draw();
  expect(camera.position.distanceTo(focus)).toBeLessThan(1e-9);
  expect(camera.top).toBe(fixed);
  view.resetCamera();
  draw();
  expect(view.cameraInfo.free).toBe(false);
  expect(camera.position.x).toBeCloseTo(sim.state.position.x*MAP_SCALE,7);
  expect(view.inspectFrame(sim.state).mapExtent).toBeLessThan(1);
  view.dispose();
});

test("两套镜头拒绝非法数值，缩放有界，恢复与重发清除旧取景", () => {
  const { sim, view, to } = launch("patched");
  to(3000);
  for (const map of [false,true]) {
    if (map) view.toggleMapMode();
    render(view,sim.state,1);
    const start = camera.top, center = camera.position.clone();
    for (const z of [0,-1,NaN,Infinity]) view.zoomBy(z);
    view.panBy(NaN,8);
    view.zoomBy(2,Infinity,5);
    render(view,sim.state,1);
    expect(camera.top).toBe(start);
    expect(camera.position).toEqual(center);
    for (const step of [1e100,1e-100]) {
      view.zoomBy(step);
      render(view,sim.state,1);
      expect(camera.top).toBeGreaterThan(.0001);
      expect(camera.top).toBeLessThan(100_000);
    }
    view.resetFlightVisuals();
    render(view,sim.state,1);
    expect(camera.top).toBe(start);
    expect(view.cameraInfo.free).toBe(false);
  }
  view.dispose();
});

test("低空转向并开启预估后，主线仍然清晰，箭体和尾焰都留在地面以上", () => {
  const { sim, view, to, hold } = launch();
  view.toggleBurnPreview();
  to(2000);
  hold("ArrowRight", 50);
  for (const h of [3100, 16_000, 35_000]) {
    if (h === 35_000) {
      to(18_000);
      hold("ArrowRight", 55);
    }
    to(h);
    render(view, sim.state, 0);
    const rocket = world.children.find(o => o instanceof THREE.Group && o.children.some(c => c instanceof THREE.Group))!;
    const flame = rocket.children.find(o => o instanceof THREE.Mesh && o.children.length)!;
    const tip = flame.localToWorld(new THREE.Vector3(0, 1.2, 0));
    expect(Math.hypot(tip.x, tip.y)).toBeGreaterThanOrEqual(EARTH.radius * 1e-5 - 1e-9);
    expect(flame.scale.y).toBeGreaterThan(0.2);
    const mainArc = paths()[1]!;
    const extent = mainArc.map(p => p.project(camera).y);
    expect((Math.max(...extent) - Math.min(...extent)) * 360).toBeGreaterThan(140);
  }
  view.dispose();
});

test("沿地平线入轨点火时，喷口与地表的距离不能截短平行喷焰", () => {
  const { sim, view } = launch();
  sim.enterFreeFlight();
  sim.ignite();
  render(view, sim.state, 0);
  const rocket = world.children.find(o => o instanceof THREE.Group && o.children.some(c => c instanceof THREE.Group))!;
  const flame = rocket.children.find(o => o instanceof THREE.Mesh && o.children.length)!;
  expect(flame.scale.y).toBeCloseTo(1.1);
  view.dispose();
});

test("地图中当前月面遮住背后的轨迹，交会采用抵达时刻，离屏标注不占用火箭视角", () => {
  const { sim, view, to, hold } = launch();
  to(2000);
  hold("ArrowRight", 50);
  to(16_000);
  render(view, sim.state, 0);
  expect(view.mapMarker("ap")).toBeUndefined();
  view.toggleMapMode();
  render(view, sim.state, 0);
  expect(view.mapMarker("ap")).toBeDefined();
  const moon = world.children.find(o => o instanceof THREE.Mesh && o.geometry.type === "CircleGeometry"
    && Math.abs(o.geometry.parameters.radius - MOON.radius * 1e-5) < 0.001)!;
  for (const line of world.children.filter(o => o instanceof OrbitLine)) {
    expect(moon.position.z).toBeGreaterThan(line.position.z);
  }
  view.dispose();
});

test("大幅左转后滑过远地点，文字避开箭身，下降时箭尾不提前进入地面", () => {
  const { sim, view, to, hold } = launch();
  to(2000);
  hold("ArrowLeft", 80);
  to(16_000);
  hold("ArrowRight", 30);
  hold("ArrowDown", 120);
  for (let n = 0; n < 3000 && sim.state.prevRadialVel > 0; n++) sim.update(1 / 60);
  render(view, sim.state, 0);
  const marker = view.mapMarker("ap");
  expect(marker).toBeDefined();
  expect(Math.abs(marker?.labelOffset ?? 0)).toBeGreaterThan(90);
  for (let n = 0; n < 3000 && sim.state.altitude > 9_000; n++) sim.update(1 / 60);
  render(view, sim.state, 0);
  const rocket = world.children.find(o => o instanceof THREE.Group && o.children.some(c => c instanceof THREE.Group))!;
  const nozzle = rocket.localToWorld(new THREE.Vector3());
  expect(Math.hypot(nozzle.x, nozzle.y)).toBeGreaterThan(EARTH.radius * 1e-5);
  view.dispose();
});

test.each([false, true])("离月返地的全弧与推力线逐点对应惯性系，不能在空中绕圈中断，地图 %s", map => {
  const { sim, view } = launch("patched");
  sim.enterFreeFlight();
  const state = { ...sim.state, ...lunarDeparture, altitude: 15_683_100, angle: Math.PI, ignited: true, throttle: 1 };
  if (map) view.toggleMapMode();
  view.toggleBurnPreview();
  const frame = forecasts.read(state, true);
  expect(frame.primary!.end).toBe("earth-impact");
  expect(frame.burn!.end).toBe("earth-impact");
  view.update(frame, 0);
  const lines = paths();
  expect(lines).toHaveLength(3);
  for (const [i, raw] of [frame.primary!.behind, frame.primary!.points, frame.burn!.points].entries()) {
    const line = lines[i]!;
    const end = line.at(-1)!;
    expect.soft(Math.hypot(end.x, end.y) / MAP_SCALE, `第 ${i} 条线终点半径（米）`).toBeCloseTo(EARTH.radius, -1);
    expect.soft(line.length).toBe(raw.length);
    checkProjectedVertices(line, raw, map);
  }
  view.dispose();
});

test("验收不能把顶点连续但偏离真实返地弧线的预报判成正常", () => {
  const { sim, view, to } = launch();
  to(16_000);
  view.toggleBurnPreview();
  const frame = forecasts.read(sim.state, true);
  view.update(frame, 0);
  const lines = world.children.filter((o): o is OrbitLine => o instanceof OrbitLine && o.visible);
  for (const [i, path] of [frame.primary!.behind, frame.primary!.points, frame.burn!.points].entries()) {
    const shifted = path.map((p, j) => ({ x: p.x + (j === 5 ? 1000 : 0), y: p.y }));
    lines[i]!.project(shifted);
    expect.soft(view.inspectFrame(sim.state).missing).toBe(true);
    lines[i]!.project(path);
    expect(view.inspectFrame(sim.state).missing).toBe(false);
  }
  view.dispose();
});

test("三级满推力掠月穿出进近窗口，每帧两条预测线都保持平滑，火箭居中", { timeout: 30_000 }, () => {
  const { sim, view } = launch();
  sim.enterFreeFlight();
  const position = { x: 7_484_902.909931, y: 18_545_733.446507 };
  const velocity = { x: 23_483.851679, y: 25_925.067219 };
  sim.state = {
    ...sim.state, position, velocity, angle: Math.atan2(velocity.y, velocity.x),
    altitude: Math.hypot(position.x, position.y) - EARTH.radius, orbit: orbitalElements({ position, velocity })
  };
  sim.ignite();
  sim.timeScale = 16;
  view.toggleBurnPreview();
  let lastHeading = 0, maxTurn = 0;
  for (let i = 0; i < 720; i++) {
    sim.update(1 / 60);
    render(view, sim.state, i / 60);
    const lines = world.children.filter((o): o is OrbitLine => o instanceof OrbitLine && o.visible);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const line of lines.slice(-2)) {
      const start = line.geometry.getAttribute("instanceStart");
      const end = line.geometry.getAttribute("instanceEnd");
      let heading: number | undefined;
      for (let k = 0; k < line.geometry.instanceCount; k++) {
        const dx = end.getX(k) - start.getX(k), dy = end.getY(k) - start.getY(k);
        if (Math.hypot(dx, dy) < 0.005) continue;
        const angle = Math.atan2(dy, dx);
        if (heading !== undefined) maxTurn = Math.max(maxTurn, Math.abs(Math.sin(angle - heading)));
        if (heading === undefined && line === lines.at(-2)) {
          if (lastHeading) maxTurn = Math.max(maxTurn, Math.abs(Math.sin(angle - lastHeading)));
          lastHeading = angle;
        }
        heading = angle;
      }
    }
    const rocket = world.children.find(o => o instanceof THREE.Group && o.children.some(c => c instanceof THREE.Group))!;
    const mid = rocket.localToWorld(new THREE.Vector3(0, rocketVisualCenterY(2), 0)).project(camera);
    expect(Math.hypot(mid.x, mid.y)).toBeLessThan(1e-6);
  }
  expect(maxTurn).toBeLessThan(0.005);
  expect(sim.state.crashed).toBe(false);
  const moon = moonPosition(sim.state.elapsed);
  expect(Math.hypot(sim.state.position.x - moon.x, sim.state.position.y - moon.y)).toBeGreaterThan(6_000_000);
  view.dispose();
});

test("越过逃逸速度的全景下，箭体和尾焰仍在地球前方可见，锚点不漂移", () => {
  const { sim, view, to, hold } = launch();
  to(2400);
  hold("ArrowLeft", 12);
  for (const h of [35_000, 105_000]) {
    to(h);
    sim.activateStage();
    sim.activateStage();
  }
  for (let n = 0; n < 3000 && Number.isFinite(sim.state.orbit.apoapsis); n++) sim.update(1 / 60);
  expect(sim.state.orbit.apoapsis).toBe(Infinity);
  render(view, sim.state, sim.state.elapsed);
  const rocket = world.children.find(o => o instanceof THREE.Group && o.children.some(c => c instanceof THREE.Group))!;
  const flame = rocket.children.find(o => o instanceof THREE.Mesh && o.children.length)!;
  expect(flame.scale.y).toBeGreaterThan(0.25);
  const tip = flame.localToWorld(new THREE.Vector3(0, 1.2, 0));
  expect(Math.hypot(tip.x, tip.y, tip.z + 3)).toBeGreaterThan(EARTH.radius * 1e-5);
  const center = rocket.localToWorld(new THREE.Vector3(0, rocketVisualCenterY(2), 0)).project(camera);
  const start = paths()[0]![0]!.project(camera);
  expect(Math.hypot(center.x - start.x, center.y - start.y) * 640).toBeLessThan(0.1);
  view.dispose();
});

test("入轨变焦和开启推力预估不能让轨迹锚点滑向喷口", () => {
  const { view, sim, to, hold } = launch();
  to(3000);
  hold("ArrowRight", 45);
  to(16_000);
  view.toggleBurnPreview();
  for (const orbit of [false, true]) {
    if (orbit) sim.enterFreeFlight();
    render(view, sim.state, sim.state.elapsed);
    const rocket = world.children.find(o => o instanceof THREE.Group && o.children.some(c => c instanceof THREE.Group))!;
    const center = rocket.localToWorld(new THREE.Vector3(0, rocketVisualCenterY(sim.state.currentStage), 0));
    const start = paths()[0]![0]!;
    expect(Math.hypot(start.x - center.x, start.y - center.y) * 360 / camera.top).toBeLessThan(0.1);
  }
  view.dispose();
});

test.each([["patched", false], ["patched", true], ["perturbed", false], ["perturbed", true],
  ["continuous", false], ["continuous", true]] as const)(
  "%s 发射至着陆每一帧检查火箭中心、箭长、地图取景与轨迹连续性，推力预估 %s", { timeout: 120_000 }, async (model, preview) => {
  const { view, sim } = launch(model);
  const map = new FlightScene({} as HTMLCanvasElement, config);
  map.toggleMapMode();
  if (preview) {
    view.toggleBurnPreview();
    map.toggleBurnPreview();
  }
  sim.restart();
  sim.controls.autopilot = true;
  let frames = 0, maxCenter = 0, maxLengthError = 0, maxBounds = 0, maxZoom = 0, maxBend = 0;
  let previousHeight = 0, lastDirection = 0, worstFrame = 0, missing = 0;
  while (frames < 18_000 && !sim.state.landed && !sim.state.crashed) {
    sim.update(1 / 60);
    const state = sim.state;
    if (state.orbit.stable && !sim.mission.freeFlight) sim.mission.unlockFreeFlight();
    // 连续六次全程双视角绘制会阻塞测试进程的消息队列。只让出事件循环，仿真仍逐帧推进。
    if (frames % 2400 === 0) await new Promise<void>(resolve => setImmediate(resolve));
    render(view, state, ++frames / 60);
    const rocket = world.children.find(o => o instanceof THREE.Group && o.children.some(c => c instanceof THREE.Group))!;
    const mid = rocket.localToWorld(new THREE.Vector3(0, rocketVisualCenterY(state.currentStage), 0)).project(camera);
    const tip = rocket.localToWorld(new THREE.Vector3(0, rocketVisualCenterY(0) * 2, 0)).project(camera);
    maxCenter = Math.max(maxCenter, Math.hypot(mid.x * 640, mid.y * 360));
    maxLengthError = Math.max(maxLengthError, Math.abs(Math.hypot(tip.x * 640, tip.y * 360) - rocketLength(state)/2));
    render(map, state, frames / 60);
    if (state.altitude <= 0 || state.landed) continue;
    const lines = world.children.filter((o): o is OrbitLine => o instanceof OrbitLine && o.visible);
    if (!lines.length) missing++;
    for (const line of lines) {
      const end = line.geometry.getAttribute("instanceEnd");
      // 相机和顶点必须在同一个坐标系中量取距离，包含线对象的世界变换。
      const localCamera = line.worldToLocal(camera.position.clone());
      for (let i = 0; i < line.geometry.instanceCount; i++) {
        maxBounds = Math.max(maxBounds, Math.abs(end.getX(i) - localCamera.x) / camera.right,
          Math.abs(end.getY(i) - localCamera.y) / camera.top);
      }
    }
    const zoom = previousHeight ? Math.abs(Math.log(camera.top / previousHeight)) : 0;
    if (zoom > maxZoom) { maxZoom = zoom; worstFrame = frames; }
    previousHeight = camera.top;
    const path = lines.at(preview && state.ignited && state.throttle > 0 ? -2 : -1);
    if (!path) missing++;
    if (path && state.altitude > 1000) {
      const end = path.geometry.getAttribute("instanceEnd");
      const k = Math.min(2, path.geometry.instanceCount - 1);
      const localCamera = path.worldToLocal(camera.position.clone());
      const dx = end.getX(k) - localCamera.x, dy = end.getY(k) - localCamera.y;
      if (Math.hypot(dx, dy) > 0.001) {
        const direction = Math.atan2(dy, dx);
        if (lastDirection) maxBend = Math.max(maxBend, Math.abs(Math.atan2(
          Math.sin(direction - lastDirection), Math.cos(direction - lastDirection))));
        lastDirection = direction;
      }
    }
  }
  console.log({ frames, maxCenter, maxLengthError, maxBounds, maxZoom, worstFrame, maxBend, missing });
  expect(sim.state.landed).toBe(true);
  expect(maxCenter).toBeLessThan(0.1);
  expect(maxLengthError).toBeLessThan(0.05);
  expect(missing).toBe(0);
  expect(maxBounds).toBeLessThan(1);
  expect(maxZoom, `第 ${worstFrame} 帧地图突变`).toBeLessThan(0.05);
  expect(maxBend).toBeLessThan(0.06);
  map.dispose();
  view.dispose();
});

test("火箭视角中点火和分级不重画另一条主轨迹，推力预估独立开关", () => {
  const { sim, view, to, hold } = launch();
  to(2500);
  hold("ArrowRight", 55);
  to(35_000);
  render(view, sim.state, 0);
  const primary = paths();
  view.toggleBurnPreview();
  render(view, sim.state, 1);
  expect(paths()).toHaveLength(3);
  expect(paths().slice(0, 2)).toEqual(primary);
  sim.activateStage();
  render(view, sim.state, 2);
  expect(paths()).toEqual(primary);
  sim.activateStage();
  render(view, sim.state, 3);
  expect(paths()).toHaveLength(3);
  expect(paths().slice(0, 2)).toEqual(primary);
  view.dispose();
});

test("切换地图和火箭视角不改变预报事件，掠月、撞月与远端延伸分别标示", () => {
  const { sim, view } = launch();
  for (const s of [returning, escaping, lunarImpact]) {
    const state = { ...sim.state, ...s, altitude: Math.hypot(s.position.x, s.position.y) - EARTH.radius };
    for (const map of [false, true]) {
      if (view.mapMode !== map) view.toggleMapMode();
      render(view, state, 0);
      const path = view.forecast!;
      const text = trajectoryLabel(path.end, state.orbit.apoapsis);
      const label = approachLabel(path.approach!);
      if (s === lunarImpact) {
        expect(label).toContain("触月");
        expect(text).toContain("月面");
      } else {
        expect(label).toMatch(/掠月.*3[0-9]{3} km/);
        expect(text).toContain(s === escaping ? "延伸" : "地表");
      }
      expect(!!view.extensionMarker).toBe(map && s === escaping);
    }
  }
  expect(trajectoryLabel("time", 12)).toContain("时限");
  expect(trajectoryLabel("budget", 12)).toContain("步数");
  view.dispose();
});

test("反复销毁场景时，共用材质、几何和方向光阴影只释放一次", () => {
  const { view, sim } = launch();
  render(view, sim.state, 0);
  const resources = new Set<{ dispose(): void }>();
  world.traverse(object => {
    if (object instanceof THREE.DirectionalLight) resources.add(object.shadow);
    if (object instanceof THREE.Mesh || object instanceof THREE.Points || object instanceof THREE.Line) {
      resources.add(object.geometry);
      for (const m of [object.material].flat()) resources.add(m);
    }
  });
  expect(resources.size).toBeGreaterThan(10);
  const checks = [...resources].map(r => vi.spyOn(r, "dispose"));
  view.dispose();
  view.dispose();
  for (const check of checks) expect(check).toHaveBeenCalledTimes(1);
});

test("验收接口读出真实绘制帧并能识别过时的状态、箭体长度和地图边界", () => {
  const { view, sim, to } = launch();
  to(5000);
  render(view, sim.state, 10);
  const first = view.inspectFrame(sim.state);
  expect(first.frame).toBe(1);
  expect(first.stale).toBe(false);
  expect(first.missing).toBe(false);
  expect(first.centerError).toBeLessThan(0.01);
  expect(first.lengthError).toBeLessThan(0.01);
  sim.update(1 / 60);
  expect(view.inspectFrame(sim.state).stale).toBe(true);
  view.toggleMapMode();
  render(view, sim.state, 11);
  const map = view.inspectFrame(sim.state);
  expect(map.mapExtent).toBeGreaterThan(0);
  expect(map.mapExtent).toBeLessThan(1);
  view.dispose();
});

test("贴近月面时两种视角的线段缓冲都保留亚米位移，首尾点与投影相符", () => {
  const { view, sim } = launch();
  sim.enterFreeFlight();
  const elapsed = 9400;
  const center = moonPosition(elapsed);
  const v = moonVelocity(elapsed);
  const axis = { x: -0.8, y: 0.6 };
  for (const map of [false, true]) {
    if (map) view.toggleMapMode();
    let maxError = 0;
    for (let frame = 0; frame < 120; frame++) {
      const r = MOON.radius + 6 - frame / 20;
      const position = { x: center.x + r * axis.x, y: center.y + r * axis.y };
      const velocity = { x: v.x - 3 * axis.x, y: v.y - 3 * axis.y };
      const state = { ...sim.state, elapsed, position, velocity, angle: Math.atan2(axis.y, axis.x),
        altitude: Math.hypot(position.x, position.y) - EARTH.radius, orbit: orbitalElements({ position, velocity }) };
      render(view, state, frame / 60);
      const points = paths()[0]!;
      const impact = view.forecast!.approach!.sample;
      const moon = moonPosition(impact.elapsed);
      const end = { x: center.x + impact.position.x - moon.x, y: center.y + impact.position.y - moon.y };
      for (const [actual, expected] of [[points[0]!, position], [points.at(-1)!, end]] as const) {
        maxError = Math.max(maxError, Math.hypot(actual.x - expected.x * 1e-5, actual.y - expected.y * 1e-5) * 360 / camera.top);
      }
    }
    expect.soft(maxError, map ? "地图" : "火箭视角").toBeLessThan(0.01);
  }
  view.dispose();
});

test("逐帧检查从实际顶点识别断裂、局部缺段和预估线意外隐藏", () => {
  const { sim, view, to } = launch();
  to(16_000);
  view.toggleBurnPreview();
  render(view, sim.state, 0);
  const lines = world.children.filter((o): o is OrbitLine => o instanceof OrbitLine && o.visible);
  expect(lines.length).toBe(3);
  expect(view.inspectFrame(sim.state).pathError).toBeLessThan(0.01);
  const main = lines[1]!;
  const start = main.geometry.getAttribute("instanceStart");
  const before = start.getX(3);
  start.setX(3, before + 1);
  expect(view.inspectFrame(sim.state).missing).toBe(true);
  start.setX(3, before);
  expect(view.inspectFrame(sim.state).missing).toBe(false);
  lines[0]!.geometry.instanceCount--;
  expect(view.inspectFrame(sim.state).missing).toBe(true);
  lines[0]!.geometry.instanceCount++;
  lines[2]!.visible = false;
  expect(view.inspectFrame(sim.state).missing).toBe(true);
  view.dispose();
});
