import * as THREE from "three";

import { paperLayer } from "./paper";
import { PRINT_UNIT } from "./framing";

const ink = 0x184f60, ivory = 0xfff7df, gold = 0xffd694;
// 日轮在火箭身后。朝它的一面受光，正面居中，背向它的一面转入梅紫。
const wall = { lit: 0xffc79b, front: 0xd98083, shade: 0x9a5674 };
const far = { lit: 0xf7bd9f, front: 0xc97a86, shade: 0x8b5376 };
const dome = { lit: 0xa5dccb, front: 0x55a6a8, shade: 0x357a8c };
export const PIER_HEIGHT = 148 * PRINT_UNIT;

type Layer = ReturnType<typeof paperLayer>;
type Tones = typeof wall;

/** 半圆头的窗洞，底边在 y，总高为 h。 */
function arched(layer: Layer, tone: number, x: number, y: number, w: number, h: number) {
  const r = w/2, points = [x-r,y, x+r,y];
  for (let i=0; i<=12; i++) {
    const a = i*Math.PI/12;
    points.push(x+r*Math.cos(a), y+h-r+r*Math.sin(a));
  }
  layer.face(tone, ...points);
}

/** 侧视的一段体块。只用三种色阶和一道檐口交代厚度，不露顶面。 */
function block(layer: Layer, tones: Tones, x: number, y: number, w: number, h: number, cornice = 4) {
  const side = Math.sign(x+w/2), depth = w*.3;
  layer.rect(tones.front, x,y,w,h);
  layer.rect(tones.shade, side > 0 ? x+w-depth : x, y, depth, h);
  layer.rect(tones.lit, side > 0 ? x : x+w-2.4, y, 2.4, h);
  if (!cornice) return;
  layer.rect(tones.shade, x,y+h-cornice-2.6, w,2.6);
  layer.rect(tones.lit, x-2.5,y+h-cornice, w+5,cornice);
}

/** 塔架、测控塔和灯塔都立在台面以上。高度让过箭头，火箭两侧始终留出天空。 */
function harbourTown() {
  const layer = paperLayer();
  const { rect, line, disc, face } = layer;

  // 勤务塔架贴近火箭，平台伸到箭身旁边为止。
  for (let y=1; y<192; y+=32) {
    line(ink, 71,y, 91,y+31, 1.7);
    line(ink, 91,y, 71,y+31, 1.7);
  }
  rect(ink, 69,0, 4,204);
  rect(ink, 89,0, 4,198);
  rect(0xf08f6b, 69,0, 1.3,204);
  for (const y of [64,128,192]) {
    rect(ink, 49,y, 47,3.4);
    rect(0xffc08f, 49,y+3.4, 47,1.3);
  }
  rect(ink, 80,196, 2,30);
  disc(gold, 81,228, 3.1);

  // 台阶、库房、测控塔与连廊向右逐级展开。
  for (let i=0; i<6; i++) {
    rect(wall.front, 122+i*6,0, 6,8*(i+1));
    rect(wall.lit, 122+i*6,8*(i+1)-1.7, 6,1.7);
  }
  block(layer, wall, 158,0, 92,48);
  for (const x of [178,198,218]) arched(layer, gold, x,14, 8,17);
  block(layer, wall, 262,0, 52,116);
  block(layer, wall, 269,116, 38,30);
  arched(layer, wall.shade, 281,0, 17,38);
  for (const y of [58,82]) arched(layer, gold, 281,y, 7,14);
  // 测控塔顶是观测室的半圆罩，中缝朝向航线。
  const cap = (tone: number, from: number, to: number, r: number) => {
    const points = [288,146];
    for (let i=0; i<=16; i++) {
      const a = from+(to-from)*i/16;
      points.push(288+r*Math.cos(a),146+r*Math.sin(a));
    }
    face(tone,...points);
  };
  cap(dome.front, 0,Math.PI,16);
  cap(dome.shade, 0,Math.PI*.36,16);
  cap(dome.lit, Math.PI*.84,Math.PI,16);
  line(ink, 288,160, 288,176, 1.6);

  block(layer, far, 314,0, 104,64);
  for (const x of [334,360,386]) {
    arched(layer, far.shade, x,8, 17,38);
    arched(layer, 0x6d4569, x+1.6,8, 13,34);
  }
  block(layer, far, 418,0, 40,94);
  block(layer, far, 424,94, 28,16);
  arched(layer, gold, 433,60, 6.5,14);
  line(ink, 438,110, 438,140, 1.6);
  face(0xe45d41, 438,139, 460,133, 438,127);
  block(layer, far, 500,0, 46,31);
  arched(layer, gold, 516,9, 6,12);
  block(layer, far, 588,0, 17,52);

  // 左端只留一座灯塔，给首页标题一侧让出空白。
  block(layer, wall, -206,0, 34,21, 3);
  face(wall.front, -235,0, -211,0, -214,66, -232,66);
  face(wall.shade, -235,0, -227,0, -226,66, -232,66);
  face(wall.lit, -213.4,0, -211,0, -214,66, -216,66);
  rect(wall.lit, -236,66, 26,3.6);
  rect(gold, -229,69.6, 12,11);
  rect(ink, -230,69.6, 1.6,11);
  rect(ink, -217.6,69.6, 1.6,11);
  face(dome.shade, -233,80.6, -213,80.6, -223,92);
  face(dome.front, -223,80.6, -213,80.6, -223,92);
  return layer;
}

