import * as THREE from "three";
import { PRINT_UNIT } from "./framing";
import { solid, type Point } from "./solid";
import { INK, asSolid, toon, toonMesh } from "./toon";

export const PIER_HEIGHT = 148 * PRINT_UNIT;
/** 台面的左右端和前后沿，单位为十米。火箭立在原点。 */
export const DECK = { left: -11.5, right: 23, front: 4.4, back: -13 };

const sand = 0xecd2a0, stone = 0xd6b27c, pale = 0xf8ecd2, dark = 0x2a2d52, red = 0xe2442c, orange = 0xf47a2c;
const yellow = 0xffc62e, white = 0xfdf6e6, steel = 0x8c95b8, teal = 0x2c9aa6, glass = 0x8fdcec, tar = 0x5b5f86;

type Solid = ReturnType<typeof solid>;

/** 桁架塔。四根立柱之间逐层加交叉斜撑。 */
function truss(s: Solid, tone: number, x: number, y: number, z: number, w: number, h: number, floors: number, r = .055) {
  const k = w/2, corners = [[-k,k],[k,k],[k,-k],[-k,-k]] as const;
  for (const [a, b] of corners) s.rod(tone, [x+a,y,z+b], [x+a,y+h,z+b], r*1.35, 6);
  for (let i = 0; i <= floors; i++) {
    const v = y+h*i/floors, next = y+h*(i+1)/floors;
    corners.forEach(([a, b], j) => {
      const [c, d] = corners[(j+1) % 4]!;
      s.rod(tone, [x+a,v,z+b], [x+c,v,z+d], r, 5);
      if (i === floors) return;
      s.rod(tone, [x+a,v,z+b], [x+c,next,z+d], r*.8, 5);
      s.rod(tone, [x+c,v,z+d], [x+a,next,z+b], r*.8, 5);
    });
  }
}

/** 正面开一排窗。窗框凸出墙面，墨线会自己描出边。 */
function windows(s: Solid, tone: number, x: number, y: number, z: number, columns: number, rows: number, dx: number, dy: number, w: number, h: number) {
  for (let i = 0; i < columns; i++) for (let j = 0; j < rows; j++) s.box(tone, x+i*dx, y+j*dy, z, w, h, .06);
}

function railing(s: Solid, from: Point, to: Point, posts: number) {
  const at = (t: number, h: number): Point => [from[0]+(to[0]-from[0])*t, from[1]+h, from[2]+(to[2]-from[2])*t];
  for (let i = 0; i <= posts; i++) s.rod(white, at(i/posts,0), at(i/posts,.32), .022, 4);
  for (const h of [.17,.32]) s.rod(white, at(0,h), at(1,h), .02, 4);
}

