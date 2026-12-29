import * as THREE from "three";
import type { RocketStageConfig, Vector2 } from "../simulation/types";
import { PRINT_UNIT, STAGE_GAP, STAGE_HEIGHTS, rocketVisualCenterY, stageBottomY } from "./framing";
import { paperLayer } from "./paper";
import { solid } from "./solid";
import { INK, asSolid, toon, toonMesh } from "./toon";

const plum = 0x184f60, gold = 0xffc34a, ivory = 0xfff7df;
const white = 0xfdf6e6, red = 0xe2392b, black = 0x1d1f3a, steel = 0x7d86a8, yellow = 0xffc62e;

/** 箭身是真正的旋转体。轮廓落在飞行平面内，与镜头测量的箭长逐点一致。 */
export function rocketSection(stage: RocketStageConfig, index: number) {
  const s = solid(), u = PRINT_UNIT, r = 19*u;
  const h = STAGE_HEIGHTS[index]! + STAGE_GAP;
  // 黑白方格是早期火箭用来观察滚转的涂装，也让圆柱的转折一眼可见。
  const checker = (from: number, to: number, rows: number) => (y: number, turn: number) => {
    const row = Math.floor((y-from)/(to-from)*rows), column = Math.round(turn/Math.PI*4);
    return (row+column) % 2 === 0 ? black : white;
  };
  const band = (tone: number, y: number, height: number, out = 0) =>
    s.lathe(tone, [[r,y],[r+out,y],[r+out,y+height],[r,y+height]], 0, 0, 0, 48);
  const rows = (from: number, to: number, count: number) =>
    Array.from({ length: count+1 }, (_, i) => [r, from+(to-from)*i/count] as const);
  if (index === 0) {
    // 主喷口与四个小喷口收在尾裙里，底缘就是贴地的基准面。
    s.lathe(steel, [[18*u,0],[13*u,18*u],[12*u,24*u]], 0, 0, 0, 36);
    s.lathe(black, [[16.4*u,.6*u],[11*u,16*u],[0,17*u]], 0, 0, 0, 36);
    s.lathe(red, [[12*u,22*u],[r,24*u],[r,44*u]], 0, 0, 0, 48);
    s.lathe(white, [[r,44*u],[r,58*u]], 0, 0, 0, 48);
    s.lathe(checker(58*u,h-10*u,2), rows(58*u,h-10*u,2), 0, 0, 0, 48);
    s.lathe(white, [[r,h-10*u],[r,h-3*u]], 0, 0, 0, 48);
    s.lathe(black, [[r,h-3*u],[r,h],[0,h]], 0, 0, 0, 48);
    // 四片后掠尾翼。左右两片在飞行平面内，前后两片只在透视里露出厚度。
    for (let i = 0; i < 4; i++) {
      const c = Math.cos(i*Math.PI/2), q = Math.sin(i*Math.PI/2);
      const edge = (x: number, y: number, t: number) => [x*c - t*q, y, -x*q - t*c] as const;
      const outline = [[17.5*u,h-.01],[37*u,47*u],[39*u,6*u],[18*u,20*u]] as const;
      const t = 1.5*u, front = outline.map(([x,y]) => edge(x,y,-t)), back = outline.map(([x,y]) => edge(x,y,t));
      const tone = i % 2 ? white : red;
      s.face(tone, ...[...front].reverse());
      s.face(tone, ...back);
      for (let k = 0; k < 4; k++) {
        const n = (k+1) % 4;
        s.face(black, front[k]!, front[n]!, back[n]!, back[k]!);
      }
    }
  } else if (index === 1) {
    band(red,0,9*u);
    s.lathe(white, [[r,9*u],[r,h-14*u]], 0, 0, 0, 48);
    s.lathe(checker(h-14*u,h-3*u,1), [[r,h-14*u],[r,h-3*u]], 0, 0, 0, 48);
    s.lathe(black, [[r,h-3*u],[r,h],[0,h]], 0, 0, 0, 48);
    // 箭身上的整流管与舱口，墨线会沿它们的边缘描出细节。
    s.rod(white, [-7*u,10*u,r*.95], [-7*u,h-15*u,r*.95], 1.7*u, 8);
    s.box(yellow, 3.5*u, 24*u, r*.96, 9*u, 13*u, 2*u);
    s.box(black, 3.5*u, 28*u, r*1.01, 5*u, 5*u, 2*u);
  } else {
    const peak = 2 * rocketVisualCenterY(0) - stageBottomY(index), shoulder = peak-48*u;
    band(yellow,0,5*u);
    s.lathe(white, [[r,5*u],[r,shoulder]], 0, 0, 0, 48);
    const nose = Array.from({ length: 21 }, (_, i) => {
      const t = 1-i/20;
      return [r*t*(2-t), peak-(54*t-6*t*t)*u] as const;
    });
    s.lathe(y => y < shoulder+3*u ? black : y > peak-27*u ? red : white, nose, 0, 0, 0, 48);
    const y = 163*u - stageBottomY(index);
    const rim = (radius: number, from: number, to: number, tone: number) => {
      const p = Array.from({ length: 28 }, (_, i) => [radius*Math.cos(i*Math.PI/14), radius*Math.sin(i*Math.PI/14)] as const);
      s.face(tone, ...p.map(([a, b]) => [a, y+b, to] as const));
      for (let i = 0; i < p.length; i++) {
        const a = p[i]!, b = p[(i+1) % p.length]!;
        s.face(tone, [a[0],y+a[1],from], [b[0],y+b[1],from], [b[0],y+b[1],to], [a[0],y+a[1],to]);
      }
    };
    rim(10*u, r*.6, r*1.04, yellow);
    rim(7*u, r*.9, r*1.06, plum);
    s.face(0x9fe6f2, [-4.6*u,y+1*u,r*1.07], [-2.6*u,y+.2*u,r*1.07], [.8*u,y+5*u,r*1.07], [-1.6*u,y+5.4*u,r*1.07]);
    s.rod(white, [8*u,6*u,r*.92], [8*u,y-13*u,r*.92], 1.5*u, 8);
  }
  return toonMesh(stage.name, s.geometry(), toon({ gloss: .85 }));
}

