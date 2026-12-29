import * as THREE from "three";
import type { RocketStageConfig, Vector2 } from "../simulation/types";
import { PRINT_UNIT, STAGE_GAP, STAGE_HEIGHTS, rocketVisualCenterY, stageBottomY } from "./framing";
import { paperLayer } from "./paper";

const plum = 0x184f60, gold = 0xffc784, coral = 0xe45d41, ivory = 0xfff7df;
// 箭身背光的一侧只加一块平涂，轮廓和分舱细节不变。
const shade = 0xf0c7b0;

export function rocketSection(stage: RocketStageConfig, index: number) {
  const { face, rect, disc, line, mesh } = paperLayer();
  const h = STAGE_HEIGHTS[index]! + STAGE_GAP;
  const u = PRINT_UNIT, r = 19*u, edge = 7*u;
  // 细节全在象牙白轮廓内。把接缝画在真实分级位置，拆开时不会把识别标记截断。
  const band = (y: number, thickness: number, color: number) => rect(color,-r,y,2*r,thickness*u);
  if (index === 0) {
    face(plum,-18*u,0,18*u,0,13*u,24*u,-13*u,24*u);
    rect(ivory,-r,24*u,2*r,h-24*u);
    rect(shade,-r,24*u,r-edge,h-24*u);
    for (const s of [-1,1]) {
      face(s < 0 ? shade : ivory,18*u*s,h-.01,37*u*s,47*u,39*u*s,6*u,18*u*s,20*u);
      line(plum,s*18*u,62*u,s*18*u,24*u,1.4*u);
      line(plum,s*18*u,62*u,s*12*u,68*u,1.4*u);
    }
    band(h-2*u,2,plum);
    rect(coral,-7*u,30*u,14*u,3*u);
  } else if (index === 1) {
    rect(ivory,-r,0,2*r,h);
    rect(shade,-r,0,r-edge,h);
    band(2*u,1.5,coral);
    band(h-2*u,2,plum);
    rect(plum,-1*u,22*u,2*u,20*u);
  } else {
    const peak = 2 * rocketVisualCenterY(0) - stageBottomY(index);
    rect(ivory,-r,0,2*r,peak-48*u);
    rect(shade,-r,0,r-edge,peak-48*u);
    const nose: number[] = [], dim = [-edge,peak-48*u];
    for (let i=-20; i<=20; i++) {
      const t = Math.abs(i/20);
      const x = Math.sign(i)*r*t*(2-t), y = peak-(54*t-6*t*t)*u;
      nose.push(x,y);
      if (x <= -edge) dim.push(x,y);
    }
    face(ivory,...nose);
    face(shade,...dim);
    band(2*u,2.4,coral);
    const seam = peak-53*u;
    rect(plum,-10*u,seam-.675*u,20*u,1.35*u);
    for (const s of [-1,1]) {
      face(plum,10*u*s,seam-.675*u,18*u*s,seam+5.325*u,18*u*s,seam+6.675*u,10*u*s,seam+.675*u);
    }
    // 一枚纯色舷窗和一笔朱砂短横，缩到远景仍然清楚。
    disc(plum,0,peak-71*u,9.5*u,9.5*u,48);
    rect(coral,-5*u,peak-43*u,10*u,2.6*u);
  }
  return mesh(stage.name, 5, false);
}

export function nozzle() {
  const layer = paperLayer();
  layer.rect(plum,-19*PRINT_UNIT,0,38*PRINT_UNIT,.092);
  layer.rect(coral,-19*PRINT_UNIT,.092,38*PRINT_UNIT,.047);
  return layer.mesh("级间喷口",6,false);
}

/** 这里只记录不随起落架开合而改变的舱体轮廓。 */
export function lunarOutlines(sections: ReturnType<typeof rocketSection>[]) {
  return sections.map((_, stage) => {
    const points = new Map<string, Vector2>();
    function add(section: ReturnType<typeof rocketSection>, level: number) {
      const p = section.geometry.getAttribute("position");
      const offset = stageBottomY(level) - rocketVisualCenterY(stage);
      for (let i=0; i<p.count; i++) {
        const x = p.getX(i), y = p.getY(i) + offset;
        points.set(`${x}/${y}`, { x, y });
      }
    }
    for (let i=stage; i<sections.length; i++) add(sections[i]!,i);
    return [...points.values()];
  });
}