/** 高于海面的连片台基，正中一个拱洞贯穿前后。 */
function pier() {
  const s = solid(), y = -PIER_HEIGHT, { left, right, front, back } = DECK;
  const wall = new THREE.Shape();
  wall.moveTo(left-.9, y-2);
  wall.lineTo(left, -.55);
  wall.lineTo(right, -.55);
  wall.lineTo(right+.9, y-2);
  wall.lineTo(4.3, y-2);
  wall.lineTo(4.3, y);
  wall.absarc(0, y, 4.3, 0, Math.PI, false);
  wall.lineTo(-4.3, y-2);
  wall.closePath();
  s.extrude(sand, wall, back, front-back, 26, stone);
  // 拱圈石一块一块砌出来。
  for (let i = 0; i < 13; i++) {
    const a = Math.PI*(i+.06)/13, b = Math.PI*(i+.94)/13, inner = 4.2, outer = i === 6 ? 5.15 : 4.95, z = front+.14;
    const p = (r: number, t: number, k: number): Point => [r*Math.cos(t), Math.min(-.6, y+r*Math.sin(t)), k];
    const tone = i % 2 ? pale : 0xf0c987;
    s.face(tone, p(inner,a,z), p(outer,a,z), p(outer,b,z), p(inner,b,z));
    s.face(tone, p(inner,a,front), p(inner,a,z), p(inner,b,z), p(inner,b,front));
    s.face(tone, p(outer,a,z), p(outer,a,front), p(outer,b,front), p(outer,b,z));
    s.face(tone, p(inner,a,front), p(outer,a,front), p(outer,a,z), p(inner,a,z));
    s.face(tone, p(inner,b,z), p(outer,b,z), p(outer,b,front), p(inner,b,front));
  }
  // 台面和外沿。火箭脚下的导流坑、停机圈和车道直接铺在台面上。
  const w = right-left, d = front-back, x = (left+right)/2, z = (front+back)/2;
  s.box(pale, x, -.55, z, w+.7, .55, d+.7, 1, 0xf3e2bb);
  for (let i = 0; i < 46; i++) {
    const a = left-.3+(w+.6)*i/46, b = left-.3+(w+.6)*(i+.5)/46, f = front+.36;
    s.face(i % 2 ? dark : yellow, [a,-.42,f], [a+.375,-.42,f], [b+.375,-.12,f], [b,-.12,f]);
  }
  const ring = (tone: number, inner: number, outer: number, h: number) => {
    for (let i = 0; i < 40; i++) {
      const a = i/20*Math.PI, b = (i+1)/20*Math.PI;
      s.face(tone, [inner*Math.sin(a),h,inner*Math.cos(a)], [outer*Math.sin(a),h,outer*Math.cos(a)],
        [outer*Math.sin(b),h,outer*Math.cos(b)], [inner*Math.sin(b),h,inner*Math.cos(b)]);
    }
  };
  ring(tar, 0, 2.5, .012);
  ring(yellow, 2.7, 2.95, .014);
  for (const k of [-6.4,-9.4]) s.face(tar, [left,.012,k+1.1], [right,.012,k+1.1], [right,.012,k-1.1], [left,.012,k-1.1]);
  for (let i = 0; i < 16; i++) {
    const a = left+1+i*2.1;
    s.face(white, [a,.02,-6.36], [a+1,.02,-6.36], [a+1,.02,-6.48], [a,.02,-6.48]);
  }
  // 桥墩、护舷和壁灯让水边有体量。
  for (const k of [-9.6,-6.6,6.6,9.8,13,16.2,19.4]) {
    s.box(stone, k, y-2, front+.35, 1.1, PIER_HEIGHT+1.1, .8, .84);
    s.box(pale, k, -.95, front+.35, 1.16, .26, .9);
    s.rod(dark, [k,y-.5,front+.9], [k,y+1.5,front+.8], .17, 8);
  }
  for (const k of [8.2,11.4,14.6,17.8]) {
    s.box(dark, k, -3.35, front+.02, 1.25, 1.5, .1);
    s.box(glass, k, -3.2, front+.04, .95, 1.2, .12);
    s.box(red, k, -1.78, front+.25, 1.6, .16, .6);
  }
  railing(s, [left+.1,0,front], [-3.4,0,front], 14);
  railing(s, [3.4,0,front], [right-.1,0,front], 36);
  railing(s, [left+.1,0,back], [left+.1,0,front], 22);
  return s.geometry();
}

