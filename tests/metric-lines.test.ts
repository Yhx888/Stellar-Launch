import * as THREE from "three";
import { expect, onTestFinished, test } from "vitest";
import { MAP_SCALE } from "../src/render/framing";
import { OrbitLine, TrailGeometry, TrailLine } from "../src/render/lines";
import { EARTH, MOON, moonPosition, moonVelocity } from "../src/simulation/physics";
import type { Motion } from "../src/simulation/types";

const range = 320 * MAP_SCALE;
const pixels = 900 / (130 * MAP_SCALE);

function loop(lunar: boolean) {
  const body = lunar ? MOON : EARTH;
  const radius = body.radius + 150_000;
  const rate = Math.sqrt(body.mu / radius ** 3);
  function sample(elapsed: number): Motion {
    const m = moonPosition(elapsed, "continuous"), v = moonVelocity(elapsed, "continuous");
    const x = Math.sin(elapsed * rate) * radius, y = Math.cos(elapsed * rate) * radius;
    return {
      elapsed, gravityModel: "continuous",
      position: { x: x + (lunar ? m.x : 0), y: y + (lunar ? m.y : 0) },
      velocity: { x: y * rate + (lunar ? v.x : 0), y: -x * rate + (lunar ? v.y : 0) }
    };
  }
  const geometry = new TrailGeometry(2048);
  onTestFinished(() => geometry.dispose());
  const offset = new THREE.Vector2();
  const positions = geometry.getAttribute("position"), order = geometry.getIndex()!;
  function draw(t: number, visible = true) {
    const m = moonPosition(t, "continuous");
    geometry.track(sample(t), { x: m.x * MAP_SCALE, y: m.y * MAP_SCALE }, Number(lunar), range, visible, offset);
  }
  function error(t: number, now: number, from: number, to: number) {
    const p = sample(t).position, m = moonPosition(t, "continuous"), n = moonPosition(now, "continuous");
    const target = new THREE.Vector3(
      (p.x + (lunar ? n.x - m.x : 0)) * MAP_SCALE - offset.x,
      (p.y + (lunar ? n.y - m.y : 0)) * MAP_SCALE - offset.y, -.5
    );
    const segment = new THREE.Line3(), nearest = new THREE.Vector3();
    let distance = Infinity;
    for (let i = from; i < to; i++) {
      segment.start.copy(segment.end);
      segment.end.fromBufferAttribute(positions, order.getX(geometry.drawRange.start + i));
      if (i !== from) distance = Math.min(distance, segment.closestPointToPoint(target, true, nearest).distanceTo(target));
    }
    return distance * pixels;
  }
  return { geometry, draw, error, positions, order, period: 2 * Math.PI / rate, speed: rate * radius };
}

test.each([false, true])("130 米近景以 64 倍速改变刷新间隔时，历史线从真实来向接入火箭，随月 %s", lunar => {
  const { geometry, draw, error, speed } = loop(lunar);
  let t = 0, worst = 0;
  draw(0);
  for (const hz of [60, 30, 144, 120, 60, 42, 30]) {
    t += 64 / hz;
    draw(t);
    worst = Math.max(worst, error(t - 90 / speed, t, 0, geometry.drawRange.count));
  }
  expect(worst).toBeLessThan(.01);
});

test("黄色历史线按实际索引顺序上传每一段，复用抗锯齿材质且与重合的预报分层", () => {
  const line = new TrailLine(9);
  const { source, material, geometry } = line;
  onTestFinished(() => { source.dispose(); geometry.dispose(); material.dispose(); });
  const start = geometry.getAttribute("instanceStart") as THREE.InterleavedBufferAttribute;
  const end = geometry.getAttribute("instanceEnd");
  expect(material.linewidth).toBeGreaterThanOrEqual(1.4);
  expect(material.opacity).toBeGreaterThanOrEqual(.82);
  expect(material.fragmentShader).toContain("smoothstep");
  expect(line.renderOrder).toBeGreaterThan(0);
  expect(material.depthTest).toBe(true);
  expect(material.depthWrite).toBe(false);
  for (let n = 0; n < 27; n++) {
    source.append(n, -2*n, 0);
    line.sync();
    const count = Math.min(n,8);
    expect(geometry.instanceCount).toBe(count);
    for (let i = 0; i < count; i++) {
      const k = n - count + i;
      expect([start.getX(i),start.getY(i),end.getX(i),end.getY(i)]).toEqual([k,-2*k,k+1,-2*(k+1)]);
    }
    const before = start.data.version;
    line.sync();
    expect(start.data.version).toBe(before);
    expect(geometry.getAttribute("instanceStart")).toBe(start);
  }
  source.reset();
  line.sync();
  expect(geometry.instanceCount).toBe(0);
});