/** 高 148 的连片台基只开一个洞。倒影沿同一条水线向下延伸，边缘随水深变淡。 */
export function buildLaunchSite(site: THREE.Group, materials: THREE.Material[]) {
  function bridge(mirror: boolean) {
    const layer = paperLayer();
    const r = mirror ? 128 : 136;
    const y = -148, top = mirror ? -296 : 0;
    const color = mirror ? 0x175c72 : ink;
    const steps = 10, rise = (top-y)/steps, run = 7.7;
    // 两端用石阶沉入水中。升空缩景时不会露出竖直的矩形断面。
    for (let i=0; i<steps; i++) {
      const h = rise*(i+1);
      layer.face(color, -328+run*i,y, -328+run*i,y+h, -328+run*(i+1),y+h, -328+run*(i+1),y);
      layer.face(color, 712-run*(i+1),y, 712-run*(i+1),y+h, 712-run*i,y+h, 712-run*i,y);
    }
    layer.face(color, -251,y, -251,top, -r,top, -r,y);
    layer.face(color, r,y, r,top, 635,top, 635,y);
    for (let i=0; i<96; i++) {
      const a = i*Math.PI/96, b = (i+1)*Math.PI/96;
      const x1 = r*Math.cos(a), x2 = r*Math.cos(b);
      const s = mirror ? -r : r;
      layer.face(color, x1,top, x2,top, x2,y+s*Math.sin(b), x1,y+s*Math.sin(a));
    }
    const body = layer.count();
    if (!mirror) carve(layer);
    const sheet = layer.mesh(mirror ? "拱桥倒影" : "海上发射港", mirror ? -3.1 : -3);
    if (mirror) fadeBelow(sheet.geometry, y, 148, .345);
    else {
      // 上沿背光，贴水处受海面漫反射。细部已有自己的色阶，不参与渐变。
      const pos = sheet.geometry.getAttribute("position"), rgb = sheet.geometry.getAttribute("color");
      const shadow = new THREE.Color(0x1a4a60), reflected = new THREE.Color(0x2f8290);
      const tint = new THREE.Color();
      for (let i=0;i<body;i++) {
        tint.copy(shadow).lerp(reflected, .83*pos.getY(i)/y);
        rgb.setXYZ(i,tint.r,tint.g,tint.b);
      }
    }
    sheet.geometry.scale(PRINT_UNIT, PRINT_UNIT, 1);
    sheet.position.z = mirror ? .92 : 1;
    materials.push(sheet.material);
    site.add(sheet);
    return sheet;
  }
  const underside = bridge(true);
  const deck = bridge(false);

  const town = harbourTown().mesh("港口建筑", -3.05);
  town.geometry.scale(PRINT_UNIT, PRINT_UNIT, 1);
  town.position.z = .96;
  materials.push(town.material);
  site.add(town);

  // 收进平台的夹臂和喷口同色，待发时合成一个干净的剪影。
  const service = paperLayer();
  service.face(ink,-.615,0,-.53,.195,-.155,.19,-.125,0);
  const arms = service.mesh("检修臂",-2);
  arms.position.z = 1.1;
  const plume = paperLayer();
  for(const s of [-1,1]) {
    for(let i=0;i<11;i++) {
      const u=s*(.16+i*.49);
      const r=(.45+.59*Math.sin(i*2.78+s)**2)*(1-i*.029);
      const v=.22*Math.sin(i*2.65+s)-.064*i;
      plume.disc(0xf6c3b4,u,v-.15,r*1.39,r);
      plume.disc(ivory,u,v,r*1.33,r);
    }
  }
  const steam = plume.mesh("导流蒸汽", -1);
  steam.position.z = 1.2;
  materials.push(arms.material);
  site.add(arms, steam);

  return (altitude: number, lifting: boolean) => {
    const opacity = deck.material.opacity;
    underside.material.opacity = opacity * (1 - THREE.MathUtils.smoothstep(altitude, 32, 780));
    const retraction = THREE.MathUtils.smoothstep(altitude, 0, 12);
    arms.position.x = -1.27 * retraction;
    arms.position.y = -.21 * retraction;
    arms.visible = altitude < 12;
    steam.material.opacity = opacity * (1 - THREE.MathUtils.smoothstep(altitude, 36, 620));
    steam.visible = lifting && altitude > .05 && steam.material.opacity > 0;
    if (steam.visible) {
      const rise = 2.25 * Math.tanh(Math.sqrt(altitude / 100));
      steam.position.y = -.14 + .49*rise;
      steam.scale.set(.063+rise*.63, .31+rise*.78, 1);
    }
  };
}

