import * as THREE from "three";
import { expect, test } from "vitest";
import { ROCKET_VIEW_METRES } from "../src/render/framing";
import { buildLaunchSite } from "../src/render/launchSite";
import { PRINT_UNIT } from "../src/render/framing";
import { buildTide } from "../src/render/tide";

function tide(controlsHeight = 0) {
  const scene = new THREE.Scene();
  const draw = buildTide(scene, controlsHeight);
  const sea = scene.getObjectByName("镜海") as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  const stars = scene.getObjectByName("倒影星屑") as THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  return { draw, sea, stars, uniforms: sea.material.uniforms };
}

test("离开发射海域时水面和星屑同步淡出，进近月球时不继承港口透明度", () => {
  const { draw, sea, stars, uniforms } = tide();
  for (const opacity of [1, .63, .1, .0001, 0, .0001, .1, .63, 1]) {
    draw(1280, 720, 1, .77, 43, 2e6, false, false, 112 / 234, opacity);
    for (const layer of [sea, stars]) {
      expect(layer.visible).toBe(opacity > 0);
      expect(layer.material.uniforms.opacity?.value).toBeCloseTo(opacity, 8);
      expect(layer.material.fragmentShader).toMatch(/gl_FragColor\s*=.*\bopacity\b/);
    }
    expect(uniforms.imageOpacity!.value).toBe(.8);
  }
  draw(1280, 720, 1, .65, 12e6, 40, false, false, .12, 0);
  expect(uniforms.opacity!.value).toBe(1);
  expect(uniforms.imageOpacity!.value).toBe(.86);
  expect(sea.visible && stars.visible).toBe(true);
  draw(1280, 720, 1, .65, 12e6, 40, true, false, .12, 1);
  expect(sea.visible || stars.visible).toBe(false);
});

test("港口建筑立在台面以上，火箭与检修臂两侧留空，随港口一起淡出", () => {
  const site = new THREE.Group(), materials: THREE.Material[] = [];
  buildLaunchSite(site, materials);
  const town = site.getObjectByName("港口建筑") as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  const deck = site.getObjectByName("海上发射港") as THREE.Mesh;
  const points = town.geometry.getAttribute("position");
  for (let i = 0; i < points.count; i++) {
    expect(points.getY(i)).toBeGreaterThanOrEqual(0);
    // 箭翼半宽 39 个版画单位，塔架平台不能伸进这个范围。
    expect(Math.abs(points.getX(i)) / PRINT_UNIT).toBeGreaterThan(45);
  }
  expect(town.renderOrder).toBeLessThan(deck.renderOrder);
  expect(materials).toContain(town.material);
});

test("桥影和蒸汽同时遵循港口淡出及各自的高度衰减，重复绘制不叠乘", () => {
  const site = new THREE.Group(), materials: THREE.Material[] = [];
  const draw = buildLaunchSite(site, materials);
  const mirror = site.getObjectByName("拱桥倒影") as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  const steam = site.getObjectByName("导流蒸汽") as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  for (const h of [18, 220, 405]) {
    for (const opacity of [1, .52, .001, 0, 1]) {
      for (const material of materials) material.opacity = opacity;
      draw(h, true);
      draw(h, true);
      expect(mirror.material.opacity).toBeCloseTo(opacity * (1 - THREE.MathUtils.smoothstep(h, 32, 780)), 9);
      expect(steam.material.opacity).toBeCloseTo(opacity * (1 - THREE.MathUtils.smoothstep(h, 36, 620)), 9);
      expect(steam.visible).toBe(opacity > 0);
    }
  }
});

test.each([[1024, 768], [1280, 720], [1440, 900]])("待发 %i×%i 连续变焦时月影始终留在可见水带内", (width, height) => {
  const { draw, uniforms } = tide();
  let previousY = Infinity;
  for (let i = 45; i <= 300; i++) {
    const zoom = i / 100;
    const unit = 112 / 234 * zoom;
    const shore = height / 2 - 56 * zoom - 148 * unit;
    draw(width, height, 1, 1 - shore / height, 0, 2e6, false, false, unit, 1);
    const { x, y, z: radius } = uniforms.reflection!.value as THREE.Vector3;
    expect(radius).toBeGreaterThan(0);
    if (i === 100) {
      expect(radius).toBeCloseTo(Math.min(height * .098, width * .071), 9);
      expect(y).toBeCloseTo(.49 * shore, 9);
      expect(uniforms.imageOpacity!.value).toBe(.8);
    }
    if (shore < 5) expect(uniforms.imageOpacity!.value).toBe(0);
    if (uniforms.imageOpacity!.value > 0) {
      expect(y - radius).toBeGreaterThan(0);
      expect(y + radius).toBeLessThan(shore);
      expect(x - radius * 1.15).toBeGreaterThan(268);
    }
    if (i > 45) expect(Math.abs(y - previousY)).toBeLessThan(1.5);
    previousY = y;
  }
});

