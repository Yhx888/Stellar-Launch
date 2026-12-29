import * as THREE from "three";
import { solid, type Point } from "./solid";
import { INK, toon, toonMesh } from "./toon";

const TILE = 260;
const lit = 0xf2eee2, mid = 0xc9c8d6, rust = 0xe8895a, clay = 0xc75c4c;

function random(seed: number) {
  const x = Math.sin(seed*91.7+47.3)*24634.6345;
  return x-Math.floor(x);
}

/** 多面岩块。面片朝向各不相同，明暗自然分开。 */
function rock(s: ReturnType<typeof solid>, tone: number, x: number, y: number, z: number, r: number, h: number, seed: number, sides = 9) {
  const rows = [[1,-.12],[.93,.3],[.62,.72],[.2,1]] as const;
  const ring = rows.map(([k, v], i) => Array.from({ length: sides }, (_, j): Point => {
    const a = j/sides*2*Math.PI, w = 1+.34*(random(seed*13+j)-.5)+.2*(random(seed*7+i*5+j)-.5);
    return [x+r*k*w*Math.sin(a), y+h*v*(1+.16*(random(seed+j*3+i)-.5)), z+r*k*w*Math.cos(a)];
  }));
  for (let i = 0; i < 3; i++) for (let j = 0; j < sides; j++) {
    const k = (j+1) % sides;
    s.face(tone, ring[i]![j]!, ring[i]![k]!, ring[i+1]![k]!, ring[i+1]![j]!);
  }
  s.face(tone, ...ring[3]!);
}

function landscape() {
  const s = solid();
  // 天际线分前后两排，远处的更高更淡。
  for (let i = 0; i < 9; i++) {
    const x = TILE*((i+.2+.6*random(i))/9-.5);
    rock(s, mid, x, 0, -330-90*random(i+3), 26+26*random(i+7), 26+44*random(i+11), i+1, 11);
  }
  for (let i = 0; i < 7; i++) {
    const x = TILE*((i+.3+.4*random(i+20))/7-.5);
    rock(s, lit, x, 0, -150-60*random(i+22), 13+15*random(i+25), 8+17*random(i+27), i+30, 11);
  }
  // 赭红色的天然岩拱回应出发时的桥洞。
  const arch = new THREE.Shape();
  arch.moveTo(-13,-1);
  arch.lineTo(-11.5,6); arch.lineTo(-7,11.6); arch.lineTo(.5,14); arch.lineTo(8,12.4); arch.lineTo(12.5,7); arch.lineTo(15,-1);
  arch.lineTo(8.6,-1); arch.lineTo(7.4,4.6); arch.lineTo(3.8,8.3); arch.lineTo(-.6,8.9); arch.lineTo(-4.4,6.6); arch.lineTo(-6.3,2.8); arch.lineTo(-6.8,-1);
  arch.closePath();
  const span = solid();
  span.extrude(rust, arch, -4, 8, 1, clay);
  const g = span.geometry(), p = g.getAttribute("position"), n = g.getAttribute("normal"), c = g.getAttribute("color");
  const out = new THREE.BufferGeometry();
  const base = s;
  for (const [x, z, r, h, seed] of [[41,-37,5.6,4.6,50],[24,-41,4.6,3.4,51],[47,-31,3,2,52]] as const) rock(base, clay, x, 0, z, r, h, seed);
  // 近处的碎石避开火箭正下方。
  for (let i = 0; i < 46; i++) {
    const front = i % 6 === 0, x = TILE*(random(i+60)-.5), z = front ? 5+4*random(i+61) : -5-46*random(i+62)**1.3;
    const r = (.18+1.1*random(i+63)**3)*(front ? .6 : 1+.02*Math.abs(z));
    if (Math.abs(x) < 4+r && z > -6) continue;
    rock(base, i % 5 ? lit : rust, x, 0, z, r, r*(.6+.5*random(i+64)), i+70, 7);
  }
  const rocks = base.geometry();
  const merge = (name: string, extra: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, shift: boolean) => {
    const own = rocks.getAttribute(name), data = new Float32Array((own.count+extra.count)*3);
    data.set(own.array as Float32Array);
    for (let i = 0; i < extra.count; i++) {
      const k = (own.count+i)*3;
      data[k] = extra.getX(i)+(shift ? 33 : 0);
      data[k+1] = extra.getY(i);
      data[k+2] = extra.getZ(i)-(shift ? 40 : 0);
    }
    out.setAttribute(name, new THREE.BufferAttribute(data, 3));
  };
  merge("position", p, true);
  merge("normal", n, false);
  merge("color", c, false);
  g.dispose();
  rocks.dispose();
  return out;
}

/** 着陆点四周的实体地貌。按月面弧长循环，横移时从脚下掠过。 */
export function buildMoonSite() {
  const group = new THREE.Group(), material = toon({ ink: INK.heavy });
  group.name = "月面地貌";
  const geometry = landscape();
  for (let i = -1; i <= 1; i++) {
    const tile = toonMesh("月岩", geometry, material);
    tile.position.x = i*TILE;
    group.add(tile);
  }
  return {
    group,
    /** along 为沿月面走过的弧长，单位十米。 */
    update(along: number, clearance: number, shown: number) {
      const near = shown*(1-THREE.MathUtils.smoothstep(clearance, 9_000, 16_000));
      group.visible = near > 0;
      material.opacity = near;
      group.children.forEach((tile, i) => { tile.position.x = (i-1)*TILE-(along-TILE*Math.round(along/TILE)); });
    }
  };
}
