import type { Vector2 } from "../simulation/types";
import { ROCKET_VIEW_METRES } from "./framing";

export interface CameraViewport {
  center: Vector2;
  range: number;
  width: number;
  height: number;
}

type FreeMap = Vector2 & { range: number };
const DURATION = .18;
const FIT_DURATION = .25;
const MAX_MAP_RANGE = 26_000;
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));

function valid(view: CameraViewport, x: number, y: number) {
  // 指针偏移会乘上缓动中的视野高度，当前帧有限并不保证放到最大视野后仍有限。
  return view.width >= 1 && view.height >= 1 && view.range > 0 && Number.isFinite(MAX_MAP_RANGE / view.range)
    && Number.isFinite(view.range + Math.abs(view.center.x) + Math.abs(view.center.y)
      + (view.width + view.height + Math.abs(x) + Math.abs(y)) * MAX_MAP_RANGE);
}

/** 在对数尺度上用三次 Hermite 曲线连接滚轮输入，终点速度为零。 */
class Zoom {
  value = 1;
  private target = 1;
  private start = 1;
  private distance = 0;
  private duration = DURATION;
  private tangent = 0;
  private speed = 0;
  private elapsed = 0;

  get moving() { return this.value !== this.target; }

  snap(value: number) {
    this.value = this.target = value;
    this.speed = 0;
  }

  by(factor: number, min: number, max: number) {
    const next = clamp(this.target * factor, min, max);
    // 反向滚动先抵消未完成的位移，不让旧的终点继续把画面带向反方向。
    if (this.moving && (next - this.value) * (factor - 1) < 0) this.snap(this.value);
    else this.to(next);
  }

  to(target: number) {
    if (target === this.target) return;
    if (target === this.value) return this.snap(target);
    this.start = this.value;
    this.target = target;
    this.distance = Math.log(target / this.value);
    // 从天体尺度回到近景跨越五个数量级，留出足够帧数看清连续变化。
    this.duration = Math.max(DURATION, Math.min(1.15, Math.abs(this.distance) * .094));
    // 继承当前速度，同时限制切线斜率，保证整段单调且不越过目标。
    this.tangent = this.distance * clamp(this.speed / this.distance, 0, 3);
    this.elapsed = 0;
  }

  advance(dt: number) {
    if (!this.moving) return;
    this.elapsed += dt;
    if (this.elapsed >= this.duration) return this.snap(this.target);
    const t = this.elapsed / this.duration, u = 1 - t;
    this.value = this.start * Math.exp(this.distance * t * t * (3 - 2 * t) + this.tangent * t * u * u);
    this.speed = u * (6 * this.distance * t + this.tangent * (1 - 3 * t));
  }
}

export class CameraMotion {
  private readonly rocket = new Zoom();
  private readonly range = new Zoom();
  private free?: FreeMap;
  private fit?: { from: FreeMap; elapsed: number };
  private anchor = { x: 0, y: 0 };
  private offset = { x: 0, y: 0 };

  get rocketZoom() { return this.rocket.value; }
  get manualMap() { return this.free; }
  get fitting() { return this.fit !== undefined; }
  get moving() { return this.fitting || this.rocket.moving || this.range.moving; }

  frameBody(metres: number): void {
    if (metres > 0 && Number.isFinite(metres)) {
      this.rocket.to(clamp(ROCKET_VIEW_METRES / metres, ROCKET_VIEW_METRES / 120_000_000, 3));
    }
  }

  beginFit(): void {
    if (!this.free || this.fit) return;
    this.range.snap(this.free.range);
    this.fit = { from: this.free, elapsed: 0 };
  }

  advanceFit(dt: number, { center, range }: Pick<CameraViewport, "center" | "range">): void {
    if (!this.fit || !(dt > 0) || !(range > 0) || !Number.isFinite(MAX_MAP_RANGE / range)
      || !Number.isFinite(Math.abs(center.x) + Math.abs(center.y) + range)) return;
    const { from } = this.fit;
    // 在上半空间用视野高度衡量平移距离。两端相距很远时先拉远，足够容纳两地才横移。
    // 1.2 给画面边缘留白。起点固定，终点每帧取最新的完整轨道。
    const chord = Math.hypot(1.2 * (center.x - from.x), 1.2 * (center.y - from.y), (range - from.range) / 2);
    const distance = 2 * Math.asinh(chord / (Math.sqrt(from.range) * Math.sqrt(range)));
    if (!Number.isFinite(distance)) return;
    this.fit.elapsed += dt;
    if (distance <= Number.EPSILON || this.fit.elapsed >= FIT_DURATION - 1e-12) return this.reset(true);
    const t = this.fit.elapsed / FIT_DURATION, u = t * t * (3 - 2 * t);
    // 将双曲正弦权重同时乘 2 exp(-distance)，避免从极近视野返回远端时溢出。
    const weight = (fraction: number) => -Math.expm1(-2 * fraction * distance) * Math.exp((fraction - 1) * distance);
    const a = weight(1 - u) / from.range, b = weight(u) / range;
    const total = a + b;
    this.free = {
      x: from.x * (a / total) + center.x * (b / total),
      y: from.y * (a / total) + center.y * (b / total),
      range: weight(1) / total
    };
  }

  zoomBy(factor: number, x = 0, y = 0, view?: CameraViewport): void {
    if (!Number.isFinite(factor) || factor <= 0 || factor === 1 || !Number.isFinite(x + y)) return;
    if (!view) return this.rocket.by(factor, ROCKET_VIEW_METRES / 120_000_000, 3);
    if (!valid(view, x, y)) return;
    const center = this.free ?? view.center;
    const range = this.free?.range ?? view.range;
    const ox = (x - view.width / 2) / view.height, oy = (view.height / 2 - y) / view.height;
    const ax = center.x + ox * range, ay = center.y + oy * range;
    if (!Number.isFinite(ax + ay)) return;
    this.fit = undefined;
    if (!this.free) this.free = { x: center.x, y: center.y, range };
    if (!this.range.moving) this.range.snap(range);
    this.anchor = { x: ax, y: ay };
    this.offset = { x: ox, y: oy };
    this.range.by(1 / factor, .004, MAX_MAP_RANGE);
  }

  panBy(dx: number, dy: number, view?: CameraViewport): void {
    if (!view || !valid(view, dx, dy) || !(dx || dy)) return;
    const center = this.free ?? view.center;
    const range = this.free?.range ?? view.range;
    const x = center.x - dx * range / view.height, y = center.y + dy * range / view.height;
    if (!Number.isFinite(x + y)) return;
    this.fit = undefined;
    this.free = { x, y, range };
    // 拖动时缩放锚点也跟随鼠标，松开后不会被余下的缩放拉回原位。
    if (this.range.moving) {
      this.offset.x += dx / view.height;
      this.offset.y -= dy / view.height;
    }
  }

  advance(dt: number): void {
    if (!(dt > 0)) return;
    this.rocket.advance(dt);
    if (!this.range.moving) return;
    this.range.advance(dt);
    const range = this.range.value;
    this.free = { x: this.anchor.x - this.offset.x * range, y: this.anchor.y - this.offset.y * range, range };
  }

  reset(map?: boolean): void {
    if (map === false) return this.rocket.to(1);
    this.fit = undefined;
    this.free = undefined;
    this.range.snap(1);
    if (map === undefined) this.rocket.snap(1);
  }
}
