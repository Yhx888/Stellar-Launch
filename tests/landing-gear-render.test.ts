import * as THREE from "three";
import { expect, test, vi } from "vitest";
import config from "../src/data/rocket.json";
import { landingGear, lunarOutlines, rocketSection } from "../src/render/rocket";
import { MAP_SCALE, PRINT_UNIT, rocketPose, rocketVisualCenterY, stageBottomY } from "../src/render/framing";
import { FlightScene } from "../src/render/scene";
import { createInitialFlightState } from "../src/simulation/flight";
import { EARTH, MOON, moonPosition } from "../src/simulation/physics";

const px = 56 / (rocketVisualCenterY(2) - stageBottomY(2));

let world: THREE.Scene;
vi.mock("three", async original => ({
  ...await original<typeof import("three")>(),
  WebGLRenderer: class {
    domElement = { clientWidth: 1280, clientHeight: 720 };
    setClearColor() {}
    setRenderTarget() {}
    setSize() {}
    setPixelRatio() {}
    compile() {}
    render(scene: THREE.Scene) { world = scene; }
    dispose() {}
  }
}));

test("三级在近地也能手动开合，切图和暂停不改变收放进度，退出三级不留脚垫", () => {
  vi.stubGlobal("devicePixelRatio", 1);
  const view = new FlightScene({} as HTMLCanvasElement, config);
  const state = { ...createInitialFlightState(config), currentStage: 2, gear: "open" as const,
    gearFrom: 0, gearStart: 0, altitude: 180000, position: { x: 0, y: EARTH.radius + 180000 } };
  try {
    view.update({ state }, 0);
    const legs = world.getObjectByName("着陆腿") as ReturnType<typeof landingGear>;
    expect(legs.visible).toBe(false);
    const halfway = { ...state, elapsed: .575 };
    view.update({ state: halfway }, .1);
    const mid = legs.footprint;
    expect(mid).toBeGreaterThan(30);
    expect(mid).toBeLessThan(62);
    view.toggleMapMode();
    view.update({ state: halfway }, 42);
    expect(legs.visible).toBe(false);
    view.toggleMapMode();
    view.update({ state: halfway }, 43);
    expect(legs.visible).toBe(true);
    expect(legs.footprint).toBe(mid);
    view.update({ state: { ...state, elapsed: 2 } }, 43);
    expect(legs.footprint).toBeCloseTo(64);
    view.update({ state: { ...state, gear: "closed", elapsed: 2 } }, 43);
    expect(legs.visible).toBe(false);
    view.update({ state: { ...state, currentStage: 1, elapsed: 2 } }, 43);
    expect(legs.visible).toBe(false);
  } finally {
    view.dispose();
    vi.unstubAllGlobals();
  }
});

test("支杆绕同一转轴展开，杆宽和足垫宽度不被缩扁，同一比例不再上传顶点", () => {
  const gear = landingGear();
  const points = gear.geometry.getAttribute("position") as THREE.BufferAttribute;
  const point = (i: number) => new THREE.Vector3().fromBufferAttribute(points, i);
  const hinge = () => point(0).lerp(point(3), .5);
  const anchor = hinge();
  const angles: number[] = [];
  try {
    let previous = 0;
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      gear.setExtension(t);
      expect(gear.geometry.getAttribute("position")).toBe(points);
      const revision = points.version;
      gear.setExtension(t);
      expect(points.version).toBe(revision);
      expect(hinge().distanceTo(anchor)).toBeLessThan(1e-6);
      const arm = point(0).distanceTo(point(3)) * px;
      expect(arm).toBeGreaterThan(3);
      expect(arm).toBeLessThan(4);
      expect(point(8).distanceTo(point(9)) * px).toBeCloseTo(.44 * px, 4);
      const foot = point(1).lerp(point(2), .5).sub(anchor);
      angles.push(Math.atan2(Math.abs(foot.x), -foot.y));
      const box = new THREE.Box3().setFromObject(gear);
      expect(box.min.y).toBeGreaterThanOrEqual(-1e-6);
      expect(box.max.x).toBeGreaterThanOrEqual(previous);
      expect(box.min.x).toBeCloseTo(-box.max.x, 6);
      if (t === 0) expect(box.max.x).toBeLessThan(19 * PRINT_UNIT);
      if (t === 1) expect(box.min.y).toBeCloseTo(0, 6);
      previous = box.max.x;
    }
    expect(Math.max(...angles) - Math.min(...angles)).toBeGreaterThan(.6);
  } finally {
    gear.geometry.dispose();
    gear.material.dispose();
  }
});

