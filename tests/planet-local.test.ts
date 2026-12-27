import * as THREE from "three";
import { expect, onTestFinished, test } from "vitest";
import { MAP_SCALE } from "../src/render/framing";
import { planet } from "../src/render/planet";
import { EARTH, MOON } from "../src/simulation/physics";

const sizes = [[1024, 768], [1280, 720], [1440, 900]] as const;

function surface(lunar: boolean) {
  const radius = (lunar ? MOON : EARTH).radius;
  let map = false, magnification = 1;
  const disc = planet(radius * MAP_SCALE, lunar, () => map, () => magnification);
  const { uniforms } = disc.material;
  const camera = new THREE.OrthographicCamera();
  const scene = new THREE.Scene();
  if (lunar) disc.position.set(-137, 145, .45);
  const size = new THREE.Vector2();
  const renderer = { getSize: (out: THREE.Vector2) => out.copy(size) } as THREE.WebGLRenderer;
  const draw = (width: number, height: number, metres: number, angle: number, gap: number, global = false) => {
    map = global;
    size.set(width, height);
    const x = Math.sin(angle), y = Math.cos(angle);
    const distance = (radius + gap + (lunar ? 14.625 : 0)) * MAP_SCALE;
    camera.position.set(disc.position.x + x*distance, disc.position.y + y*distance, 150);
    camera.top = metres * MAP_SCALE / 2;
    camera.right = camera.top * width / height;
    camera.rotation.z = -angle;
    uniforms.extent!.value = metres / radius;
    uniforms.lander!.value.set(x * (1 + gap/radius), y * (1 + gap/radius));
    magnification = 29.25 * height / (112 * metres);
    disc.onBeforeRender(renderer, scene, camera, disc.geometry, disc.material, new THREE.Group());
  };
  onTestFinished(() => disc.traverse(part => {
    if (part instanceof THREE.Mesh) {
      part.geometry.dispose();
      part.material.dispose();
    }
  }));
  return { radius, disc, draw, uniforms };
}

test.each([false, true])("米制镜头的地平弧保持物理曲率，单精度顶点与弦中点误差小于百分之一像素，月球 %s", lunar => {
  const { radius, disc, draw, uniforms } = surface(lunar);
  let worst = 0;
  for (const [width, height] of sizes) for (const metres of [320/3, 130, 320, 1600, 30_000]) {
    for (const angle of [0, .66, -2.19, Math.PI]) {
      const gap = metres * .16 + .013;
      draw(width, height, metres, angle, gap);
      const count = disc.geometry.drawRange.count / 3;
      expect(count).toBeGreaterThan(0);
      expect(count).toBeLessThanOrEqual(256);
      const arc = disc.geometry.getAttribute("horizon");
      // Three 在 onBeforeRender 之前上传顶点。按实际着色器的静态扇面和本帧视野验算，避免缩放慢一帧。
      const span = Math.fround(uniforms.span!.value);
      const xAt = (i: number) => Math.fround(arc.getX(i) * span);
      const yAt = (i: number) => {
        const x2 = Math.fround(xAt(i) ** 2);
        return Math.fround(arc.getY(i) * span - x2 / Math.fround(1 + Math.sqrt(Math.fround(1 - x2))));
      };
      const above = Math.fround(uniforms.cameraHeight!.value);
      const centerHeight = gap + (lunar ? 14.625 : 0);
      const corner = Math.hypot(width / height, 1) * metres / 2;
      expect(xAt(1) * radius).toBeGreaterThan(corner);
      expect(xAt(count + 1) * radius).toBeLessThan(-corner);
      expect(yAt(0) * radius).toBeLessThan(-corner);
      for (let i = 1; i <= count; i++) {
        for (const t of [0, .5, 1]) {
          const x = THREE.MathUtils.lerp(xAt(i), xAt(i+1), t) * radius;
          const y = THREE.MathUtils.lerp(yAt(i), yAt(i+1), t);
          const projected = Math.fround(y - above) * radius;
          const expected = Math.sqrt(radius*radius - x*x) - radius - centerHeight;
          worst = Math.max(worst, Math.abs(projected - expected) * height / metres);
        }
      }
    }
  }
  expect(worst).toBeLessThan(.01);
});

test.each([false,true])("模拟视角放大到接触点，任意经度的轨迹端点与天体边缘重合，月球 %s", lunar => {
  const { draw, uniforms, disc, radius } = surface(lunar);
  const count = disc.geometry.index!.count / 3;
  for (const [width, height] of sizes) for (const metres of [320, 400, 1600, 12_000]) {
    // 选在原圆盘一条边的正中间。普通圆盘投影在这里有最大的弦高误差。
    draw(width, height, metres, Math.PI * 181 / count, 0, true);
    const angle = uniforms.localArc!.value
      ? 2 * uniforms.span!.value / (disc.geometry.drawRange.count / 3) : Math.PI / count;
    const error = radius * (1 - Math.cos(angle)) * height / metres;
    expect(error).toBeLessThan(.01);
    expect(uniforms.localInk!.value).toBe(0);
    expect(uniforms.footprint!.value).toBe(0);
    expect(uniforms.relief!.value).toBe(0);
  }
});

test("月面阴影分辨厘米级高度，两只脚垫与山脊留白均随真实尺度变化", () => {
  const { draw, uniforms } = surface(true);
  for (const [width, height] of sizes) for (const metres of [320/3, 130, 320, 640]) {
    for (const gap of [0, .01, .1, .5]) {
      draw(width, height, metres, 2.7, gap);
      const shadow = uniforms.contact!.value as THREE.Vector2;
      expect(Math.abs(shadow.x * height)).toBeLessThan(.001);
      expect(Math.fround(shadow.y) * metres).toBeCloseTo(gap, 6);
      const halfWidth = uniforms.footprint!.value * metres;
      expect(halfWidth).toBeGreaterThan(15.1);
      expect(halfWidth).toBeLessThan(18);
      expect(uniforms.axis!.value.z).toBe(0);
    }
    draw(width, height, metres, 2.7, metres * .3);
    expect(uniforms.axis!.value.z).toBe(1);
  }
});

test.each([false, true])("放大局部时地貌与脚下经度一起锁定，缩回全图恢复原圆盘且不重建几何，月球 %s", lunar => {
  const { disc, draw, uniforms } = surface(lunar);
  draw(1280, 720, 320, Math.PI, 0);
  const arc = disc.geometry.getAttribute("horizon");
  const knots = uniforms.knots!.value.slice();
  const depth = uniforms.ridgeDepth!.value;
  draw(1280, 720, 320/3, -Math.PI, 0);
  expect(uniforms.knots!.value).toEqual(knots);
  expect(uniforms.ridgeDepth!.value).toBeCloseTo(depth, 12);
  for (const map of [false, true]) {
    draw(1280, 720, 20_000_000, .5, 0, map);
    expect(uniforms.localArc!.value).toBe(false);
    expect(disc.geometry.drawRange.count).toBeGreaterThanOrEqual(disc.geometry.index!.count);
    expect(uniforms.relief!.value).toBe(0);
    expect(uniforms.footprint!.value).toBe(0);
  }
  draw(1280, 720, 320, .5, 0);
  expect(disc.geometry.getAttribute("horizon")).toBe(arc);
  expect(uniforms.ridgeDepth!.value).toBeCloseTo(depth, 12);
});
