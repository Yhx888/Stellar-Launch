import * as THREE from "three";

import { paperLayer } from "./paper";
import { PRINT_UNIT } from "./framing";

const ink = 0x184f60, ivory = 0xfff7df;
export const PIER_HEIGHT = 148 * PRINT_UNIT;

/** 高 148 的连片台基只开一个洞。倒影沿同一条水线向下延伸，边缘随水深变淡。 */
export function buildLaunchSite(site: THREE.Group, materials: THREE.Material[]) {
  function bridge(mirror: boolean) {
    const layer = paperLayer();
    const r = mirror ? 128 : 136;
    const y = -148, top = mirror ? -296 : 0;
    const color = mirror ? 0x175c72 : ink;
    layer.face(color, -328,y, -251,top, -r,top, -r,y);
    // 远端缓坡在升空缩景时沉入海面，不留下竖直的矩形断面。
    layer.face(color, r,y, r,top, 635,top, 712,y);
    for (let i=0; i<96; i++) {
      const a = i*Math.PI/96, b = (i+1)*Math.PI/96;
      const x1 = r*Math.cos(a), x2 = r*Math.cos(b);
      const s = mirror ? -r : r;
      layer.face(color, x1,top, x2,top, x2,y+s*Math.sin(b), x1,y+s*Math.sin(a));
    }
    const sheet = layer.mesh(mirror ? "拱桥倒影" : "海上发射港", mirror ? -3.1 : -3);
    if (mirror) {
      const pos = sheet.geometry.getAttribute("position");
      const rgb = sheet.geometry.getAttribute("color");
      const rgba = new THREE.BufferAttribute(new Float32Array(pos.count * 4),4);
      for (let i=0; i<pos.count; i++) {
        const fade = (y-pos.getY(i))/148;
        rgba.setXYZW(i, rgb.getX(i), rgb.getY(i), rgb.getZ(i), .345*(1-fade));
      }
      sheet.geometry.setAttribute("color",rgba);
    } else {
      // 上沿背光，贴水处受海面漫反射。保持同一个扁平剪影。
      const pos = sheet.geometry.getAttribute("position"), rgb = sheet.geometry.getAttribute("color");
      const shadow = new THREE.Color(0x143e50), reflected = new THREE.Color(0x206278);
      const tint = new THREE.Color();
      for (let i=0;i<pos.count;i++) {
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
      plume.disc(0xffe2c0,u,v-.15,r*1.39,r);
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