test("同一飞行帧调整镜头不会反复上传航迹或丢失转向处的细分", () => {
  const { geometry, draw, positions, order } = loop(false);
  draw(0);
  draw(1);
  const revision = (positions as THREE.BufferAttribute).version;
  const indexRevision = order.version;
  const range = { ...geometry.drawRange };
  expect(range.count).toBeGreaterThan(2);
  draw(1);
  expect((positions as THREE.BufferAttribute).version).toBe(revision);
  expect(order.version).toBe(indexRevision);
  draw(1, false);
  expect(geometry.drawRange.count).toBe(0);
  draw(1);
  expect(geometry.drawRange).toEqual(range);
});

test("64 倍速绕行一圈后再次穿越旧航迹，视口里的历史弧不会横跳，缓冲容量不变", () => {
  const { geometry, draw, error, positions, order, period, speed } = loop(false);
  const dt = 64 / 60;
  for (let t = 0; t < period; t += dt) draw(t, false);
  const times = [.5, 1.5, 2.5, 42.5, 210.5];
  let worst = 0;
  for (const step of times) {
    const t = period + step * dt;
    draw(t);
    const { count } = geometry.drawRange;
    expect(count).toBeLessThanOrEqual(2048);
    for (const metres of [-85, 0, 85]) {
      worst = Math.max(worst, error(t - period + metres / speed, t, 0, Math.floor(count / 2)));
    }
  }
  expect(worst).toBeLessThan(.01);
  expect(geometry.getAttribute("position")).toBe(positions);
  expect(geometry.getIndex()).toBe(order);
});

test("近景淡化按沿弧飞行距离计算，折返的远段不能和刚离开箭体的近段等亮", () => {
  const line = new OrbitLine(0xaaffee, .9);
  onTestFinished(() => { line.geometry.dispose(); line.material.dispose(); });
  line.project([{ x:0,y:0 }, { x:3,y:4 }, { x:3,y:18 }, { x:3,y:0 }, { x:4,y:0 }]);
  const curve = line.geometry.getAttribute("instanceCurve");
  expect(curve.itemSize).toBe(2);
  for (const [i,distance] of [0,5,19,37].entries()) expect(curve.getY(i)).toBeCloseTo(distance*MAP_SCALE,9);
  expect(line.material.fragmentShader).toContain("returnFade");
  expect(line.geometry.instanceCount).toBe(4);
});

test("放大低轨预报时长弦两端按圆弧切向接入火箭，仍保留原来的全部采样位置", () => {
  const line = new OrbitLine(0xaaffee, .9);
  onTestFinished(() => {
    line.geometry.dispose();
    line.material.dispose();
  });
  const radius = EARTH.radius + 150_000;
  const path = Array.from({ length: 721 }, (_, i) => ({
    x: radius * Math.sin(i * Math.PI / 360), y: radius * Math.cos(i * Math.PI / 360)
  }));
  const camera = new THREE.OrthographicCamera(-.001, .001, .00065, -.00065);
  camera.position.y = radius * MAP_SCALE;
  const points = line.project(path);
  const start = line.geometry.getAttribute("instanceStart"), end = line.geometry.getAttribute("instanceEnd");
  const bends = line.geometry.getAttribute("instanceCurve");
  for (const i of [0, path.length - 2]) {
    const x = end.getX(i) - start.getX(i), y = end.getY(i) - start.getY(i);
    const slope = (i ? -1 : 1) * (bends?.getX(i) ?? 0);
    const angle = Math.atan2(y + x*slope, x - y*slope);
    expect(Math.abs(Math.sin(angle) * 680)).toBeLessThan(.01);
  }
  expect(points).toHaveLength(path.length);
  expect(line.inspectPath(camera, path) * pixels).toBeLessThan(.01);
  expect(line.material.vertexShader).toContain("instanceCurve");
  const version = (bends as THREE.InstancedBufferAttribute).version;
  line.rebase(points[360]!);
  expect((bends as THREE.InstancedBufferAttribute).version).toBe(version);
  line.project([{ x: 0, y: 0 }, { x: 1000, y: 100 }]);
  expect(line.geometry.getAttribute("instanceCurve")).toBe(bends);
  expect(bends.getX(0)).toBe(0);
});
