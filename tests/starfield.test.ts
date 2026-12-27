import { readFileSync } from "node:fs";
import * as THREE from "three";
import { expect, test } from "vitest";
import { generateStarPositions } from "../src/render/scene";
import { buildStarfield } from "../src/render/starfield";

function sky() {
  const scene = new THREE.Scene();
  const motion = { matches: false };
  const draw = buildStarfield(scene, generateStarPositions(), motion);
  const flight = scene.getObjectByName("飞行星空") as THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  const chart = scene.getObjectByName("地图星空") as THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  return { draw, motion, flight, chart, uniforms: flight.material.uniforms };
}

test("星点随显示秒漂移，暂停重绘和减少动画均保留原位，恢复不补算时间", () => {
  const { draw, motion, uniforms } = sky();
  const frame = (elapsed: number) => {
    draw(1280, 720, 1, elapsed, 0, false, false);
    return uniforms.time!.value;
  };
  expect(frame(0)).toBe(0);
  expect(frame(1.2)).toBeCloseTo(1.2);
  expect(frame(1.2)).toBeCloseTo(1.2);
  motion.matches = true;
  expect(frame(2)).toBeCloseTo(1.2);
  expect(frame(72)).toBeCloseTo(1.2);
  motion.matches = false;
  expect(frame(72.1)).toBeCloseTo(1.3);
});

test("首页与白昼不叠星，深空只画一次，地图保留暗淡的地心星群", () => {
  const { draw, flight, chart, uniforms } = sky();
  draw(1280, 720, 1, 0, 0, false, true);
  expect(flight.visible || chart.visible).toBe(false);
  draw(1280, 720, 1, 0, 1, false, false);
  expect(flight.visible || chart.visible).toBe(false);
  draw(1280, 720, 1, 1, .75, false, false);
  expect(uniforms.opacity!.value).toBeCloseTo(.25);
  expect(flight.visible && !chart.visible).toBe(true);
  draw(1280, 720, 1, 2, 0, false, false);
  expect(uniforms.opacity!.value).toBe(1);
  const time = uniforms.time!.value;
  draw(1280, 720, 1, 3, 0, true, false);
  draw(1280, 720, 1, 8, 0, true, false);
  expect(uniforms.time!.value).toBe(time);
  expect(chart.visible && !flight.visible).toBe(true);
  expect(chart.material.opacity).toBeLessThanOrEqual(.3);
  expect(chart.geometry.getAttribute("position").count).toBeGreaterThanOrEqual(2000);
  draw(1280, 720, 1, 8.1, 0, false, false);
  expect(uniforms.time!.value).toBeCloseTo(time + .1);
  expect(flight.material.depthWrite).toBe(false);
  expect(flight.renderOrder).toBeLessThan(-5);
  expect(flight.frustumCulled).toBe(false);
});

test("暗星多且慢，亮星少且快，星点起伏错峰，缩放时复用同一批顶点", () => {
  const { draw, flight, uniforms } = sky();
  const positions = flight.geometry.getAttribute("position");
  const drift = flight.geometry.getAttribute("drift");
  expect(positions.count).toBe(drift.count);
  expect(positions.array).toEqual(sky().flight.geometry.getAttribute("position").array);
  let far = 0, near = 0;
  const phases = new Set<number>();
  for (let i = 0; i < drift.count; i++) {
    const speed = Math.hypot(drift.getX(i), drift.getY(i));
    if (speed < 1.5) far++;
    else near++;
    expect(speed).toBeGreaterThan(.45);
    expect(speed).toBeLessThan(4);
    expect(drift.getZ(i)).toBeLessThan(.85);
    phases.add(drift.getW(i));
  }
  expect(far).toBeGreaterThan(near * 2);
  expect(near).toBeGreaterThan(12);
  expect(phases.size).toBeGreaterThan(20);
  for (const [w,h,dpr] of [[1024,768,1],[1280,720,1.25],[1440,900,2]] as const) {
    draw(w,h,dpr,10,0,false,false);
    expect(uniforms.viewport!.value.toArray()).toEqual([w,h,dpr]);
    expect(flight.geometry.getAttribute("position")).toBe(positions);
    expect(flight.geometry.getAttribute("drift")).toBe(drift);
  }
});

test("静态底色不再叠加另一张星图", () => {
  const background = readFileSync("src/render/sky.svg", "utf8");
  expect(background).toContain('fill="url(#ink)"');
  expect(background).not.toMatch(/<circle|<use|<animate/);
});
