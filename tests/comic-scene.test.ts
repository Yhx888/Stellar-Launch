import * as THREE from "three";
import { expect, test, vi } from "vitest";
import { buildClouds, buildPlume } from "../src/render/clouds";
import { ComicStage, type Backdrop } from "../src/render/comic";
import { EARTH_RADIUS, PRINT_UNIT, ROCKET_VIEW_HEIGHT } from "../src/render/framing";
import { buildLaunchSite, DECK, flatShadow, PIER_HEIGHT } from "../src/render/launchSite";
import { buildMoonSite } from "../src/render/moonSite";
import { LIGHT, SOLID_LAYER } from "../src/render/toon";

const backdrop = (patch: Partial<Backdrop>): Backdrop => ({
  width: 1280, height: 720, ratio: 1, range: ROCKET_VIEW_HEIGHT, center: new THREE.Vector2(0, EARTH_RADIUS + 1), roll: 0,
  up: new THREE.Vector2(0, 1), ground: 1, radius: EARTH_RADIUS, lunar: false, longitude: 0,
  sky: 1, local: 1, map: false, elapsed: 0, companion: 1, companionRadius: .2,
  wind: new THREE.Vector3(0, 1, 0), travelled: 0, ...patch
});
const renderer = () => ({ setRenderTarget: vi.fn(), setClearColor: vi.fn(), render: vi.fn() });

test("透视镜头在飞行平面内与正交镜头逐点重合，轨迹和箭体不会错位", () => {
  const stage = new ComicStage();
  const flat = new THREE.OrthographicCamera();
  const matrix = new THREE.Matrix4(), out = new THREE.Vector4();
  for (const [width, height] of [[1024, 768], [1280, 720], [1440, 900]] as const) {
    for (const roll of [0, .876, -2.4]) for (const range of [ROCKET_VIEW_HEIGHT, 3*ROCKET_VIEW_HEIGHT]) {
      const center = new THREE.Vector2(400*Math.sin(-roll), 400*Math.cos(roll));
      stage.render(renderer() as unknown as THREE.WebGLRenderer, new THREE.Scene(), backdrop({
        width, height, range, center, roll, up: new THREE.Vector2(Math.sin(-roll + .1), Math.cos(-roll + .1))
      }));
      flat.top = range/2; flat.bottom = -range/2;
      flat.right = range*width/height/2; flat.left = -flat.right;
      flat.near = -500; flat.far = 500;
      flat.position.set(center.x, center.y, 100);
      flat.rotation.z = roll;
      flat.updateProjectionMatrix();
      flat.updateMatrixWorld();
      matrix.copy(stage.camera.matrix).invert().premultiply(stage.camera.projectionMatrix);
      for (const [a, b] of [[0, 0], [.48, .47], [-.49, .3], [.2, -.5]] as const) {
        const point = new THREE.Vector3(center.x + a*range, center.y + b*range, 0);
        out.set(point.x, point.y, 0, 1).applyMatrix4(matrix);
        const flatPoint = point.clone().project(flat);
        expect(Math.abs(out.x/out.w - flatPoint.x) * width/2).toBeLessThan(.001);
        expect(Math.abs(out.y/out.w - flatPoint.y) * height/2).toBeLessThan(.001);
      }
    }
  }
  stage.dispose();
});

test("地图和整颗天体的远景不画立体场景，近景先画实体再压墨线", () => {
  const stage = new ComicStage(), scene = new THREE.Scene();
  for (const [patch, passes] of [[{}, 2], [{ map: true, local: 0 }, 1], [{ local: 0 }, 1]] as const) {
    const gl = renderer();
    stage.render(gl as unknown as THREE.WebGLRenderer, scene, backdrop(patch));
    expect(gl.render).toHaveBeenCalledTimes(passes);
    expect(gl.render.mock.calls.at(-1)![0]).toBe(stage.scene);
    if (passes === 2) expect(gl.setRenderTarget).toHaveBeenLastCalledWith(null);
  }
  stage.dispose();
});

