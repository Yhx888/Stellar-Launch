import type { DetachedStage, FlightState, Vector2 } from "../simulation/types";
import { EARTH, distanceToMoonSurface } from "../simulation/physics";
import { magnitude, normalize } from "../simulation/vector";

export const EARTH_RADIUS = 63.71;
export const MAP_SCALE = EARTH_RADIUS / EARTH.radius;
export const STAGE_HEIGHTS = [2.6, 2.1, 1.65];
export const STAGE_GAP = 0.07;
const FLAME_HALF_HEIGHT = 1.2;
const HALF_ROCKET_PIXELS = 56;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
function smoothstep(value: number, min: number, max: number) {
  const t = clamp((value - min) / (max - min), 0, 1);
  return t * t * (3 - 2 * t);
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

/** 火箭视角允许平移镜头，全局地图固定火箭居中。取景同时给两侧 HUD 和顶栏留白。 */
export function fitTrajectoryView(
  target: Vector2, points: readonly Vector2[], width: number, height: number, minimum: number, map: boolean,
  groundMargin = 70
) {
  const side = width < 1360 ? 278 : 386;
  const top = 142;
  const bottom = map ? top : groundMargin;
  const usableWidth = Math.max(1, width - side * 2);
  const usableHeight = Math.max(1, height - top - bottom);
  let left = target.x, right = target.x, low = target.y, high = target.y;
  for (const p of points) {
    left = Math.min(left, p.x);
    right = Math.max(right, p.x);
    low = Math.min(low, p.y);
    high = Math.max(high, p.y);
  }
  if (map) {
    const dx = Math.max(right - target.x, target.x - left);
    const dy = Math.max(high - target.y, target.y - low);
    return { center: target, height: Math.max(minimum, 2 * height * dx / usableWidth, 2 * height * dy / usableHeight) };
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
  previous: FlightState | undefined, previousHeight: number, delta: number
): number {
  const minimum = mapViewHeightForPrediction(anchor, points, width / Math.max(1, height));
  // 近圆化的最后几秒，轨迹会从短弧展开成整圈，提前为地球留出位置。
  const circularizing = smoothstep(state.orbit.periapsis, -3_200_000, -600_000)
    * (1 - smoothstep(state.altitude, 300_000, 1_500_000));
  const fullOrbit = 4 * EARTH_RADIUS * height / Math.max(1, Math.min(height - 284, width - (width < 1360 ? 556 : 772)));
  const target = fitTrajectoryView(anchor, points, width, height, Math.max(minimum, fullOrbit * circularizing), true).height;
  if (!previous || previous.altitude <= 0 || state.altitude <= 0 || state.elapsed - previous.elapsed >= 7) return target;
  // 只平滑镜头。地表交点快速分开时优先保证弧段完整。
  const factor = Math.exp(2.2 * delta);
  return Math.max(minimum, clamp(target, previousHeight / factor, previousHeight * factor));
}

// 离架先保持侧视比例。等台面从画面下缘退出，再逐渐扩大视野，避免近景像模型一样缩小。
export function flightWindow(altitude: number, lunar: boolean): number {
  const above = Math.max(0, altitude - 270);
  const distance = lunar ? altitude : above * above / (above + 1600);
  return (580 + 2.8 * distance + 21_000 * -Math.expm1(-distance / 8_000)) * MAP_SCALE;
}

/** 分级瞬间先沿用旧比例，随后在一秒内把取景重点移到剩下的箭体。 */
export function stageFraming(state: FlightState) {
  return separationScale(state.elapsed, state.detached) * separationScale(state.elapsed, state.earlierStage);
}

export function separationScale(elapsed: number, stage?: DetachedStage) {
  if (!stage) return 1;
  const half = (level: number) => rocketVisualCenterY(level) - stageBottomY(level);
  const ratio = half(stage.index+1) / half(stage.index);
  return ratio + (1-ratio) * smoothstep(elapsed-stage.releasedAt, 0, 3);
}

/** 两颗天体附近都按离地距离拉近，重力切换、时间倍率不影响取景。 */
export function rocketLength(state: FlightState, moonHeight = distanceToMoonSurface(state.position, state.elapsed)) {
  const h = Math.max(0, Math.min(state.altitude, moonHeight));
  const base = 2 * HALF_ROCKET_PIXELS - 17 * smoothstep(h, 1_500, 38_000)
    - 27 * smoothstep(h, 33_000, 165_000)
    - 25 * smoothstep(Math.log1p(h/150_000), Math.log(2), Math.log(15));
  return base * stageFraming(state);
}

export function scaleBar(height: number, viewHeight: number) {
  const perPixel = viewHeight / height / MAP_SCALE;
  const target = 116 * perPixel;
  const decade = 10 ** Math.floor(Math.log10(target));
  const metres = (target >= 5*decade ? 5 : target >= 2*decade ? 2 : 1) * decade;
  return { metres, pixels: metres / perPixel };
}

export function rocketPose(state: FlightState, anchor: Vector2, moon: Vector2, height: number, outline: readonly Vector2[]) {
  const moonHeight = distanceToMoonSurface(state.position, state.elapsed);
  const lunar = moonHeight < state.altitude;
  const h = Math.max(0, Math.min(state.altitude, moonHeight));
  const viewHeight = flightWindow(h,lunar);
  const center = rocketVisualCenterY(state.currentStage);
  const half = center - stageBottomY(state.currentStage);
  const length = rocketLength(state, moonHeight);
  const scale = length * .5 * viewHeight / (Math.max(1, height) * half);
  const padUnit = HALF_ROCKET_PIXELS * 580 * MAP_SCALE / (Math.max(1, height) * rocketVisualCenterY(0));
  const ax = Math.cos(state.angle), ay = Math.sin(state.angle);
  const normal = normalize({ x: anchor.x - (lunar ? moon.x : 0), y: anchor.y - (lunar ? moon.y : 0) });
  const outward = ax * normal.x + ay * normal.y;
  // 月面接触点可能在支腿或鼻锥。沿当地法线托住真实轮廓，保留玩家飞出的姿态。
  // 刚离架就分级时，物理锚点仍在原喷口。先为脱离的级段留出全长，避免它穿入台面。
  const stack = !lunar && h < 1200 ? 2/stageFraming(state) - 1 : 1;
  // 末段同步收窄视野。按投影高度抬起支腿，月面就不会在下降中反向滑走。
  const blend = lunar ? smoothstep(h/viewHeight, 0, 300/flightWindow(300,true)) : smoothstep(h, 240, 1200);
  const lift = half * scale * stack * (1 - blend);
  let x = anchor.x + ax * lift, y = anchor.y + ay * lift;
  let bottom = h * MAP_SCALE + (lift - half * scale) * outward;
  if (lunar && h < 300) {
    const lateral = normal.x * ay - normal.y * ax;
    let support = 0;
    for (const p of outline) support = Math.max(support, -p.x * lateral - p.y * outward);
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