export function engineFlame() {
  const outer = paperLayer(), core = paperLayer();
  outer.face(0xff925f,-.34,-1.2,.34,-1.2,.355,-.67,0,1.2,-.355,-.67);
  core.face(0xffdf96,-.29,-1.2,.29,-1.2,.21,-.53,0,.69,-.21,-.53);
  core.face(ivory,-.19,-1.2,.19,-1.2,0,.057);
  const flame = outer.mesh("尾焰", 3);
  flame.add(core.mesh("焰心", 4));
  flame.material.opacity = .91;
  flame.rotation.z = Math.PI;
  flame.visible = false;
  return flame;
}

export function landingGear() {
  const geometry = new THREE.BufferGeometry();
  const colors: number[] = [], faces: number[] = [];
  for (const color of [gold, coral, coral, gold, gold, coral, coral, gold, plum, plum]) {
    const base = colors.length / 3;
    const { r, g, b } = new THREE.Color(color);
    for (let i = 0; i < 4; i++) colors.push(r, g, b);
    faces.push(base, base+1, base+2, base, base+2, base+3);
  }
  const points = new THREE.BufferAttribute(new Float32Array(colors.length), 3).setUsage(THREE.DynamicDrawUsage);
  geometry.setIndex(faces);
  geometry.setAttribute("position", points);
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  const material = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const gear = Object.assign(new THREE.Mesh(geometry, material), { setExtension, points, footprint: 0 });
  gear.name = "着陆腿";
  gear.renderOrder = 3;
  gear.visible = false;
  const joints = [new THREE.Vector2(), new THREE.Vector2()] as const;
  let current = -1, level = 0, index = 0;
  function beam(side: number, x: number, y: number, u: number, v: number, width: number) {
    const half = width / (2 * Math.hypot(u - x, v - y));
    const dx = (y - v) * half, dy = (u - x) * half;
    points.setXY(index++, side * (x + dx), y + dy);
    points.setXY(index++, side * (u + dx), v + dy);
    points.setXY(index++, side * (u - dx), v - dy);
    points.setXY(index++, side * (x - dx), y - dy);
  }
  function pad(side: number, x: number, y: number, c: number, d: number, height: number, width: number) {
    const u = x + height*d, v = y + height*c;
    beam(side, u - .22*c, v + .22*d, u + .22*c, v - .22*d, width);
  }
  function setExtension(t: number, clearance = Infinity, tilt = 0) {
    let correction = 0;
    if (t > .8 && clearance < 8) {
      const slope = Math.atan2(Math.sin(tilt), Math.cos(tilt));
      const gentle = 1 - THREE.MathUtils.smoothstep(Math.abs(THREE.MathUtils.radToDeg(slope)), 7, 8);
      correction = slope * gentle * THREE.MathUtils.smoothstep(t, .8, 1) * (1 - THREE.MathUtils.smoothstep(clearance, 0, 8));
    }
    if (current === t && level === correction) return;
    current = t;
    level = correction;
    const foot = .365 * (1 - t), drop = 1.16 - foot - .108;
    const angle = THREE.MathUtils.lerp(Math.atan2(-.13, .687), Math.atan2(.81, 1.052), t);
    const x = .48 + drop * Math.tan(angle);
    // 以原先最低的脚垫外缘为支点找平，保持支撑高度。两根伸缩杆各自追随脚垫，舱体铰点不动。
    const pivot = -Math.sign(level) * (x + .22);
    const c = Math.cos(level), sin = Math.sin(level);
    index = 0;
    for (const s of [-1, 1]) {
      const d = s*sin, span = x - s*pivot;
      const u = s*pivot + span*c, v = foot - span*d;
      const pinX = u + .108*d, pinY = v + .108*c;
      const joint = joints[s < 0 ? 0 : 1].set(s*(.48 + .71*(pinX - .48)), 1.16 + .71*(pinY - 1.16));
      beam(s, .48, 1.16, pinX, pinY, .098);
      beam(s, .49, .31, s*joint.x, joint.y, .072);
      pad(s, u, v, c, d, .06, .12);
      pad(s, u, v, c, d, .09, .076);
    }
    // 将深色收在两根横撑的销轴上，脚底的朱砂线在夜空前也能看清。
    for (const p of joints) beam(1, p.x - .035, p.y, p.x + .035, p.y, .07);
    points.needsUpdate = true;
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    // 阴影以舱心正下方为中心，倾斜时需包住喷口的横向偏移。
    gear.footprint = 64 * Math.max(19 * PRINT_UNIT, x + .22) / 1.51 + 56 * Math.abs(sin);
  }
  setExtension(1);
  return gear;
}

export function mapPointer() {
  const layer = paperLayer();
  for (const [color, size] of [[plum,1.16],[ivory,1]] as const) {
    for (const s of [-1,1]) {
      layer.face(color,0,3*size,s*1.75*size,-1.75*size,0,-.93*size);
    }
  }
  return layer.mesh("航向", 5, false);
}
