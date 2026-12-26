import type { FlightState, Vector2 } from "../simulation/types";
import { EARTH, MOON, distanceToMoonSurface } from "../simulation/physics";
import { magnitude, normalize } from "../simulation/vector";

export const EARTH_RADIUS = 63.71;
export const MAP_SCALE = EARTH_RADIUS / EARTH.radius;
export const STAGE_HEIGHTS = [2.6, 2.1, 1.65];
export const STAGE_GAP = 0.07;
const FLAME_HALF_HEIGHT = 1.2;
// 级段模型的一个单位对应十米。箭体、分离物、发射台与轨迹只做一次米制换算。
export const MODEL_SCALE = 10 * MAP_SCALE;
export const ROCKET_VIEW_METRES = 320;
export const ROCKET_VIEW_HEIGHT = ROCKET_VIEW_METRES * MAP_SCALE;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
function smoothstep(value: number, min: number, max: number) {
  const t = clamp((value - min) / (max - min), 0, 1);
  return t * t * (3 - 2 * t);
}

/** 在地面主动拉远时，仪表、轨迹和大气要一起从日景变成深空配色。 */
export function daylightOpacity(altitude: number, span: number) {
  return (1 - smoothstep(altitude, 0, 58_000)) * (1 - smoothstep(span, 35_000, 750_000));
}

export class LunarCameraRoll {
  private tilt?: number;

  update(tilt: number, clearance: number): number {
    if (clearance >= 115_000) {
      this.reset();
      return 0;
    }
    // atan2 在月心正下方回绕整圈。先取与前帧最近的等价角，再按高度加权，避免镜头翻转。
    const turn = 2 * Math.PI;
    this.tilt = tilt + turn * Math.round(((this.tilt ?? tilt) - tilt) / turn);
    return this.tilt * (1 - smoothstep(clearance, 6_000, 115_000));
  }

  reset(): void {
    this.tilt = undefined;
  }
}

/** 全局地图箭头随视野线性缩放，保持克制的小尺寸 */
export function mapArrowScale(viewHeight: number): number {
  return viewHeight * 0.006;
}

export function mapApsides(points: readonly Vector2[], orbit: Pick<FlightState["orbit"], "apoapsis" | "periapsis">) {
  let ap: Vector2 | undefined;
  let pe: Vector2 | undefined;
  let highest = -Infinity;
  let lowest = Infinity;
  for (const point of points) {
    const altitude = magnitude(point) - EARTH.radius;
    if (altitude > highest) { highest = altitude; ap = point; }
    if (altitude < lowest) { lowest = altitude; pe = point; }
  }
  // 撞击和月球换段后，地心二体根数给出的拱点可能根本不在这段轨迹上。
  return {
    ap: Math.abs(highest - orbit.apoapsis) < 500 ? ap : undefined,
    pe: orbit.periapsis > 0 && Math.abs(lowest - orbit.periapsis) < 500 ? pe : undefined
  };
}

export function mapViewHeightForPrediction(
  anchor: Vector2,
  points: readonly Vector2[],
  aspect: number
): number {
  const safeAspect = Math.max(0.5, aspect);
  // 由弧线本身决定尺度，否则千米级的弹道在地球全景中会缩成一个像素。
  let needed = 0.006;
  for (const point of points) {
    needed = Math.max(needed, Math.abs(point.y - anchor.y), Math.abs(point.x - anchor.x) / safeAspect);
  }
  return Math.min(2 * needed * 1.15, 2_600);
}

/** 标签坐标取中心点和半宽高。驾驶台和工具栏只占局部，平移时仍可利用其余边缘。 */
export function labelFits(width: number, height: number, classroom: boolean,
  x: number, y: number, w: number, h: number): boolean {
  if (x - w < 258 || y - h < 8 || x + w > width - 8 || y + h > height - 8) return false;
  if (Math.abs(x - width/2) < 212 + w && y + h > height - 138) return false;
  const side = classroom ? clamp(.23 * width, 256, 314) + 24 : 96;
  return x + w <= width - side || y - h >= (classroom ? 634 : 333);
}

