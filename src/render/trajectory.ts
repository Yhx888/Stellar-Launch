import type { Motion, Vector2 } from "../simulation/types";
import type { Trajectory } from "../simulation/transfer";
import { MOON, MOON_SOI_RADIUS, distanceToMoonSurface, moonPosition, moonVelocity } from "../simulation/physics";

function smooth(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return u * u * (3 - 2 * u);
}

/** 只对全程留在近月区的预报随月显示，否则平移会把返地落点也带走。 */
export function trajectoryFollow(state: Motion, path: Trajectory, maxFollow = 1) {
  if (path.end === "lunar-closed") return 1;
  const speed = moonVelocity(state.elapsed);
  const v = Math.hypot(state.velocity.x - speed.x, state.velocity.y - speed.y);
  let extent = 0;
  for (const sample of path.samples) {
    extent = Math.max(extent, distanceToMoonSurface(sample.position, sample.elapsed) + MOON.radius);
    if (extent >= MOON_SOI_RADIUS) break;
  }
  return Math.min(maxFollow, smooth((MOON_SOI_RADIUS - extent) / 3_000_000) * smooth((8_000 - v) / 3_000));
}

/** 事件标注和整条航线共用同一变换。显示时刻仅用于移动月心，不参与倒计时。 */
export function trajectoryReference(now: number, follow: number) {
  const start = follow === 1 ? moonPosition(now) : undefined;
  const epoch = (t: number) => now + (t - now) * (1 - follow);
  const point = ({ position, elapsed }: Motion) => {
    if (!follow) return position;
    const moon = moonPosition(elapsed);
    const center = start ?? moonPosition(epoch(elapsed));
    return { x: position.x + (center.x - moon.x), y: position.y + (center.y - moon.y) };
  };
  return { epoch, point };
}

export function trajectoryFrame(state: Motion, path: Trajectory, maxFollow = 1) {
  const follow = trajectoryFollow(state, path, maxFollow);
  const { epoch, point } = trajectoryReference(state.elapsed, follow);
  const forward = !follow ? path.points : path.samples.map(point);
  const backward = (points: Vector2[]) => {
    if (!follow || !points.length) return points;
    if (follow === 1) return [];
    const end = (points.length - 1) * (1 - follow);
    const i = Math.floor(end);
    const a = points[i]!, b = points[i + 1] ?? a;
    return [...points.slice(0, i + 1), { x: a.x + (b.x - a.x) * (end - i), y: a.y + (b.y - a.y) * (end - i) }];
  };
  return { forward, backward, epoch, follow };
}
