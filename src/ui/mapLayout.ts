import type { FlightScene } from "../render/scene";
import { labelFits } from "../render/framing";
import { EARTH, MOON, moonPosition } from "../simulation/physics";
import type { FlightState, Vector2 } from "../simulation/types";
import type { MapEvent, MapReadings } from "./mapReadings";

type Apsis = ReturnType<FlightScene["mapMarker"]>;
type Tag = Vector2 & { text: string; anchor?: Vector2 };
type Direction = Vector2 & { angle: number };
interface Box extends Vector2 { w: number; h: number; gap?: number }

/** 标注沿用画布的 CSS 像素。按固定字号预留包围盒，避免每帧读 DOM 打断绘制。 */
export function mapLayout(view: FlightScene["cameraInfo"], state: FlightState, data: MapReadings, ap?: Apsis, pe?: Apsis) {
  const { width, height, pixels, metres, offsetX, offsetY } = view;
  const cx = width/2, cy = height/2, scale = pixels/metres;
  const screen = (p: Vector2) => ({ x: offsetX + p.x*scale, y: offsetY - p.y*scale });
  const inside = (p: Vector2) => p.x >= 0 && p.x <= width && p.y >= 0 && p.y <= height;
  const ship = screen(state.position);
  const boxes: Box[] = [];
  const disc = view.encounterDisc;
  if (view.burnContact) boxes.push({ ...view.burnContact,w:6,h:6 });
  // 比较矩形到圆心的最近、最远距离，放大到月面附近时仍可在圆内排字。
  const clearDisc = (x: number, y: number, w: number, h: number) => {
    if (!disc) return true;
    const a = Math.abs(x-disc.x), b = Math.abs(y-disc.y);
    return Math.hypot(Math.max(0,a-w),Math.max(0,b-h)) >= disc.radius+3 ||
      Math.hypot(a+w,b+h) <= disc.radius-3;
  };
  const clear = (x: number, y: number, w: number, h: number) =>
    labelFits(width,height,!!view.lessonMode,x,y,w,h) && clearDisc(x,y,w,h) &&
    boxes.every(b => Math.abs(x-b.x) >= b.w+w+5 || Math.abs(y-b.y) >= b.h+h+(b.gap ?? 5));
  for (const mark of [ap, pe]) if (mark) {
    boxes.push({ x: mark.x + mark.labelOffset, y: mark.y + mark.labelDy, w: 71, h: 13, gap: 3 });
    boxes.push({ ...mark, w: 4, h: 4 });
  }

  let vector: Direction | undefined, bearing: Direction | undefined;
  const labels: Partial<Record<"ship" | "arrival" | "impact" | "earth" | "moon", Tag>> = {};
  function place(key: "ship" | "arrival" | "impact", p: Vector2, w: number, text: string,
    pin?: Vector2, kind?: MapEvent["kind"]) {
    const put = (x: number,y: number) => {
      boxes.push({ x,y,w,h:12 });
      labels[key] = { x,y,text,anchor:pin };
    };
    // 近圆轨道的预计撞地点会快速绕到另一侧。标签优先放进环内，事件点仍随真实落点移动。
    const r = EARTH.radius*scale;
    if (kind === "earth-impact" && r >= 90 && r < .27*height) {
      const x = Math.max(p.x-w-64,Math.min(p.x+w+64,offsetX));
      const circular = state.orbit.eccentricity < .12;
      const y = offsetY + (!circular && p.y < offsetY-.4*r ? -.5 : .5)*r;
      if ((circular || Math.abs(y-p.y) <= 96) && clear(x,y,w,12) && !view.overlapsPath(x,y,w+3,17)) return put(x,y);
    }
    // 双弧之间的空隙会缓慢变窄。以同一高度横向微调，避免读数在交会圆两侧切换。
    if (kind === "flyby" && disc) {
      const y = p.y-74, side = p.x < cx ? 1 : -1;
      for (let dx=w-18; dx>=w-34; dx-=2) {
        const x = p.x+side*dx;
        if (clear(x,y,w,12) && !view.overlapsPath(x,y,w,15)) return put(x,y);
      }
    }
    const options = [[0,-35], [0,35], [w+22,0], [-w-22,0], [w+17,35], [-w-17,35],
      [w+17,-35], [-w-17,-35], [w+27,-35], [-w-27,-35], [w+48,0], [-w-48,0], [w+48,22], [-w-48,22],
      [w+48,-22], [-w-48,-22], [0,42], [0,-42], [w/3,42], [-w/3,42],
      [w/3,-48], [-w/3,-48], [0,66], [0,-66], [w+24,66], [-w-24,66],
      [w+24,-66], [-w-24,-66], [.8*w,-72], [-.8*w,-72], [.8*w,72], [-.8*w,72], [0,96], [0,-96],
      [258 + w - p.x, height - 150 - p.y]] as const;
    let fallback: Vector2 | undefined;
    for (const [dx,dy] of options) {
      const x = p.x+dx, y = p.y+dy;
      if (Math.abs(dx) > w+64 || Math.abs(dy) > 96 || !clear(x,y,w,12)) continue;
      fallback ??= { x,y };
      if (view.overlapsPath(x,y,w+3,17)) continue;
      fallback = { x,y };
      break;
    }
    if (fallback) put(fallback.x,fallback.y);
  }

  const onScreen = inside(ship);
  if (onScreen) {
    boxes.push({ ...ship, w: 15, h: 16 });
    if (data.direction !== undefined) {
      const angle = -data.direction;
      const dx = Math.cos(angle), dy = Math.sin(angle);
      vector = { x: ship.x + 20*dx, y: ship.y + 20*dy, angle };
      boxes.push({ x: ship.x+44*dx, y: ship.y+44*dy, w: Math.abs(24*dx)+4, h: Math.abs(24*dy)+4 });
    }
  } else {
    const dx = ship.x-cx, dy = ship.y-cy;
    const t = Math.min((cx-49)/Math.abs(dx), (cy-24)/Math.abs(dy));
    for (let i=0; i<20; i++) {
      const x = cx + dx*t*(1-i/20), y = cy + dy*t*(1-i/20);
      if (!clear(x,y,40,13)) continue;
      bearing = { x,y,angle:Math.atan2(dy,dx) };
      boxes.push({ x,y,w:40,h:13 });
      break;
    }
  }

  function event(key: "arrival" | "impact", e?: MapEvent) {
    if (!e) return;
    const p = screen(e.point);
    if (inside(p)) {
      const pin = Math.hypot(p.x - ship.x,p.y - ship.y) > 18 ? p : undefined;
      // 12px 的掠月标签含四位距离与时分秒时预留 164px，每多一位再加 8px。
      const half = e.kind === "flyby" ? 82+4*Math.max(0,e.label.length-21) : 65;
      place(key, p, half, e.label, pin,e.kind);
    }
  }
  event("arrival", data.event);
  if (data.impact !== data.event) event("impact", data.impact);
  if (onScreen) {
    const p = vector ? { x: ship.x + 68*Math.cos(vector.angle), y: ship.y + 68*Math.sin(vector.angle) } : ship;
    const source = state.landed || view.follow === 1 ? "相对月球" : view.follow > 0 ? "图上速度" : "地心速度";
    place("ship",p,68,source + " " + data.speedLabel);
  }

  function body(key: "earth" | "moon", center: Vector2, radius: number) {
    const r = scale * radius, dx = cx-center.x, dy = cy-center.y;
    const d = Math.hypot(dx,dy);
    if (d > r + Math.hypot(cx,cy)) return;
    if (r < 42 && !labelFits(width,height,!!view.lessonMode,center.x,center.y,0,0)) return;
    const sameSpeed = !!labels.ship && Math.abs(data[key].speed-data.speed) < .005;
    const full = data[key].label;
    // 天体没有引线。先省略附带的相对速度，再让读数消隐，不能挪到另一颗星体或轨迹上。
    for (const w of sameSpeed ? [71] : [105,71]) {
      const tryAt = (x: number,y: number) => {
        if (!clear(x,y,w,12) || view.overlapsPath(x,y,w+3,17)) return false;
        boxes.push({ x,y,w,h:12 });
        labels[key] = { x,y,text:w === 105 ? full : full.slice(0,full.lastIndexOf(" · ")) };
        return true;
      };
      if (r >= .27*height && d > 1) {
        // 低空的球心常在屏外。沿朝向镜头的地平线寻找相邻空位。
        const nx = dx/d, ny = dy/d;
        for (const side of [0,w+22,-w-22]) {
          for (const inset of [44,80,24,-24,-40]) {
            if (tryAt(center.x+(r-inset)*nx-side*ny,center.y+(r-inset)*ny+side*nx)) return;
          }
        }
      }
      if (!inside(center)) continue;
      // 小圆盘上不盖文字，近圆轨道则可利用环内的空白。
      for (const shift of [0,-4,4,-6,6,-12,12,-24,24,-36,36]) {
        const x = center.x+shift, y = center.y;
        if (tryAt(x,y+r+23)) return;
        if (r >= 48) {
          for (const fraction of [0,.25,-.25,.42,-.42,.55,-.55,.72,-.72,.83,-.83]) {
            if (tryAt(x,y+fraction*r)) return;
          }
        }
        if (tryAt(x,y-r-23)) return;
      }
    }
  }
  body("moon", screen(moonPosition(state.elapsed, state.gravityModel)), MOON.radius);
  body("earth", { x: offsetX, y: offsetY }, EARTH.radius);
  return { labels, vector, bearing };
}