export function nozzle() {
  const s = solid(), r = 19*PRINT_UNIT;
  s.lathe(steel, [[r*.98,0],[r*1.012,0],[r*1.012,.1]], 0, 0, 0, 48);
  s.lathe(yellow, [[r*1.012,.1],[r*1.012,.15],[r,.15]], 0, 0, 0, 48);
  s.lathe(black, [[r*.98,0],[r*.5,.12],[0,.12]], 0, 0, 0, 36);
  return toonMesh("级间喷口", s.geometry(), toon());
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
  // 三层焰体套在一起，靠近喷口的一截最宽。焰尖朝模型的正 y，整体再倒转向下。
  const layer = (name: string, tone: number, radius: number, end: number, ink: number) => {
    const s = solid();
    s.lathe(tone, Array.from({ length: 15 }, (_, i) => {
      const t = i/14;
      return [radius*(1-t)**.72*(1+.5*Math.sin(Math.min(1,t*2.6)*Math.PI)*.45), -1.2+(end+1.2)*t] as const;
    }), 0, 0, 0, 20);
    return toonMesh(name, s.geometry(), toon({ glow: true, ink, flicker: .09 }));
  };
  const flame = layer("尾焰", 0xff5a1a, .4, 1.2, INK.heavy);
  flame.add(layer("焰心", 0xffc933, .29, .55, INK.faint), layer("白焰", 0xfff8d8, .18, -.15, INK.faint));
  // 内层焰体整个包在外层里，逐层提到前面才看得见。
  flame.children.forEach((core, i) => { core.position.z = .42*(i+1); });
  flame.rotation.z = Math.PI;
  flame.visible = false;
  return flame;
}

const strutTones = [new THREE.Color(yellow), new THREE.Color(red), new THREE.Color(steel), new THREE.Color(yellow)];

function strutGeometry() {
  const s = solid();
  s.lathe(0xffffff, [[0,-.5],[.5,-.5],[.5,.5],[0,.5]], 0, 0, 0, 12);
  return s.geometry();
}

/** 左右两条腿沿用平面支腿的端点，第三条落在箭体背后，不挡舷窗。 */
function drawStruts(struts: THREE.InstancedMesh, points: THREE.BufferAttribute) {
  const matrix = new THREE.Matrix4(), turn = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
  const from = new THREE.Vector3(), to = new THREE.Vector3(), scale = new THREE.Vector3();
  for (let leg = 0; leg < 3; leg++) {
    const across = leg > 1;
    for (let part = 0; part < 4; part++) {
      const k = 4*(4*(leg % 2) + part);
      const mid = (a: number, b: number, out: THREE.Vector3) => {
        const x = (points.getX(k+a)+points.getX(k+b))/2, y = (points.getY(k+a)+points.getY(k+b))/2;
        return across ? out.set(0, y, -Math.abs(x)) : out.set(x, y, 0);
      };
      mid(0,3,from);
      mid(1,2,to);
      const width = Math.hypot(points.getX(k)-points.getX(k+3), points.getY(k)-points.getY(k+3));
      const pad = part > 1;
      const middle = from.clone().add(to).multiplyScalar(.5), axis = to.clone().sub(from), length = axis.length();
      if (pad) {
        // 脚垫是贴地的圆盘，盘面垂直于原来那条短横杆的法线。
        const lean = across ? 0 : Math.atan2(axis.y, axis.x) + (axis.x < 0 ? Math.PI : 0);
        turn.setFromAxisAngle(new THREE.Vector3(0, 0, 1), lean);
        scale.set(length, width, length);
      } else {
        turn.setFromUnitVectors(up, axis.normalize());
        scale.set(width*1.15, length, width*1.15);
      }
      const i = 4*leg + part;
      struts.setMatrixAt(i, matrix.compose(middle, turn, scale));
      struts.setColorAt(i, strutTones[part]!);
    }
  }
  struts.instanceMatrix.needsUpdate = true;
  }

export function landingGear() {
  const geometry = new THREE.BufferGeometry();
  const colors: number[] = [], faces: number[] = [];
  for (const color of [gold, red, red, gold, gold, red, red, gold, plum, plum]) {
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
  // 平面里的这组四边形只供接地计算，画面上看到的是下面三条立体支腿。
  gear.layers.disableAll();
  const struts = asSolid(new THREE.InstancedMesh(strutGeometry(), toon(), 12), "立体支腿");
  gear.add(struts);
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
    drawStruts(struts, points);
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
