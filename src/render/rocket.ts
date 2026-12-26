import type { RocketStageConfig, Vector2 } from "../simulation/types";
import { PRINT_UNIT, STAGE_GAP, STAGE_HEIGHTS, rocketVisualCenterY, stageBottomY } from "./framing";
import { paperLayer } from "./paper";

const plum = 0x184f60, gold = 0xffc784, coral = 0xe45d41, ivory = 0xfff7df;

export function rocketSection(stage: RocketStageConfig, index: number) {
  const { face, rect, disc, line, mesh } = paperLayer();
  const h = STAGE_HEIGHTS[index]! + STAGE_GAP;
  const u = PRINT_UNIT, r = 19*u;
  // 细节全在象牙白轮廓内。把接缝画在真实分级位置，拆开时不会把识别标记截断。
  const band = (y: number, thickness: number, color: number) => rect(color,-r,y,2*r,thickness*u);
  if (index === 0) {
    face(plum,-18*u,0,18*u,0,13*u,24*u,-13*u,24*u);
    rect(ivory,-r,24*u,2*r,h-24*u);
    for (const s of [-1,1]) {
      face(ivory,18*u*s,h-.01,37*u*s,47*u,39*u*s,6*u,18*u*s,20*u);
      line(plum,s*18*u,62*u,s*18*u,24*u,1.4*u);
      line(plum,s*18*u,62*u,s*12*u,68*u,1.4*u);
    }
    band(h-2*u,2,plum);
    rect(coral,-7*u,30*u,14*u,3*u);
  } else if (index === 1) {
    rect(ivory,-r,0,2*r,h);
    band(2*u,1.5,coral);
    band(h-2*u,2,plum);
    rect(plum,-1*u,22*u,2*u,20*u);
  } else {
    const peak = 2 * rocketVisualCenterY(0) - stageBottomY(index);
    rect(ivory,-r,0,2*r,peak-48*u);
    const nose: number[] = [];
    for (let i=-20; i<=20; i++) {
      const t = Math.abs(i/20);
      nose.push(Math.sign(i)*r*t*(2-t), peak-(54*t-6*t*t)*u);
    }
    face(ivory,...nose);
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

/** 装配时收集各级独有的轮廓点。触月前每帧只需做一次法向投影。 */
export function lunarOutlines(sections: ReturnType<typeof rocketSection>[], gear: ReturnType<typeof landingGear>) {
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
    if (stage === 2) add(gear,stage);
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
  const { line, rect, mesh } = paperLayer();
  for (const s of [-1, 1]) {
    line(gold,s*.329,.88,s*.83,.063,.047);
    line(coral,s*.44,.268,s*.698,.268,.051);
    rect(plum,s*.84-.147,0,.294,.073);
    rect(coral,s*.84-.147,.03,.294,.043);
  }
  const gear = mesh("着陆腿", 3, false);
  gear.visible = false;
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