test.each([[1024, 768, 2], [1280, 720, 1.5], [1440, 900, 2]])(
  "%i×%i 放大 %f 倍升空时，月影下缘离屏不让整轮月影突然变暗", (width, height, zoom) => {
    const { draw, uniforms } = tide(102);
    const unit = 112 / 234 * zoom;
    const shore = height / 2 - 56 * zoom - 148 * unit;
    draw(width, height, 1, 1 - shore / height, 0, 2e6, false, false, unit, 1);
    const { y, z: radius } = uniforms.reflection!.value as THREE.Vector3;
    const initial = uniforms.imageOpacity!.value;
    expect(initial).toBeGreaterThan(0);
    // 逐像素走过下缘刚贴底、局部出画到月心贴底。碎裂进度由着色器单独处理。
    for (let drop = Math.floor(y - radius) - 1; drop <= y; drop++) {
      const altitude = drop * 580 / (height * zoom);
      draw(width, height, 1, 1 - (shore - drop) / height, altitude, 2e6, false, false, unit, 1);
      expect(uniforms.reflection!.value.y).toBeCloseTo(y - drop, 7);
      expect(uniforms.imageOpacity!.value).toBeCloseTo(initial, 7);
    }
  }
);

test("升空时星屑的原点随水线下移，变焦不会让它追随画面下缘", () => {
  const { draw, uniforms } = tide();
  for (const zoom of [.45, 1, 1.5, 2]) {
    let initialDepth = 0;
    for (const h of [0, 15, 70, 230, 405]) {
      const unit = 77.65 / 234 * zoom * 720 / ROCKET_VIEW_METRES;
      const shore = 360 - (117 + 148) * unit - h * zoom * 720 / ROCKET_VIEW_METRES;
      draw(1280, 720, 1, 1 - shore / 720, h, 2e6, false, false, unit, 1);
      const depth = shore - uniforms.reflection!.value.y;
      if (!h) initialDepth = depth;
      expect(depth).toBeCloseTo(initialDepth, 8);
    }
  }
});

test.each([[1024, 768], [1280, 720], [1440, 900]])(
  "%i×%i 近景起飞时星屑离开月影后持续向上，越过驾驶台并一次淡出", (width, height) => {
    const { draw, stars } = tide(140);
    for (const zoom of [.8, 1, 1.25, 1.5]) {
      const scale = height * zoom / ROCKET_VIEW_METRES, unit = 77.65 / 234 * scale;
      const sky = (h: number) => {
        const offset = h - 38.825 * THREE.MathUtils.smoothstep(h, 0, 300);
        const shore = height/2 - 265*unit - offset*scale;
        draw(width, height, 1, 1 - shore/height, h, 2e6, false, false, unit, 1);
      };
      sky(0);
      expect(stars.visible).toBe(false);
      sky(65);
      const { count } = stars.geometry.drawRange;
      expect(count).toBeLessThanOrEqual(28);
      const flight = stars.geometry.getAttribute("launch");
      const previous = new Float32Array(count), previousX = new Float32Array(count), light = new Float32Array(count);
      let peak = 0, sustained = 0, jump = 0, reverse = 0;
      for (let i = 16; i < 200; i++) {
        const altitude = 495 * (i / 200) ** 2;
        sky(altitude);
        let visible = 0;
        for (let j = 0; j < count; j++) {
          const x = flight.getX(j), y = flight.getY(j), alpha = flight.getW(j);
          if (alpha > .16 && y > 140 && y < height && x > 252 && x < width) visible++;
          if (alpha > .01 && light[j]! > .01) {
            reverse = Math.max(reverse, previous[j]! - y);
            jump = Math.max(jump, Math.hypot(y - previous[j]!, x - previousX[j]!));
          }
          previous[j] = y;
          previousX[j] = x;
          light[j] = alpha;
        }
        peak = Math.max(peak, visible);
        if (visible >= 6) sustained++;
        if (altitude >= 385) expect(Math.max(...light)).toBeLessThan(.01);
      }
      expect(peak).toBeGreaterThanOrEqual(10);
      expect(sustained).toBeGreaterThan(24);
      expect(reverse).toBe(0);
      expect(jump).toBeLessThan(7);
      sky(550);
      expect(stars.visible).toBe(false);
      expect(stars.geometry.getAttribute("launch")).toBe(flight);
    }
  }
);

test("离水星光在暂停和切图时不跳位，飞出海湾再回落时不重演，重发后能再次点亮", () => {
  const { draw, stars } = tide(140);
  const frame = (h: number, map = false) =>
    draw(1280, 720, 1, .77 + h / 320, h, 2e6, map, false, .747, 1);
  frame(65);
  const particle = stars.geometry.getAttribute("launch") as THREE.BufferAttribute;
  const first = particle.array.slice(), version = particle.version;
  frame(65);
  expect(particle.version).toBe(version);
  frame(65, true);
  expect(stars.visible).toBe(false);
  frame(65);
  expect(stars.visible).toBe(true);
  expect(particle.array).toEqual(first);
  frame(30_000);
  frame(65);
  expect(stars.visible).toBe(false);
  frame(0);
  frame(65);
  expect(stars.visible).toBe(true);
  expect(particle.array).toEqual(first);
  draw(1280,720,1,.65,12e6,100,false,false,.747,0);
  expect(stars.geometry.drawRange.count).toBe(72);
});