/** 自动取景以火箭为中心，给仪表、驾驶台和关键标注留白。 */
export function fitTrajectoryView(
  target: Vector2, points: readonly Vector2[], width: number, height: number, minimum: number, map: boolean,
  groundMargin = 70
) {
  const side = width < 1360 ? 278 : 386;
  const top = 142;
  const bottom = map ? top : groundMargin;
  const usableWidth = Math.max(1, width - side * 2);
  const usableHeight = Math.max(1, height - top - bottom);
  let left = target.x, right = target.x, low = target.y, high = target.y, farthest = 0;
  for (const p of points) {
    farthest = Math.max(farthest, p.x*p.x + p.y*p.y);
    left = Math.min(left, p.x);
    right = Math.max(right, p.x);
    low = Math.min(low, p.y);
    high = Math.max(high, p.y);
  }
  if (map) {
    const dx = Math.max(right - target.x, target.x - left);
    const dy = Math.max(high - target.y, target.y - low);
    // 飞行弧逐渐伸向月球轨道时，提前为预报时刻的月盘留出余量。
    // 按弧长范围和地心距离连续变化，不能因交会标注刚好出现而突然拉远。
    const moon = MOON.radius * MAP_SCALE;
    const reach = smoothstep(Math.sqrt(farthest), 2*EARTH_RADIUS, (MOON.orbitRadius-MOON.radius)*MAP_SCALE);
    const room = .6*moon * reach * smoothstep(Math.max(dx,dy), 1.5*moon, 6*moon);
    return { center: target, height: Math.max(minimum,
      2 * height * (dx+room) / usableWidth, 2 * height * (dy+room) / usableHeight) };
  }
  const scale = Math.max(minimum / height, (right - left) / usableWidth, (high - low) / usableHeight);
  const center = {
    x: clamp(target.x, right - scale * usableWidth / 2, left + scale * usableWidth / 2),
    y: clamp(target.y, high - scale * (height / 2 - top), low + scale * (height / 2 - bottom))
  };
  return { center, height: scale * height };
}

export function launchSiteOpacity(altitude: number): number {
  return 1 - smoothstep(altitude, 2_000, 15_000);
}

/** 当前级底部相对 rocket group 原点的 Y 偏移；渲染时以此把可见箭体底部锚定到投影点 */
export function stageBottomY(currentStage: number): number {
  return STAGE_HEIGHTS
    .slice(0, Math.max(0, currentStage))
    .reduce((sum, height) => sum + height + STAGE_GAP, 0);
}

export function flameMountY(heights: number[], currentStage: number, scale = 1): number {
  const stageBottom = heights
    .slice(0, Math.max(0, currentStage))
    .reduce((sum, height) => sum + height + STAGE_GAP, 0);
  return stageBottom - FLAME_HALF_HEIGHT * scale;
}

/** 可见火箭的几何中心相对于 rocket group 原点的 Y 偏移 */
export function rocketVisualCenterY(currentStage: number): number {
  const stageBottom = STAGE_HEIGHTS
    .slice(0, currentStage)
    .reduce((sum, h) => sum + h + STAGE_GAP, 0);
  const totalTop = STAGE_HEIGHTS.reduce((sum, h) => sum + h + STAGE_GAP, 0) + 0.58 + 0.625;
  return (stageBottom + totalTop) / 2;
}


// 单拱版画的母稿以 234 单位表示整枚火箭，港口和倒影与它共用一把尺。
export const PRINT_UNIT = 2 * rocketVisualCenterY(0) / 234;

export function mapHeight(
  state: FlightState, anchor: Vector2, points: readonly Vector2[], width: number, height: number,
  previous: FlightState | undefined, previousHeight: number, delta: number, encounter?: Vector2
): number {
  const minimum = mapViewHeightForPrediction(anchor, points, width / Math.max(1, height));
  // 近圆化的最后几秒，轨迹会从短弧展开成整圈，提前为地球留出位置。
  const circularizing = smoothstep(state.orbit.periapsis, -3_200_000, -600_000)
    * (1 - smoothstep(state.altitude, 300_000, 1_500_000));
  const fullOrbit = 4 * EARTH_RADIUS * height / Math.max(1, Math.min(height - 284, width - (width < 1360 ? 556 : 772)));
  let target = fitTrajectoryView(anchor, points, width, height, Math.max(minimum, fullOrbit * circularizing), true).height;
  if (encounter) {
    const radius = MOON.radius * MAP_SCALE;
    const dx = Math.abs(encounter.x-anchor.x), dy = Math.abs(encounter.y-anchor.y);
    const bounds = Math.max((dx+radius) / Math.max(1,width-516), (dy+radius) / Math.max(1,height-278));
    // 地月转移时看完整交会圆。到了月球附近，把空间让给局部降落弹道。
    target = Math.max(target, 2*height*bounds * smoothstep(Math.max(dx,dy), 2*radius, 6*radius));
  }
  if (!previous || previous.altitude <= 0 || state.altitude <= 0 || state.elapsed - previous.elapsed >= 7) return target;
  // 只平滑镜头。地表交点快速分开时优先保证弧段完整。
  const factor = Math.exp(2.2 * delta);
  return Math.max(minimum, clamp(target, previousHeight / factor, previousHeight * factor));
}

