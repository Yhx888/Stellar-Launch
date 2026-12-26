import * as THREE from "three";
import { expect, test } from "vitest";
import { flightWindow } from "../src/render/framing";
import { buildLaunchSite } from "../src/render/launchSite";
import { buildTide } from "../src/render/tide";

function tide() {
  const scene = new THREE.Scene();
  const draw = buildTide(scene);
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

test("升空时星屑的原点随水线下移，变焦不会让它追随画面下缘", () => {
  const { draw, uniforms } = tide();
  for (const zoom of [.45, 1, 1.5, 2]) {
    let initialDepth = 0;
    for (const h of [0, 15, 70, 230, 405]) {
      const unit = 112 / 234 * zoom * flightWindow(0, false) / flightWindow(h, false);
      const shore = 360 - 56 * zoom - 148 * unit - h * zoom * 720 / 580;
      draw(1280, 720, 1, 1 - shore / 720, h, 2e6, false, false, unit, 1);
      const depth = shore - uniforms.reflection!.value.y;
      if (!h) initialDepth = depth;
      expect(depth).toBeCloseTo(initialDepth, 8);
    }
  }
});
