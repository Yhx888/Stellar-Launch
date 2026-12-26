import { expect, test } from "vitest";
import * as THREE from "three";
import { planet, terrainScales } from "../src/render/planet";
import { globeArt, moonBasins, moonSeaReach, landmasses } from "../src/render/planetArt";
import { EARTH_RADIUS, MAP_SCALE, rocketVisualCenterY, stageBottomY, ROCKET_VIEW_HEIGHT } from "../src/render/framing";
import { landingGear } from "../src/render/rocket";
import { MOON } from "../src/simulation/physics";

function releaseDisc(disc: ReturnType<typeof planet>) {
  disc.traverse(part => {
    if (part instanceof THREE.Mesh) {
      part.geometry.dispose();
      part.material.dispose();
    }
  });
}

test("地月剪纸层按整周铺展，缩放只交替显隐相邻层且同一地貌锚点不滑动", () => {
  const output = new THREE.Vector3();
  for (const radius of [EARTH_RADIUS, MOON.radius * MAP_SCALE]) {
    for (const meters of [580, 3_000, 16_000, 35_000, 105_000, 145_000, 400_000, 1_140_000]) {
      const span = meters * MAP_SCALE / radius;
      expect(terrainScales(span, output)).toBe(output);
      const { x: coarse, y: fine, z: fade } = output;
      expect(Number.isInteger(coarse)).toBe(true);
      expect(fine).toBe(coarse * 2);
      expect(fade).toBeGreaterThanOrEqual(0);
      expect(fade).toBeLessThanOrEqual(1);
      // 固定世界尺度的两层分别以整数个单元绕完一周，视野跨一档时旧细层接替为粗层。
      const edge = 2 * Math.PI / fine;
      const before = terrainScales(edge * 1.000001);
      const after = terrainScales(edge * .999999);
      expect(before.y).toBe(after.x);
      expect(before.z).toBeCloseTo(1, 6);
      expect(after.z).toBeCloseTo(0, 6);
    }
  }
});

test("近景与全图切换时在绘制前更新层级，复用同一份着色器参数", () => {
  const disc = planet(EARTH_RADIUS, false);
  const { uniforms } = disc.material;
  const scales = uniforms.scales!.value;
  try {
    for (const extent of [.0001, .066, 7, .066]) {
      uniforms.extent!.value = extent;
      disc.onBeforeRender(THREE.WebGLRenderer.prototype, new THREE.Scene(), new THREE.OrthographicCamera(),
        disc.geometry, disc.material, new THREE.Group());
      expect(uniforms.scales!.value).toBe(scales);
      expect(scales).toEqual(terrainScales(extent));
    }
  } finally {
    releaseDisc(disc);
  }
});

test("由近地山海过渡到轨道云带，低轨放大不会使高山重新出现", () => {
  let map = false;
  const disc = planet(EARTH_RADIUS, false, () => map);
  const { uniforms } = disc.material;
  const camera = new THREE.OrthographicCamera();
  const draw = (altitude: number, zoom = 1) => {
    const extent = ROCKET_VIEW_HEIGHT/EARTH_RADIUS/zoom;
    uniforms.extent!.value = extent;
    camera.position.set(0, EARTH_RADIUS+altitude*MAP_SCALE, 150);
    camera.top = extent*EARTH_RADIUS/2;
    camera.right = camera.top*16/9;
    disc.onBeforeRender(THREE.WebGLRenderer.prototype, new THREE.Scene(), camera, disc.geometry, disc.material, new THREE.Group());
    return uniforms.localInk?.value as number;
  };
  try {
    expect(draw(3_000)).toBe(1);
    let last = 1;
    for (let h=20_000; h<=145_000; h+=1000) {
      const ink = draw(h);
      expect(ink).toBeLessThanOrEqual(last);
      expect(last-ink).toBeLessThan(.025);
      last = ink;
    }
    expect(last).toBeLessThan(.03);
    expect(draw(144_000,3)).toBeLessThan(.05);
    expect(uniforms.relief!.value).toBe(0);
    map = true;
    expect(draw(3_000)).toBe(0);
  } finally {
    releaseDisc(disc);
  }
});

