import type { FlightScene } from "../render/scene";
import { EARTH, MOON, moonPosition } from "../simulation/physics";
import type { FlightState, Vector2 } from "../simulation/types";
import type { MapEvent, MapReadings } from "./mapReadings";

type Apsis = ReturnType<FlightScene["mapMarker"]>;
type Tag = Vector2 & { text: string; anchor?: Vector2 };
type Direction = Vector2 & { angle: number };
interface Box extends Vector2 { w: number; h: number }

/** 标注沿用画布的 CSS 像素。按固定字号预留包围盒，避免每帧读 DOM 打断绘制。 */
export function mapLayout(view: FlightScene["cameraInfo"], state: FlightState, data: MapReadings, ap?: Apsis, pe?: Apsis) {
  const { width, height, pixels, metres, offsetX, offsetY } = view;
  const cx = width/2, cy = height/2, scale = pixels/metres;
  const screen = (p: Vector2) => ({ x: offsetX + p.x*scale, y: offsetY - p.y*scale });
  const inside = (p: Vector2) => p.x >= 0 && p.x <= width && p.y >= 0 && p.y <= height;
  const ship = screen(state.position);
  // 为各角的固定仪表、标题和通知留白。坐标为盒中心，w、h 为半宽和半高。
  const boxes: Box[] = [
    { x: 0, y: cy, w: 226, h: cy }, { x: 0, y: height, w: 278, h: 182 },
    { x: cx, y: 0, w: 190, h: 119 }, { x: width, y: 0, w: 285, h: 174 },
    { x: width, y: 185, w: 93, h: 185 }, { x: width, y: height, w: width < 1360 ? 270 : 320, h: 206 }
  ];
  const clear = (x: number, y: number, w: number, h: number) =>
    x >= w+8 && x <= width-w-8 && y >= h+8 && y <= height-h-8 &&
    boxes.every(b => Math.abs(x-b.x) >= b.w+w+5 || Math.abs(y-b.y) >= b.h+h+5);
  for (const mark of [ap, pe]) if (mark) {
    boxes.push({ x: mark.x + mark.labelOffset, y: mark.y + (mark.above ? -28 : 28), w: 71, h: 13 });
    boxes.push({ ...mark, w: 4, h: 4 });
  }

  let vector: Direction | undefined, bearing: Direction | undefined;
  const labels: Partial<Record<"ship" | "arrival" | "impact" | "earth" | "moon", Tag>> = {};
  function place(key: keyof typeof labels, p: Vector2, w: number, text: string, pin?: Vector2) {
    const options = [[0,-35], [0,35], [w+22,0], [-w-22,0], [w+17,35], [-w-17,35],
      [w+17,-35], [-w-17,-35], [w+48,0], [-w-48,0], [w+48,22], [-w-48,22],
      [w+48,-22], [-w-48,-22], [0,66], [0,-66]] as const;
    let fallback: Vector2 | undefined;
    for (const [dx,dy] of options) {
      const x = p.x+dx, y = p.y+dy;
      if (!clear(x,y,w,12)) continue;
      fallback ??= { x,y };
      if (view.overlapsPath(x,y,w+3,17)) continue;
      fallback = { x,y };
      break;
    }
    if (!fallback) return;
    boxes.push({ ...fallback,w,h:12 });
    labels[key] = { ...fallback,text,anchor:pin };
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
      place(key, p, e.kind === "flyby" ? 94 : 65, e.label, pin);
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
    // 全景紧靠天体下缘，低空则沿可见地平线排字，不能拿屏外球心当作锚点。
    const inset = Math.min(r, 60);
    const rim = r < .27*height || d < 1 ? { x:center.x,y:center.y+r+58 } :
      { x:center.x+(r-inset)*dx/d, y:center.y+(r-inset)*dy/d };
    const sameSpeed = !!labels.ship && Math.abs(data[key].speed-data.speed) < .005;
    const text = sameSpeed ? data[key].label.slice(0,data[key].label.lastIndexOf(" · ")) : data[key].label;
    const half = sameSpeed ? 71 : 105;
    if (inside(rim)) place(key,rim,half,text);
    if (!labels[key] && inside(center)) place(key,center,half,text);
  }
  body("moon", screen(moonPosition(state.elapsed)), MOON.radius);
  body("earth", { x: offsetX, y: offsetY }, EARTH.radius);
  return { labels, vector, bearing };
}