/** 台基正面的檐线、壁龛、石阶和拱腹。全部落在原有剪影以内，拱洞仍只有一个。 */
function carve(layer: Layer) {
  const { rect, face } = layer;
  const lip = 0xf3a98a, course = 0x123f54, niche = 0x15405a, reveal = 0x4a9ba0, tread = 0x67b0ac;
  rect(lip, -251,-3.2, 886,3.2);
  rect(course, -251,-15, 886,3.4);
  for (let i=0; i<10; i++) {
    const h = -148+14.8*(i+1);
    if (i < 9) {
      rect(tread, -328+7.7*i,h-2, 7.7,2);
      rect(tread, 712-7.7*(i+1),h-2, 7.7,2);
    }
  }
  // 日光穿过拱洞，只照亮拱腹这道窄边。
  const glow = [0xffcb98, 0xf6a581, 0xd9807a];
  for (let i=0; i<96; i++) {
    const a = i*Math.PI/96, b = (i+1)*Math.PI/96;
    const ring = (tone: number, inner: number, outer: number) => face(tone,
      inner*Math.cos(a),-148+inner*Math.sin(a), outer*Math.cos(a),-148+outer*Math.sin(a),
      outer*Math.cos(b),-148+outer*Math.sin(b), inner*Math.cos(b),-148+inner*Math.sin(b));
    ring(course, 136,141);
    ring(glow[Math.min(2,Math.floor(3*(1-Math.sin((a+b)/2))))]!, 128,136);
  }
  // 壁龛背向日轮的一侧露出受光的厚度。
  for (const x of [-204,186,242,298,354,410,466,522,578]) {
    const side = Math.sign(x);
    arched(layer, reveal, x,-124, 31,84);
    arched(layer, niche, x-side*2.4,-124, 26,80);
    rect(lip, x-18,-127, 36,2.4);
  }
}

/** 倒影从入水处开始变淡。 */
function fadeBelow(geometry: THREE.BufferGeometry, top: number, depth: number, strength: number) {
  const pos = geometry.getAttribute("position"), rgb = geometry.getAttribute("color");
  const rgba = new THREE.BufferAttribute(new Float32Array(pos.count * 4),4);
  for (let i=0; i<pos.count; i++) {
    const fade = THREE.MathUtils.clamp((top-pos.getY(i))/depth, 0, 1);
    rgba.setXYZW(i, rgb.getX(i), rgb.getY(i), rgb.getZ(i), strength*(1-fade));
  }
  geometry.setAttribute("color",rgba);
}
