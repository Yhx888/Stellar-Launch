import * as THREE from "three";
import { expect, test } from "vitest";
import { EARTH_RADIUS } from "../src/render/framing";
import { planet, RidgeProfile, terrainScales } from "../src/render/planet";

const circle = 2 * Math.PI;

// 用片元读取的同一组折线顶点，比较不同取景下同一段真实经度的高度。
function profile(center: number, extent: number) {
  const field = new RidgeProfile();
  const scales = terrainScales(extent);
  field.update(center, extent, scales);
  return (longitude: number, layer: number) => {
    const theta = Math.atan2(Math.sin(longitude - center), Math.cos(longitude - center));
    const index = field.offset.getComponent(layer) + theta * scales.x * 32 / circle;
    const start = Math.floor(index) * 3 + layer;
    const h = THREE.MathUtils.lerp(field.knots[start]!, field.knots[start + 3]!, index % 1);
    return (h - .5) * extent;
  };
}

test("经度跨过正负 π 及取景框滑动时，三个色层共用原地形", () => {
  for (const span of [.04, .0019, .00035, .000027]) {
    const west = profile(Math.PI - .35 * span, span);
    const east = profile(-Math.PI + .31 * span, span);
    for (let layer = 0; layer < 3; layer++) {
      let error = 0;
      for (let j = -75; j <= 75; j++) {
        const x = Math.PI + j * span / 100;
        error = Math.max(error, Math.abs(west(x,layer) - east(x,layer)) / span);
      }
      expect(error).toBeLessThan(1e-6);
    }
  }
});

test("跨越二倍细分边界不会整片改画，已存在山脊的物理振幅不受镜头影响", () => {
  for (const count of [64, 1024, 16384, 131072]) {
    const span = circle / count;
    const before = profile(.42, span * 1.04);
    const after = profile(.42, span * .96);
    let error = 0;
    for (let j = -50; j <= 50; j++) {
      const x = .42 + j * span / 100;
      for (let layer = 0; layer < 3; layer++) {
        error = Math.max(error, Math.abs(before(x,layer) - after(x,layer)) / span);
      }
    }
    expect(error).toBeLessThan(1e-6);
  }
});

test("下降逐级显出更短的坡段，折点总变化受限，局部放大仍以大轮廓为主", () => {
  const span = circle / 4096;
  const detail = (zoom: number) => {
    let bends = 0, peak = 0;
    for (const center of [0, .2, -.61, 1.3, 2.1, 2.72]) {
      const at = profile(center, span / zoom);
      for (let j = -110; j <= 110; j++) {
        const x = center + j * span / 256;
        const h = at(x, 0), step = span / 256;
        peak = Math.max(peak, Math.abs(h) * zoom / span);
        bends += Math.abs(at(x - step, 0) + at(x + step, 0) - 2 * h) / span;
      }
    }
    expect(peak).toBeGreaterThan(.14);
    expect(peak).toBeLessThan(.5);
    return bends;
  };
  const ratio = detail(2) / detail(1);
  expect(ratio).toBeGreaterThan(1.2);
  expect(ratio).toBeLessThan(2.7);
});

test("天际线比下面两层多出短坡，航程拉远后各层高度连续压低", () => {
  const field = new RidgeProfile();
  const extent = circle / 1024;
  field.update(0, extent, terrainScales(extent));
  const variation = [0, 1, 2].map(layer => {
    let total = 0;
    for (let i = layer + 3; i < field.knots.length; i += 3) {
      total += Math.abs(field.knots[i]! - field.knots[i-3]!);
    }
    return total;
  });
  expect(variation[0]!).toBeGreaterThan(1.35 * (variation[1]! + variation[2]!) / 2);
  let previous = 1.2;
  for (let angle = .0003; angle < .13; angle *= 1.04) {
    field.update(0, angle, terrainScales(angle));
    const relief = field.depth / angle;
    expect(relief).toBeLessThan(previous);
    expect(previous - relief).toBeLessThan(.12);
    previous = relief;
  }
  expect(previous).toBeLessThan(.5);
});

test("发射港退场后才显出远山，山脊和地表复用同一份分形采样", () => {
  const earth = planet(EARTH_RADIUS, false);
  const ridge = earth.children[0] as THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  const camera = new THREE.OrthographicCamera();
  const uniforms = earth.material.uniforms;
  const draw = (opacity: number) => {
    camera.position.y = EARTH_RADIUS * 1.0001;
    camera.top = camera.right = EARTH_RADIUS * .00025;
    uniforms.extent!.value = .0005;
    uniforms.opacity!.value = opacity;
    earth.onBeforeRender(THREE.WebGLRenderer.prototype, new THREE.Scene(), camera,
      earth.geometry, earth.material, new THREE.Group());
  };
  try {
    draw(.6);
    expect(ridge.geometry.drawRange.count).toBe(0);
    draw(1);
    expect(ridge.geometry.drawRange.count).toBe(6);
    const relief = uniforms.relief!.value;
    const knots = uniforms.knots!.value as Float32Array;
    expect(ridge.material.uniforms.knots!.value).toBe(knots);
    expect(knots.every(x => x > 0 && x < 1)).toBe(true);
    draw(.96);
    expect(uniforms.knots!.value).toBe(knots);
    // 港口和山景交替时只变透明度，不把整片山脊从海平面向上拉伸。
    expect(uniforms.relief!.value).toBe(relief);
  } finally {
    earth.geometry.dispose();
    earth.material.dispose();
    ridge.geometry.dispose();
    ridge.material.dispose();
  }
});
