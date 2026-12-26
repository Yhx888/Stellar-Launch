import * as THREE from "three";

const vertexShader = `
  attribute vec4 drift;
  uniform float time, opacity;
  uniform vec3 viewport;
  varying float radius, diameter, light;
  void main() {
    vec2 uv = fract(position.xy + drift.xy * time / viewport.xy);
    vec2 edge = min(uv, 1. - uv) * viewport.xy;
    float border = smoothstep(0., 14., min(edge.x, edge.y));
    float clear = smoothstep(32., 132., length((uv - .5) * viewport.xy));
    float pulse = .935 + .065 * sin(time * (.56 + .57 * drift.z) + drift.w);
    light = opacity * drift.z * border * pulse * mix(.16, 1., clear);
    radius = position.z;
    gl_PointSize = ceil((2. * radius + (radius > 3. ? 6. : 2.)) * viewport.z);
    diameter = gl_PointSize / viewport.z;
    gl_Position = vec4(uv * 2. - 1., .999, 1.);
  }`;

const fragmentShader = `
  varying float radius, diameter, light;
  void main() {
    vec2 p = (gl_PointCoord - .5) * diameter;
    float coverage = 1. - smoothstep(radius - .67, radius + .67, length(p));
    if (radius > 3.) {
      // 四颗主星的窄角跨过像素中心时会忽明忽暗，取四个子样点平均覆盖率。
      vec4 x = abs(p.x + vec4(-.25, -.25, .25, .25)) * 1.24;
      vec4 y = abs(p.y + vec4(-.25, .25, -.25, .25)) * .91;
      vec4 d = x + y + 2.35 * min(x, y);
      coverage = 1. - dot(smoothstep(radius - 1.45, radius + 1.45, d), vec4(.25));
    }
    gl_FragColor = vec4(1., .96, .84, coverage * light);
  }`;

function skyGeometry() {
  const positions: number[] = [], drift: number[] = [];
  let seed = 832;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  function add(x: number, y: number, radius: number, brightness: number, speed: number) {
    positions.push(x, y, radius);
    drift.push(-speed, -speed * (.19 + random() * .15), brightness, random() * 2 * Math.PI);
  }
  for (let i = 0; i < 96; i++) add(random(), random(), .55 + .38 * random(), .32 + .25 * random(), .58 + .55 * random());
  for (let i = 0; i < 24; i++) add(random(), random(), 1.05 + .58 * random(), .46 + .24 * random(), 2.04 + random());
  // 沿用版画中四颗暖色主星的起点。其余星点各自越过画面边缘，不挪动纸面。
  for (const [x, y, r] of [[298, 286, 4.2], [1079, 231, 5.9], [1189, 584, 3.7], [508, 762, 5.3]] as const) {
    add(x / 1440, 1 - y / 900, r, .82, 2.1 + .6 * random());
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("drift", new THREE.Float32BufferAttribute(drift, 4));
  return geometry;
}

export function buildStarfield(
  scene: THREE.Scene, positions: number[],
  reduced: Pick<MediaQueryList, "matches"> | undefined = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")
) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  const chart = new THREE.Points(geometry, new THREE.PointsMaterial({
    color: 0xe6efff, size: 1.45, sizeAttenuation: false, transparent: true, opacity: .29
  }));
  const uniforms = {
    viewport: { value: new THREE.Vector3(1, 1, 1) }, time: { value: 0 }, opacity: { value: 1 }
  };
  const flight = new THREE.Points(skyGeometry(), new THREE.ShaderMaterial({
    uniforms, vertexShader, fragmentShader, transparent: true, depthWrite: false
  }));
  flight.name = "飞行星空";
  chart.name = "地图星空";
  flight.frustumCulled = false;
  chart.renderOrder = flight.renderOrder = -6;
  scene.add(chart, flight);

  let previous = 0;
  return (width: number, height: number, ratio: number, elapsed: number, daylight: number, map: boolean, preview: boolean) => {
    chart.visible = map && !preview;
    flight.visible = !map && !preview && daylight < 1;
    // 只用显示秒。暂停时差值为零，切图或开启减少动画也不跳回初始位置。
    const delta = Math.max(0, elapsed - previous);
    previous = elapsed;
    if (!flight.visible) return;
    if (!reduced?.matches) uniforms.time.value += delta;
    uniforms.opacity.value = 1 - daylight;
    uniforms.viewport.value.set(width, height, ratio);
  };
}
