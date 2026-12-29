import * as THREE from "three";
import { solid } from "./solid";
import { INK, asSolid, toon } from "./toon";

const TRACK = 1500, COUNT = 84, PUFFS = 260;

function random(seed: number) {
  const x = Math.sin(seed*127.1+311.7)*43758.5453;
  return x-Math.floor(x);
}

/** 几团球叠成一朵积云，底部压平。 */
function cumulus(kind: number) {
  const s = solid(), n = 7+kind;
  for (let i = 0; i < n; i++) {
    const t = i/(n-1)*2-1, r = (.34+.42*(1-t*t))*(.82+.3*random(kind*17+i));
    s.ball(0xffffff, t*1.25, r*.55, .34*(random(kind*31+i)-.5), r, .82, 16);
  }
  s.lathe(0xffffff, [[0,-.12],[1.2,-.06],[1.42,.12],[1.2,.3],[0,.3]], 0, 0, 0, 20);
  return s.geometry();
}

/** 云停在固定的高度和远近，火箭穿过时由透视产生视差。横向按固定间距循环，远航时不会飞出云区。 */
export function buildClouds() {
  const group = new THREE.Group();
  group.name = "云层";
  const seeds = Array.from({ length: COUNT }, (_, i) => {
    const far = random(i*3.1), y = i < 26 ? 8+46*random(i+.4) : 50+1250*random(i*1.7)**1.25;
    // 近地的云推得更远，不遮住发射场。
    const z = i < 26 ? -150-330*far : -60-460*far**1.4;
    const size = (i < 26 ? 9+15*random(i*5.3) : 14+44*random(i*5.3))*(.55+.5*far);
    return { x: TRACK*(random(i*7.9)-.5), y, z, size, kind: i % 3 };
  });
  const material = toon({ ink: INK.soft, depth: .5 });
  const kinds = [0,1,2].map(kind => {
    const mesh = asSolid(new THREE.InstancedMesh(cumulus(kind), material, COUNT/3), "积云");
    group.add(mesh);
    return mesh;
  });
  const matrix = new THREE.Matrix4();
  return {
    group,
    update(x: number, altitude: number, shown: number) {
      group.visible = shown > 0 && altitude < 16_000;
      if (!group.visible) return;
      material.opacity = shown * (1-THREE.MathUtils.smoothstep(altitude, 13_000, 16_000));
      const used = [0,0,0];
      for (const seed of seeds) {
        const wrapped = seed.x-x-TRACK*Math.round((seed.x-x)/TRACK);
        matrix.makeScale(seed.size, seed.size*.8, seed.size*.7).setPosition(x+wrapped, seed.y, seed.z);
        kinds[seed.kind]!.setMatrixAt(used[seed.kind]!++, matrix);
      }
      for (const mesh of kinds) mesh.instanceMatrix.needsUpdate = true;
    }
  };
}

/** 稠密大气里的尾烟。按真实飞过的位置逐团留下，暂停时不变，倒退或重发时清空。 */
export function buildPlume() {
  const ball = solid();
  ball.ball(0xffffff, 0, 0, 0, 1, 1, 16);
  const mesh = asSolid(new THREE.InstancedMesh(ball.geometry(), toon({ ink: INK.soft, depth: .6 }), PUFFS), "尾烟");
  const puffs: { x: number; y: number; born: number; seed: number }[] = [];
  const matrix = new THREE.Matrix4(), tint = new THREE.Color();
  let last = -Infinity, count = 0;
  const reset = () => { puffs.length = 0; last = -Infinity; count = 0; mesh.visible = false; };
  reset();
  return {
    mesh, reset,
    /** x、y 是喷口位置，单位为十米。 */
    update(x: number, y: number, now: number, burning: boolean, altitude: number, shown: number) {
      if (now < last) reset();
      const tail = puffs.at(-1);
      if (burning && altitude > 6 && altitude < 22_000) {
        const gap = tail ? Math.hypot(x-tail.x, y-tail.y) : Infinity;
        const steps = tail ? Math.min(12, Math.ceil(gap/.85)) : 1;
        for (let i = 1; i <= steps; i++) {
          const t = tail ? i/steps : 1;
          puffs.push({ x: tail ? tail.x+(x-tail.x)*t : x, y: tail ? tail.y+(y-tail.y)*t : y, born: now, seed: count++ });
        }
      }
      last = now;
      while (puffs.length > PUFFS || (puffs[0] && now-puffs[0].born > 9)) puffs.shift();
      mesh.visible = shown > 0 && puffs.length > 0;
      if (!mesh.visible) return;
      (mesh.material as THREE.ShaderMaterial).opacity = shown;
      mesh.count = puffs.length;
      puffs.forEach((p, i) => {
        // 烟团随离开喷口的距离膨胀，低速悬停时再按时间慢慢散开。
        const age = now-p.born, far = Math.hypot(x-p.x, y-p.y), n = random(p.seed);
        const swell = 1-Math.exp(-Math.max(age*1.6, (far-1.6)*.2));
        const size = Math.max(0, .34+1.35*swell)*(.62+.7*n)*(1-THREE.MathUtils.smoothstep(age, 5, 9))*(far < 1.7 ? .01 : 1);
        const drift = .95*swell*(n-.5)*2;
        matrix.makeScale(size, size, size).setPosition(p.x+drift, p.y, .9*swell*(random(p.seed+.5)-.5)*2-.4);
        mesh.setMatrixAt(i, matrix);
        mesh.setColorAt(i, tint.setHex(far < 3 ? 0xffc23e : far < 4.6 ? 0xff9a52 : n < .3 ? 0xdfe5f8 : 0xfff9ee));
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  };
}