/** 返回默认近景中当前可见箭体的轴向像素长度，供投影验收使用。 */
export function rocketLength(state: Pick<FlightState, "currentStage">, height = 720) {
  return 2 * (rocketVisualCenterY(state.currentStage) - stageBottomY(state.currentStage))
    * MODEL_SCALE * height / ROCKET_VIEW_HEIGHT;
}

export function scaleBar(height: number, viewHeight: number) {
  const perPixel = viewHeight / height / MAP_SCALE;
  const target = 116 * perPixel;
  const decade = 10 ** Math.floor(Math.log10(target));
  const metres = (target >= 5*decade ? 5 : target >= 2*decade ? 2 : 1) * decade;
  return { metres, pixels: metres / perPixel };
}

export function rocketPose(
  state: FlightState, anchor: Vector2, moon: Vector2, height: number, outline: readonly Vector2[],
  gear?: ArrayLike<number>
) {
  const moonHeight = distanceToMoonSurface(state.position, state.elapsed, state.gravityModel);
  const lunar = moonHeight < state.altitude;
  const h = Math.max(0, Math.min(state.altitude, moonHeight));
  const viewHeight = ROCKET_VIEW_HEIGHT;
  const center = rocketVisualCenterY(state.currentStage);
  const half = center - stageBottomY(state.currentStage);
  const length = rocketLength(state, height);
  const scale = MODEL_SCALE;
  const padUnit = MODEL_SCALE;
  const ax = Math.cos(state.angle), ay = Math.sin(state.angle);
  const normal = normalize({ x: anchor.x - (lunar ? moon.x : 0), y: anchor.y - (lunar ? moon.y : 0) });
  const outward = ax * normal.x + ay * normal.y;
  // 月面接触点可能在支腿或鼻锥。沿当地法线托住真实轮廓，保留玩家飞出的姿态。
  // 刚离架就分级时，物理锚点仍在原喷口。先为脱离的级段留出全长，避免它穿入台面。
  let base = half;
  if (!lunar && h < 300) {
    for (const part of [state.detached, state.earlierStage]) if (part) {
      base += (STAGE_HEIGHTS[part.index]! + STAGE_GAP) * (1 - smoothstep(state.elapsed-part.releasedAt,0,3));
    }
  }
  const lift = base * scale * (1 - smoothstep(h, 0, 300));
  let x = anchor.x + ax * lift, y = anchor.y + ay * lift;
  let bottom = h * MAP_SCALE + (lift - half * scale) * outward;
  if (lunar && h < 300) {
    const lateral = normal.x * ay - normal.y * ax;
    let support = 0;
    for (const p of outline) support = Math.max(support, -p.x * lateral - p.y * outward);
    // 舱体轮廓以箭心为原点，动态支腿顶点则从当级喷口起算。
    if (gear) for (let i = 0; i < gear.length; i += 3) {
      support = Math.max(support, -gear[i]! * lateral + (half - gear[i+1]!) * outward);
    }
    const offset = support * lift / half;
    x = anchor.x + normal.x * offset;
    y = anchor.y + normal.y * offset;
    bottom = h * MAP_SCALE + offset - half * scale * outward;
  }
  const clearance = outward > 0 ? Math.max(0, bottom / outward) : Infinity;
  return {
    viewHeight, length, scale, padUnit, maxFlame: clearance / (2 * FLAME_HALF_HEIGHT * scale),
    x, y, originX: x - ax * center * scale, originY: y - ay * center * scale
  };
}