test("不同收放位置和倾角下，仅可见轮廓的最低点接触月面，收起后不被旧脚垫顶高", () => {
  const gear = landingGear();
  const sections = config.stages.map(rocketSection);
  const hull = lunarOutlines(sections)[2]!;
  const center = moonPosition(0);
  const moon = { x: center.x * MAP_SCALE, y: center.y * MAP_SCALE };
  const initial = createInitialFlightState(config);
  const half = rocketVisualCenterY(2) - stageBottomY(2);
  try {
    for (const heading of [.3, -2.7, Math.PI / 2]) {
      const x = Math.cos(heading), y = Math.sin(heading);
      const position = { x: center.x + MOON.radius*x, y: center.y + MOON.radius*y };
      const anchor = { x: position.x * MAP_SCALE, y: position.y * MAP_SCALE };
      for (const tilt of [0, .1, -.54, .95, 1.68, -2.45, Math.PI]) {
        const state = { ...initial, currentStage: 2, landed: true, angle: heading + tilt,
          position, altitude: Math.hypot(position.x, position.y) - EARTH.radius };
        for (const t of [1, .6, .25, 0]) {
          gear.setExtension(t);
          const points = gear.geometry.getAttribute("position");
          const pose = rocketPose(state, anchor, moon, 720, hull, t > 0 ? points.array : undefined);
          const low = (lateral: number, axial: number) =>
            (pose.x - anchor.x) * x + (pose.y - anchor.y) * y +
            pose.scale * (lateral * Math.sin(tilt) + axial * Math.cos(tilt));
          let bottom = Math.min(...hull.map(p => low(p.x, p.y)));
          if (t > 0) for (let i = 0; i < points.count; i++) {
            bottom = Math.min(bottom, low(points.getX(i), points.getY(i) - half));
          }
          expect(Math.abs(bottom / pose.scale) * px).toBeLessThan(.001);
        }
      }
    }
  } finally {
    for (const mesh of [...sections, gear]) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  }
});