test("着陆腿在暖白月壤上有深色结构线，接地阴影覆盖脚垫并跟随镜头缩放", () => {
  const gear = landingGear();
  let zoom = 1;
  const disc = planet(MOON.radius*MAP_SCALE,true,() => false,() => zoom);
  const renderer = { getSize: (out: THREE.Vector2) => out.set(1024,768) } as THREE.WebGLRenderer;
  const { uniforms } = disc.material;
  try {
    const rgb = gear.geometry.getAttribute("color");
    const c = new THREE.Color();
    const colors = new Set(Array.from({length:rgb.count}, (_,i) => c.fromBufferAttribute(rgb,i).getHex()));
    expect(colors.has(0x184f60)).toBe(true);
    // 支腿上段投在深色天空上，须能与后方同色的海军蓝区别开。
    const points = gear.geometry.getAttribute("position");
    for (let i=0; i<points.count; i++) {
      if (points.getY(i) > .5) expect(c.fromBufferAttribute(rgb,i).getHex()).not.toBe(0x184f60);
    }
    for (zoom of [.45,1,1.8,3]) {
      uniforms.extent!.value = .00033/zoom;
      disc.onBeforeRender(renderer, new THREE.Scene(), new THREE.OrthographicCamera(),
        disc.geometry, disc.material, new THREE.Group());
      expect(uniforms.footprint!.value * 768 / zoom).toBeCloseTo(64,4);
    }
  } finally {
    releaseDisc(disc);
    gear.geometry.dispose();
    gear.material.dispose();
  }
});

test("接地标记在不同视口覆盖两只着陆脚垫，远景不显示接地标记", () => {
  const disc = planet(MOON.radius * MAP_SCALE, true);
  const gear = landingGear();
  const { uniforms } = disc.material;
  const halfWidth = new THREE.Box3().setFromObject(gear).max.x * 56 / (rocketVisualCenterY(2) - stageBottomY(2));
  try {
    expect(halfWidth).toBeGreaterThanOrEqual(55);
    expect(halfWidth).toBeLessThanOrEqual(60);
    for (const [width, height] of [[1024, 768], [1280, 720], [1440, 900]] as const) {
      const renderer = { getSize: (out: THREE.Vector2) => out.set(width, height) } as THREE.WebGLRenderer;
      const draw = () => disc.onBeforeRender(renderer, new THREE.Scene(), new THREE.OrthographicCamera(),
        disc.geometry, disc.material, new THREE.Group());
      uniforms.extent!.value = .00033;
      draw();
      const footprint = uniforms.footprint?.value * height;
      expect(footprint).toBeGreaterThanOrEqual(halfWidth);
      expect(footprint).toBeLessThan(halfWidth * 1.25);
      uniforms.extent!.value = .76;
      draw();
      expect(uniforms.footprint?.value).toBe(0);
    }
  } finally {
    releaseDisc(disc);
    gear.geometry.dispose();
    gear.material.dispose();
  }
});

test.each([false, true])("近景山脊单独铺在轨迹之后，切图和远景不越出物理圆盘，月球 %s", lunar => {
  let map = false;
  const radius = lunar ? MOON.radius * MAP_SCALE : EARTH_RADIUS;
  const disc = planet(radius, lunar, () => map);
  const ridge = disc.children.find(part => part.name === "远山") as THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  const renderer = { getSize: (out: THREE.Vector2) => out.set(1280, 720) } as THREE.WebGLRenderer;
  const scene = new THREE.Scene();
  const view = new THREE.OrthographicCamera();
  disc.position.set(17, -92, lunar ? .45 : -7);
  const draw = (extent: number, gap: number) => {
    disc.material.uniforms.extent!.value = extent;
    const distance = radius * (1 + extent * gap);
    view.position.set(17 + .6 * distance, -92 + .8 * distance, 150);
    view.right = radius * extent * 8 / 9;
    view.top = radius * extent / 2;
    disc.onBeforeRender(renderer, scene, view, disc.geometry, disc.material, new THREE.Group());
    ridge.onBeforeRender(renderer, scene, view, ridge.geometry, ridge.material, new THREE.Group());
  };
  try {
    expect(ridge).toBeDefined();
    expect(ridge.geometry.index!.count).toBe(6);
    expect(ridge.material.depthWrite).toBe(false);
    expect(ridge.material.depthTest).toBe(true);
    expect(ridge.position.z + disc.position.z).toBeLessThan(-1.5);
    expect(ridge.renderOrder).toBeGreaterThan(-4);
    expect(ridge.renderOrder).toBeLessThan(-3.5);
    const uniforms = ridge.material.uniforms;
    expect(uniforms.scales).toBe(disc.material.uniforms.scales);
    for (const [extent, gap] of [[.0024, .19], [.01, .25], [.019, .29], [.05, .33], [.00034, .078]] as const) {
      draw(extent, gap);
      expect(ridge.geometry.drawRange.count).toBe(6);
      expect(uniforms.relief!.value).toBeGreaterThan(0);
      expect(uniforms.axis!.value.x).toBeCloseTo(.6);
      expect(uniforms.axis!.value.y).toBeCloseTo(.8);
      if (gap < .1) expect(uniforms.axis!.value.z).toBe(0);
      if (gap > .24) expect(uniforms.axis!.value.z).toBe(1);
      map = true;
      draw(extent, gap);
      expect(ridge.geometry.drawRange.count).toBe(0);
      expect(uniforms.relief!.value).toBe(0);
      map = false;
    }
    draw(.39, .25);
    expect(ridge.geometry.drawRange.count).toBe(0);
    draw(.02, 1.45);
    expect(ridge.geometry.drawRange.count).toBe(0);
    expect(disc.geometry.parameters.radius).toBe(radius);
  } finally {
    releaseDisc(disc);
  }
});