test("建筑立在台面以上并给火箭留出净空，离架时检修臂退开，蒸汽升空后散去", () => {
  const site = new THREE.Group(), materials: THREE.Material[] = [];
  const update = buildLaunchSite(site, materials);
  const part = (name: string) => site.getObjectByName(name) as THREE.Mesh;
  const town = part("港口建筑").geometry.getAttribute("position");
  for (let i = 0; i < town.count; i++) {
    const x = town.getX(i), y = town.getY(i), z = town.getZ(i);
    expect(y).toBeGreaterThan(-.1);
    expect(x).toBeGreaterThan(DECK.left - .01);
    expect(x).toBeLessThan(DECK.right + .01);
    // 尾翼半径以内只允许低矮的支座，箭身两侧不能被塔架挤占。
    if (y > .6 && y < 8) expect(Math.hypot(x, z)).toBeGreaterThan(39*PRINT_UNIT);
  }
  const pier = new THREE.Box3().setFromBufferAttribute(part("海上发射港").geometry.getAttribute("position") as THREE.BufferAttribute);
  expect(pier.min.y).toBeLessThan(-PIER_HEIGHT);
  const arms = part("检修臂"), steam = part("导流蒸汽") as THREE.InstancedMesh;
  update(0, false);
  expect(arms.position.x).toBe(0);
  expect(steam.visible).toBe(false);
  update(15, true);
  expect(arms.position.x).toBeGreaterThan(.7);
  expect(steam.visible).toBe(true);
  update(1000, true);
  expect(steam.visible || arms.visible).toBe(false);
  update(0, false);
  expect(arms.visible).toBe(true);
  expect(arms.position.x).toBe(0);
  site.traverse(node => { if (node instanceof THREE.Mesh) { expect(node.layers.isEnabled(SOLID_LAYER)).toBe(true); node.geometry.dispose(); } });
  materials.forEach(material => material.dispose());
});

test("投影沿日光落在地面上", () => {
  const shadow = flatShadow(LIGHT, .02);
  const top = new THREE.Vector3(1, 7, -2), foot = top.clone().applyMatrix4(shadow);
  expect(foot.y).toBeCloseTo(.02);
  expect(top.clone().sub(foot).normalize().dot(LIGHT)).toBeGreaterThan(.999);
});

test("云随镜头循环而不跳动，尾烟只随真实飞行增加，暂停不变，重发清空", () => {
  const clouds = buildClouds(), matrix = new THREE.Matrix4();
  const mesh = clouds.group.children[0] as THREE.InstancedMesh;
  const spots = (x: number) => {
    clouds.update(x, 500, 1);
    return Array.from({ length: mesh.count }, (_, i) => { mesh.getMatrixAt(i, matrix); return matrix.elements[12]!; });
  };
  const a = spots(0), b = spots(5);
  // 世界位置要么不动，要么在画面外整段绕回。
  a.forEach((x, i) => { if (Math.abs(x - b[i]!) > .001) expect(Math.abs(Math.abs(x - b[i]!) - 1500)).toBeLessThan(.01); });
  clouds.update(0, 20_000, 1);
  expect(clouds.group.visible).toBe(false);

  const plume = buildPlume();
  for (let i = 0; i < 2000; i++) plume.update(0, i*.6, i/60, true, 100 + i, 1);
  const { count } = plume.mesh;
  expect(count).toBeGreaterThan(40);
  expect(count).toBeLessThanOrEqual(plume.mesh.instanceMatrix.count);
  const frame = plume.mesh.instanceMatrix.array.slice();
  plume.update(0, 1999*.6, 1999/60, true, 2099, 1);
  expect(plume.mesh.instanceMatrix.array).toEqual(frame);
  plume.update(0, 0, 0, false, 0, 1);
  expect(plume.mesh.visible).toBe(false);
});

test("月面岩石避开着陆点，横移时按弧长掠过并循环", () => {
  const { group, update } = buildMoonSite();
  update(0, 0, 1);
  const tile = group.children[1] as THREE.Mesh, points = tile.geometry.getAttribute("position");
  for (let i = 0; i < points.count; i++) {
    const x = points.getX(i), y = points.getY(i), z = points.getZ(i);
    if (y > .05 && Math.abs(x) < 2) expect(Math.abs(z)).toBeGreaterThan(2);
  }
  const start = tile.position.x;
  update(3, 0, 1);
  expect(tile.position.x).toBeCloseTo(start - 3);
  update(0, 20_000, 1);
  expect(group.visible).toBe(false);
});