/** 塔架、总装厂房、储罐和灯塔。火箭左右各留出一段净空。 */
function town() {
  const s = solid();
  for (let i = 0; i < 4; i++) {
    const a = Math.PI/4+i*Math.PI/2;
    s.rod(steel, [1.62*Math.sin(a),0,1.62*Math.cos(a)], [1.62*Math.sin(a),.5,1.62*Math.cos(a)], .16, 8);
  }
  // 勤务塔架。
  truss(s, red, 3.15, 0, -1.5, 1.5, 9.4, 8);
  s.box(steel, 3.15, 0, -1.5, .62, 9.2, .62);
  for (const y of [2.35,4.7,7.05,9.4]) {
    s.box(yellow, 3.15, y, -1.5, 2, .13, 2);
    railing(s, [2.15,y+.13,-.5], [4.15,y+.13,-.5], 6);
  }
  truss(s, white, 3.15, 9.5, -1.5, .5, 2.1, 3, .04);
  s.rod(red, [3.15,11.6,-1.5], [3.15,13.2,-1.5], .05, 6);
  s.ball(yellow, 3.15, 13.25, -1.5, .16);
  s.box(orange, 2.3, 10.15, -1.5, 4.6, .3, .36);
  s.rod(dark, [3.15,11.55,-1.5], [.2,10.45,-1.5], .025, 4);
  s.rod(dark, [.35,10.15,-1.5], [.35,8.95,-1.5], .02, 4);
  s.box(yellow, .35, 8.7, -1.5, .22, .26, .22);

  // 液氧球罐。
  for (const [x, z] of [[6.4,-3.2],[8.5,-3.2]] as const) {
    for (let i = 0; i < 6; i++) {
      const a = i*Math.PI/3;
      s.rod(steel, [x+.78*Math.sin(a),0,z+.78*Math.cos(a)], [x+.7*Math.sin(a),1.15,z+.7*Math.cos(a)], .055, 6);
    }
    s.ball((h: number) => Math.abs(h) < .12 ? red : white, x, 1.35, z, .95, 1, 32);
    s.rod(steel, [x,2.25,z], [x,2.6,z], .05, 6);
  }
  s.rod(teal, [6.4,.35,-2.1], [2.1,.35,-1.9], .09, 8);

  // 总装厂房。高门、竖条和天车轨道说明它能装下整枚火箭。
  s.box(sand, 14.6, 0, -8.6, 6.6, 8.6, 5.4, 1, pale);
  s.box(stone, 14.6, 8.6, -8.6, 7, .4, 5.8, 1, pale);
  s.box(dark, 13.3, 0, -5.86, 2.5, 7.4, .1);
  for (let i = 0; i < 6; i++) s.box(i % 2 ? steel : 0xa9b2d2, 13.3, .15+i*1.2, -5.82, 2.3, 1.12, .12);
  s.box(red, 16.35, 0, -5.86, 1.5, 8.6, .12);
  s.box(yellow, 16.35, 5.6, -5.78, 1.02, 1.02, .1);
  s.box(teal, 10.1, 0, -8.8, 2.6, 3.4, 4.6, 1, 0x57bcc0);
  windows(s, glass, 9.35, .8, -6.46, 3, 2, .75, 1.25, .5, .78);
  for (const [x, h] of [[12.4,1.5],[16.6,2.1]] as const) s.box(steel, x, 9, -8.6, 1.2, h*.5, 1.2, 1, pale);
  s.rod(red, [17.4,9,-8], [17.4,12,-8], .06, 6);

  // 测控塔在右侧收束轮廓。
  s.lathe(white, [[1.05,0],[.72,5.6]], 20.4, -5.4, 0, 28);
  for (const y of [1.6,3.4]) s.lathe(red, [[1.02-.058*y,y],[1.02-.058*y,y+.75]].map(([r, h]) => [r!+.02, h!] as const), 20.4, -5.4, 0, 28);
  s.lathe(steel, [[.72,5.5],[1.5,5.9],[1.5,6.05]], 20.4, -5.4, 0, 28);
  s.lathe(glass, [[1.32,6.05],[1.5,6.95]], 20.4, -5.4, 0, 12, true);
  s.lathe(red, [[1.72,6.95],[1.72,7.15],[.3,7.8],[0,7.8]], 20.4, -5.4, 0, 28);
  s.rod(dark, [20.4,7.8,-5.4], [20.4,9.6,-5.4], .05, 6);

  // 雷达和低矮的机库。
  s.box(steel, -6.4, 0, -9.8, 3.6, 1.6, 2.6, 1, pale);
  windows(s, glass, -7.5, .55, -8.48, 4, 1, .74, 1, .5, .55);
  s.rod(steel, [-6.4,1.6,-9.8], [-6.4,2.6,-9.8], .16, 8);
  const dish: Point[] = [];
  for (let i = 0; i < 24; i++) {
    const a = i*Math.PI/12, u = 1.35*Math.cos(a), v = 1.35*Math.sin(a);
    dish.push([-6.4+u*.86-.35, 3.45+v*.8+u*.2, -9.5+u*.42+v*.42]);
  }
  const hub: Point = [-6.15,3.05,-9.95];
  for (let i = 0; i < 24; i++) s.face(i % 4 === 0 ? steel : white, hub, dish[i]!, dish[(i+1) % 24]!);
  s.rod(red, hub, [-6.95,3.95,-8.85], .045, 5);
  s.ball(yellow, -6.95, 3.95, -8.85, .13, 1, 12);

  // 灯塔立在左前角，红白相间，正好压住画面的前景。
  s.lathe(stone, [[1,0],[1,.45],[.8,.45]], -10, 2.4, 0, 24);
  const shaft = Array.from({ length: 6 }, (_, i) => [.68-.06*i, .45+.72*i] as const);
  s.lathe(h => Math.floor((h-.45)/.72) % 2 ? red : white, shaft, -10, 2.4, 0, 28);
  s.lathe(dark, [[.38,4.05],[.68,4.15],[.68,4.25],[.3,4.25]], -10, 2.4, 0, 24);
  s.lathe(0xffe37a, [[.3,4.25],[.3,4.85]], -10, 2.4, 0, 10, true);
  s.lathe(red, [[.46,4.85],[.05,5.35],[0,5.6]], -10, 2.4, 0, 24);

  // 小车、油桶和人字围栏给出人的尺度。
  for (const [x, z, tone] of [[-2.9,-6.4,yellow],[7.2,-6.3,red],[5.4,1.8,white]] as const) {
    s.box(tone, x, .16, z, 1.15, .3, .5);
    s.box(tone, x-.18, .46, z, .6, .28, .46, .84);
    s.box(glass, x-.18, .5, z+.235, .42, .17, .02);
    for (const w of [-.35,.35]) s.rod(dark, [x+w,.15,z+.28], [x+w,.15,z-.28], .15, 10);
  }
  for (let i = 0; i < 6; i++) s.lathe(i % 2 ? red : teal, [[.2,0],[.2,.55],[0,.55]], 9.4+i*.46, 2.8+(i % 2)*.4, 0, 12);
  for (const x of [10.6,13.9,17.2]) {
    s.rod(steel, [x,0,3.6], [x,2.1,3.6], .05, 6);
    s.rod(steel, [x,2.1,3.6], [x-.5,2.2,3.6], .04, 6);
    s.ball(0xffe37a, x-.5, 2.12, 3.6, .13, .7, 10);
  }
  return s.geometry();
}