test("地球发射点朝阳，地月共用世界光向，切换地图和月面机位不使阴影转向", () => {
  let map = false;
  const bodies = [planet(EARTH_RADIUS, false, () => map), planet(MOON.radius * MAP_SCALE, true, () => map)];
  const camera = new THREE.OrthographicCamera();
  const renderer = { getSize: (out: THREE.Vector2) => out.set(1280, 720) } as THREE.WebGLRenderer;
  try {
    const sun = bodies[0]!.material.uniforms.sunDirection?.value;
    expect(sun).toBeDefined();
    expect(Math.hypot(sun.x, sun.y)).toBeCloseTo(1, 8);
    expect(sun.y).toBeGreaterThan(.85);
    expect(sun.x).toBeGreaterThan(0);
    const { x, y } = sun;
    for (const disc of bodies) {
      const ridge = disc.children[0] as THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
      for (const angle of [0, .876, Math.PI, 0]) {
        map = angle === 0;
        disc.material.uniforms.extent!.value = map ? 3 : .001;
        camera.rotation.z = angle;
        camera.position.set(-Math.sin(angle), Math.cos(angle), 0).multiplyScalar(1.0001 * disc.geometry.parameters.radius);
        disc.onBeforeRender(renderer, new THREE.Scene(), camera, disc.geometry, disc.material, new THREE.Group());
        expect(disc.material.uniforms.sunDirection!.value).toBe(sun);
        expect(ridge.material.uniforms.sunDirection!.value).toBe(sun);
        expect(sun).toMatchObject({ x, y });
      }
    }
  } finally {
    bodies.forEach(releaseDisc);
  }
});

test("大陆南北两端的轮廓按纬度连续拼合，不折返、不自交", () => {
  for (const coast of landmasses) {
    let previous = -Infinity;
    for (const [latitude, west, east] of coast) {
      expect(latitude).toBeGreaterThan(previous);
      expect(west).toBeLessThanOrEqual(east);
      previous = latitude;
    }
  }
});

test("月面盆地互不重叠且核心面积不超过一成，不改变月球遮挡", () => {
  const disc = planet(MOON.radius * MAP_SCALE, true);
  try {
    expect(disc.material.depthWrite).toBe(true);
    expect(disc.material.transparent).toBe(false);
    expect(disc.geometry.parameters.radius).toBe(MOON.radius * MAP_SCALE);
    const pits = disc.material.uniforms.basins?.value as THREE.Vector3[];
    expect(pits).toBeDefined();
    expect(pits).toBe(moonBasins);
    expect(disc.material.fragmentShader).toContain(globeArt);
    expect(pits.length).toBeGreaterThanOrEqual(6);
    expect(pits.reduce((area, pit) => area + pit.z ** 2, 0)).toBeLessThan(.1);
    // 月盘缩到 40 像素仍要看清标志性盆地，周围浅色月海不碰月缘，也不遮相邻盆地。
    const main = pits[0]!;
    const reach = moonSeaReach * main.z;
    expect(main.z * 40).toBeGreaterThanOrEqual(8);
    expect(reach).toBeGreaterThan(main.z * 1.5);
    expect(Math.hypot(main.x, main.y) + reach).toBeLessThan(1);
    for (const other of pits.slice(1)) {
      expect(Math.hypot(main.x - other.x, main.y - other.y)).toBeGreaterThan(reach + other.z);
    }
    for (const [i, pit] of pits.entries()) {
      expect(Math.hypot(pit.x, pit.y) + pit.z * 1.1).toBeLessThan(1);
      for (const other of pits.slice(i + 1)) {
        expect(Math.hypot(pit.x - other.x, pit.y - other.y)).toBeGreaterThan((pit.z + other.z) * 1.1);
      }
    }
  } finally {
    releaseDisc(disc);
  }
});
