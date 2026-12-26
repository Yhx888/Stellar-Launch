import type { GravityModel, Motion, Vector2 } from "../simulation/types";
import type { Trajectory } from "../simulation/transfer";
import { EARTH, MOON, MOON_SOI_RADIUS, distanceToMoonSurface, moonPosition } from "../simulation/physics";
import { relativeMotion } from "../simulation/world";

function smooth(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return u * u * (3 - 2 * u);
}

/** 只有主线决定当前参考系，开关推力预估不改变船标、历史航迹和速度读数。 */
export function trajectoryFollow(state: Motion, path: Trajectory) {
  if (path.end === "lunar-closed") return 1;
  let extent = 0, grazing = 0;
  for (const sample of path.samples) {
    const { gap, speed, radial } = relativeMotion(sample, "moon");
    const radius = MOON.radius + gap;
    if (radius >= MOON_SOI_RADIUS) return 0;
    extent = Math.max(extent, radius);
    if (state.gravityModel !== "continuous" || gap >= .1 * MOON.radius) continue;
    // 浅角接触只比掠过多了一个截断点。沿整段取最强的擦月趋势，避免越过最近点后突然换系。
    // 法向动能折成当地重力下的高度，在擦月两侧连续过渡。低横速着陆仍完全随月。
    const normalSq = (radial / radius) ** 2;
    const transverse = (speed ** 2 - normalSq) * radius / MOON.mu;
    const height = gap + normalSq * radius ** 2 / (2 * MOON.mu);
    grazing = Math.max(grazing, smooth((transverse - .25) / .5) * (1 - smooth(height / (MOON.radius * .1))));
  }
  const v = relativeMotion(state, "moon").speed;
  const follow = smooth((MOON_SOI_RADIUS - extent) / 3_000_000) * smooth((8_000 - v) / 3_000);
  return follow * (1 - grazing);
}

/** 事件标注和整条航线共用同一变换。显示时刻仅用于移动月心，不参与倒计时。 */
export function trajectoryReference(now: number, follow: number, model?: GravityModel) {
  const start = follow === 1 ? moonPosition(now, model) : undefined;
  const epoch = (t: number) => now + (t - now) * (1 - follow);
  type Sample = Pick<Motion, "position" | "elapsed">;
  const at = ({ position, elapsed }: Sample, time: number) => {
    if (!follow || time === elapsed) return position;
    const moon = moonPosition(elapsed, model);
    const center = time === now && start ? start : moonPosition(time, model);
    return { x: position.x + (center.x - moon.x), y: position.y + (center.y - moon.y) };
  };
  return { epoch, point: (sample: Sample) => at(sample, epoch(sample.elapsed)), at };
}

/** 推力线起步时与主线共用月心速度。只有继续点火飞出近月区，才需要让远端回到地心系。 */
export function poweredTrajectory(state: Motion, burn: Trajectory, follow: number) {
  if (!follow) return burn.points;
  const { elapsed: now, gravityModel: model } = state;
  const { epoch, point, at } = trajectoryReference(now, follow, model);
  const arrival = burn.end === "moon-impact" ? burn.samples.at(-1)?.elapsed : undefined;
  // 月心到地球大气层的最短距离以外，必须用原始地心坐标。整段共用过渡时长，
  // 避免反复掠月时逐点切换参考系，把一条平滑航线折回自身。
  const span = MOON.orbitRadius - EARTH.radius - EARTH.atmosphereHeight - MOON_SOI_RADIUS;
  let departureRate = 0, arrivalRate = 0;
  for (const sample of burn.samples) {
    const radius = distanceToMoonSurface(sample.position, sample.elapsed, model) + MOON.radius;
    if (radius <= MOON_SOI_RADIUS) continue;
    const fraction = Math.min(1, (radius - MOON_SOI_RADIUS) / span);
    departureRate = Math.max(departureRate, fraction / (sample.elapsed - now));
    if (arrival !== undefined) arrivalRate = Math.max(arrivalRate, fraction / (arrival - sample.elapsed));
    else if (fraction === 1) break;
  }
  if (!departureRate) return burn.samples.map(point);
  return burn.samples.map(sample => {
    const t = sample.elapsed;
    const inertial = smooth((t - now) * departureRate) * (arrival === undefined ? 1 : smooth((arrival - t) * arrivalRate));
    if (inertial === 1) return sample.position;
    const local = epoch(t);
    return at(sample, local + (t - local) * inertial);
  });
}

export function trajectoryFrame(state: Motion, path: Trajectory) {
  const follow = trajectoryFollow(state, path);
  const { epoch, point } = trajectoryReference(state.elapsed, follow, state.gravityModel);
  const forward = !follow ? path.points : path.samples.map(point);
  const backward = (points: Vector2[]) => {
    if (!follow || !points.length) return points;
    if (follow === 1) return [];
    const end = (points.length - 1) * (1 - follow);
    const i = Math.floor(end);
    const arc = points.slice(0, Math.ceil(end) + 1);
    // 半随月时两边都扣除相同的月球公转分量，在船标处保留同一切向。
    if (path.behindTimes) {
      for (let j = 1; j < arc.length; j++) {
        arc[j] = point({ position: arc[j]!, elapsed: path.behindTimes[j]! });
      }
    }
    if (end > i) {
      const a = arc[i]!, b = arc[i + 1]!;
      arc[i + 1] = { x: a.x + (b.x - a.x) * (end - i), y: a.y + (b.y - a.y) * (end - i) };
    }
    return arc;
  };
  return { forward, backward, epoch, follow };
}