test("月面最后几米两侧支杆分别伸长，脚垫落在原接触面上，箭体保持原位和真实倾角", () => {
  vi.stubGlobal("devicePixelRatio", 1);
  const view = new FlightScene({} as HTMLCanvasElement, config);
  const rest = landingGear();
  const initial = createInitialFlightState(config, "continuous");
  const center = moonPosition(0, "continuous");
  const moon = { x: center.x * MAP_SCALE, y: center.y * MAP_SCALE };
  view.zoomBy(1.95);
  try {
    for (const [heading, degrees] of [[.3, 1.8], [-2.7, -1.8], [1.4, 6.5], [.6, -6.5]] as const) {
      const tilt = degrees * Math.PI / 180;
      const x = Math.cos(heading), y = Math.sin(heading);
      let spread = Infinity;
      for (const height of [12, 6, 4, 2, 0]) {
        const position = { x: center.x + (MOON.radius + height)*x, y: center.y + (MOON.radius + height)*y };
        const anchor = { x: position.x * MAP_SCALE, y: position.y * MAP_SCALE };
        const state = { ...initial, position, angle: heading + tilt - 2*Math.PI, currentStage: 2,
          landed: height === 0, altitude: Math.hypot(position.x, position.y) - EARTH.radius };
        view.update({ state }, 0);
        const legs = world.getObjectByName("着陆腿") as ReturnType<typeof landingGear>;
        const normal = rocketPose(state, anchor, moon, 720, [], rest.points.array);
        const positionError = Math.hypot(legs.parent!.position.x - normal.originX, legs.parent!.position.y - normal.originY);
        expect(positionError * 720 * 1.95 / normal.viewHeight).toBeLessThan(.001);
        expect(legs.parent!.rotation.z).toBeCloseTo(state.angle - Math.PI / 2, 9);
        const contact = [10, 11, 26, 27].map(i => {
          const p = legs.localToWorld(new THREE.Vector3().fromBufferAttribute(legs.points, i));
          const u = (p.x - anchor.x) * 720 / normal.viewHeight;
          const v = (p.y - anchor.y) * 720 / normal.viewHeight;
          if (!height) expect(Math.abs(u*y - v*x)).toBeLessThan(legs.footprint);
          return u*x + v*y;
        });
        const gap = Math.max(...contact) - Math.min(...contact);
        expect(gap).toBeLessThan(spread);
        spread = gap;
        if (!height) expect(Math.max(...contact.map(Math.abs)) * 1.95).toBeLessThan(.001);
        const revision = legs.points.version;
        view.update({ state }, 1);
        expect(legs.points.version).toBe(revision);
      }
    }
    for (const degrees of [-180, -37, -8.1, 8.1, 29, 90]) {
      const position = { x: center.x, y: center.y + MOON.radius };
      const state = { ...initial, position, angle: Math.PI/2 + degrees*Math.PI/180, currentStage: 2,
        landed: true, altitude: Math.hypot(position.x, position.y) - EARTH.radius };
      view.update({ state }, 0);
      const legs = world.getObjectByName("着陆腿") as ReturnType<typeof landingGear>;
      expect(legs.points.array).toEqual(rest.points.array);
    }
  } finally {
    rest.geometry.dispose();
    rest.material.dispose();
    view.dispose();
    vi.unstubAllGlobals();
  }
});

test("两只脚垫沿用支杆金色和横撑朱砂色，脚底在夜空和月面都可辨", () => {
  const gear = landingGear();
  try {
    const colors = gear.geometry.getAttribute("color");
    const color = (index: number) => new THREE.Color().fromBufferAttribute(colors, index).getHex();
    for (const side of [0, 16]) {
      expect(color(side + 8)).toBe(color(side + 4));
      expect(color(side + 12)).toBe(color(side));
    }
  } finally {
    gear.geometry.dispose();
    gear.material.dispose();
  }
});

test("画面上的立体支腿与接地计算共用端点，第三条腿落在箭体背后", () => {
  const gear = landingGear();
  const struts = gear.children[0] as THREE.InstancedMesh;
  const matrix = new THREE.Matrix4(), end = new THREE.Vector3();
  try {
    for (const t of [.33, .7, 1]) {
      gear.setExtension(t);
      const points = gear.geometry.getAttribute("position");
      for (let leg = 0; leg < 2; leg++) for (let part = 0; part < 2; part++) {
        struts.getMatrixAt(4*leg + part, matrix);
        const k = 4*(4*leg + part);
        const ends = [[0, 3], [1, 2]].map(([a, b]) => [(points.getX(k+a!)+points.getX(k+b!))/2, (points.getY(k+a!)+points.getY(k+b!))/2]);
        for (const [i, y] of [[0, -.5], [1, .5]] as const) {
          end.set(0, y, 0).applyMatrix4(matrix);
          expect(end.x).toBeCloseTo(ends[i]![0]!, 5);
          expect(end.y).toBeCloseTo(ends[i]![1]!, 5);
          expect(end.z).toBeCloseTo(0, 6);
        }
      }
      struts.getMatrixAt(8, matrix);
      expect(end.set(0, .5, 0).applyMatrix4(matrix).z).toBeLessThan(0);
    }
  } finally {
    struts.geometry.dispose();
    (struts.material as THREE.Material).dispose();
    gear.geometry.dispose();
    gear.material.dispose();
  }
});