/** 检修臂从塔架伸到箭身，离架时向右收回。 */
function serviceArms() {
  const s = solid();
  for (const y of [2.5,4.85,7.2]) {
    for (const z of [-.3,.02]) for (const h of [0,.34]) s.rod(orange, [.66,y+h,z-.4], [2.4,y+h,z-1], .04, 5);
    for (let i = 0; i < 4; i++) {
      const x = .8+i*.42, z = -.42-.14*i;
      s.rod(orange, [x,y,z], [x+.4,y+.34,z-.14], .03, 5);
    }
    s.box(yellow, .82, y-.08, -.38, .34, .5, .5);
  }
  return s.geometry();
}

/** 远处的岛和城市贴着海天线，升空后先于云层落到脚下。 */
function islands() {
  const s = solid(), y = -PIER_HEIGHT;
  const peak = (x: number, z: number, r: number, h: number, seed: number) => {
    const sides = 14, rings = [1,.72,.46,.22,0], points = rings.map((k, i) => Array.from({ length: sides }, (_, j): Point => {
      const a = j/sides*2*Math.PI, wave = 1+.2*Math.sin(j*2.4+seed*3+i)+.12*Math.sin(j*5.1+seed);
      return [x+r*k*wave*Math.sin(a), y-1+h*(1-k)**1.15*(1+(i === 4 ? 0 : .12*Math.sin(j*3+seed*i))), z+r*k*wave*Math.cos(a)];
    }));
    for (let i = 0; i < 4; i++) for (let j = 0; j < sides; j++) {
      const a = points[i]![j]!, b = points[i]![(j+1) % sides]!, c = points[i+1]![(j+1) % sides]!, d = points[i+1]![j]!;
      const tone = i === 0 ? 0xf0cf8a : i === 1 ? 0x58a862 : i === 2 ? 0x3f8a6c : 0xfaf4e4;
      s.face(tone, a, b, c, d);
    }
  };
  peak(-95,-150,42,30,1);
  peak(-150,-190,46,20,2.4);
  peak(-40,-230,30,12,4);
  peak(150,-260,70,34,5.2);
  peak(250,-330,90,26,.7);
  for (const [x, z] of [[-26,-46],[34,-58]] as const) {
    s.box(red, x, y-.2, z, 7, 1.2, 2, 1.12);
    s.box(white, x+1.8, y+1.1, z, 2.1, 1.5, 1.4);
    s.box(dark, x+1.8, y+1.8, z+.72, 1.8, .4, .04);
    s.rod(yellow, [x+2,y+2.6,z], [x+2,y+4.2,z], .28, 10);
    s.rod(steel, [x-1.6,y+1,z], [x-1.6,y+3.6,z], .07, 5);
  }
  return s.geometry();
}

/** 沿日光把实体压平在台面上，得到与造型完全对应的投影。 */
export function flatShadow(sun: THREE.Vector3, height: number, out = new THREE.Matrix4()) {
  const { x, y, z } = sun;
  return out.set(1,-x/y,0,x/y*height, 0,0,0,height, 0,-z/y,1,z/y*height, 0,0,0,1);
}

export function buildLaunchSite(site: THREE.Group, materials: THREE.Material[]) {
  const add = (name: string, geometry: THREE.BufferGeometry, material = toon()) => {
    const mesh = toonMesh(name, geometry, material);
    materials.push(material);
    site.add(mesh);
    return mesh;
  };
  const deck = add("海上发射港", pier());
  add("港口建筑", town());
  add("远岛", islands(), toon({ ink: INK.soft }));
  const arms = add("检修臂", serviceArms());

  // 点火后的蒸汽向台面两侧翻滚。每一团都是受光的球，靠墨线咬合成一片。
  const puff = solid();
  puff.ball(0xffffff, 0, 0, 0, 1, 1, 18);
  const material = toon({ ink: INK.soft });
  const steam = asSolid(new THREE.InstancedMesh(puff.geometry(), material, 46), "导流蒸汽");
  steam.visible = false;
  materials.push(material);
  site.add(steam);
  const matrix = new THREE.Matrix4(), tint = new THREE.Color();
  for (let i = 0; i < steam.count; i++) steam.setColorAt(i, tint.setHex(i % 5 === 0 ? 0xffd9a0 : i % 3 ? 0xfffaf0 : 0xe6ebfb));

  return (altitude: number, lifting: boolean) => {
    const retraction = THREE.MathUtils.smoothstep(altitude, 0, 12);
    arms.position.x = 1.35 * retraction;
    arms.visible = altitude < 60;
    const clear = 1 - THREE.MathUtils.smoothstep(altitude, 160, 620);
    steam.visible = lifting && altitude > .05 && deck.material.opacity > 0 && clear > 0;
    steam.material.opacity = deck.material.opacity * clear;
    if (!steam.visible) return;
    const grow = Math.tanh(Math.sqrt(altitude / 60));
    for (let i = 0; i < steam.count; i++) {
      const a = i*2.39996, lane = (i+.5)/steam.count, side = Math.sin(a) < 0 ? -1 : 1;
      const reach = grow*(1.2+9.5*lane), size = (.45+1.15*Math.abs(Math.sin(i*4.7)))*(.35+.95*grow)*(1-.35*lane);
      matrix.makeScale(size*1.15, size, size).setPosition(
        side*reach*(.55+.45*Math.abs(Math.sin(a))), size*.55+grow*1.5*Math.abs(Math.sin(i*2.1))*(1-lane), reach*.42*Math.cos(a)-.4);
      steam.setMatrixAt(i, matrix);
    }
    steam.instanceMatrix.needsUpdate = true;
  };
}
