import { ANGULAR_DAMPING, EARTH, MOON, MOON_SOI_RADIUS, dragAcceleration, moonPosition, moonRate } from "./physics";
import type { FlightState, Motion, RocketStageConfig, Vector2 } from "./types";
import { boundary, coastGravity, primaryBody, relativeMotion, sphereCrossing, traceStep, type Body } from "./world";
import { dot, magnitude } from "./vector";

export type PathEnd = "closed" | "lunar-closed" | "earth-impact" | "moon-impact" | "range" | "time" | "budget" | "invalid" | "inactive";
export type Airframe = { mass: number; stage: RocketStageConfig };
type Sample = Motion & Partial<Pick<FlightState, "angle" | "angularVelocity">>;

export interface LunarApproach {
  kind: "flyby" | "impact";
  sample: Sample;
  altitude: number;
}

export interface Trajectory {
  samples: Sample[];
  points: Vector2[];
  end: PathEnd;
  approach?: LunarApproach;
  encounterTime?: number;
  /** 近月瞬时后向弧的解析时刻，供前后弧采用同一显示参考系。 */
  behindTimes?: number[];
}

export function trajectory(samples: Sample[], end: PathEnd, approach?: LunarApproach): Trajectory {
  return { samples, points: samples.map(s => s.position), end, approach, encounterTime: approach?.sample.elapsed };
}

function move(p: Vector2, v: Vector2, dt: number): Vector2 {
  return { x: p.x + v.x * dt, y: p.y + v.y * dt };
}

// 真空引力只依赖位置与时刻。五阶 Runge–Kutta–Nyström 用四个 Lobatto 节点求力，
// 与常规四阶法开销相近，减少出发段误差经月球引力放大后造成的返地落点偏移。
function vacuumStep(s: Sample, h: number): Sample {
  const { position: p, velocity: v, elapsed: t, gravityModel } = s;
  const u = (5 - Math.sqrt(5)) / 10, z = 1 - u;
  const a = coastGravity(p, t, undefined, gravityModel);
  const b = coastGravity(move(move(p, v, u * h), a, .5 * u * u * h * h), t + u * h, undefined, gravityModel);
  const c = coastGravity(move(move(p, v, z * h), b, .5 * z * z * h * h), t + z * h, undefined, gravityModel);
  const weight = u / (2 * z);
  const end = move(move(move(p, v, h), a, (.5 - weight) * h * h), c, weight * h * h);
  const d = coastGravity(end, t + h, undefined, gravityModel);
  const next: Sample = {
    position: {
      x: p.x + h * (v.x + h * (a.x + 5 * (z * b.x + u * c.x)) / 12),
      y: p.y + h * (v.y + h * (a.y + 5 * (z * b.y + u * c.y)) / 12)
    },
    velocity: {
      x: v.x + h * (a.x + 5 * (b.x + c.x) + d.x) / 12,
      y: v.y + h * (a.y + 5 * (b.y + c.y) + d.y) / 12
    },
    elapsed: t + h, gravityModel, aerodynamics: s.aerodynamics
  };
  return coastAttitude(s, next, h);
}

// 真空长步直接解阻尼，避免显式积分在 24 s 步长下把残余角速度放大到再入时。
function coastAttitude(s: Sample, next: Sample, h: number): Sample {
  if (s.aerodynamics && s.angle !== undefined) {
    const w = s.angularVelocity ?? 0;
    next.angularVelocity = w * Math.exp(-ANGULAR_DAMPING * h);
    next.angle = s.angle + (w - next.angularVelocity) / ANGULAR_DAMPING;
  }
  return next;
}

// 四阶积分的中间速度也参与阻力计算。仅分段模型指定单个主天体，连续模型每个子步都更新月相。
function step(s: Sample, h: number, body?: Body, vehicle?: Airframe): Sample {
  if (!vehicle && s.gravityModel === "continuous") return vacuumStep(s, h);
  const { position: p, velocity: v, elapsed: t } = s;
  const attitude = s.aerodynamics && s.angle !== undefined;
  const angle = s.angle ?? 0, w = s.angularVelocity ?? 0;
  const acceleration = (point: Vector2, speed: Vector2, time: number, theta: number, rate: number) => {
    const gravity = coastGravity(point, time, body, s.gravityModel);
    if (!vehicle) return { x: gravity.x, y: gravity.y, angular: 0 };
    const { mass, stage } = vehicle;
    const drag = dragAcceleration(speed, Math.max(0, magnitude(point) - EARTH.radius),
      mass, stage.dragCoefficient, stage.referenceArea, attitude ? theta : undefined);
    return { x: gravity.x + drag.x, y: gravity.y + drag.y, angular: drag.angular - ANGULAR_DAMPING * rate };
  };
  const a = acceleration(p, v, t, angle, w);
  const v2 = move(v, a, h / 2), w2 = w + a.angular * h / 2;
  // 两次半步共用带曲率的中点 p + vh/2 + ah²/8。否则一高一低采样指数大气，阻力会系统性偏大。
  const middle = vehicle && s.gravityModel === "continuous" ? move(move(p, v, h / 2), a, h * h / 8) : undefined;
  const b = acceleration(middle ?? move(p, v, h / 2), v2, t + h / 2, angle + w * h / 2, w2);
  const v3 = move(v, b, h / 2), w3 = w + b.angular * h / 2;
  const c = acceleration(middle ?? move(p, v2, h / 2), v3, t + h / 2, angle + w2 * h / 2, w3);
  const w4 = w + c.angular * h;
  const d = acceleration(move(p, v3, h), move(v, c, h), t + h, angle + w3 * h, w4);
  const next: Sample = {
    position: {
      x: p.x + h * (v.x + h * (a.x + b.x + c.x) / 6),
      y: p.y + h * (v.y + h * (a.y + b.y + c.y) / 6)
    },
    velocity: {
      x: v.x + h * (a.x + 2 * b.x + 2 * c.x + d.x) / 6,
      y: v.y + h * (a.y + 2 * b.y + 2 * c.y + d.y) / 6
    },
    elapsed: t + h, gravityModel: s.gravityModel, aerodynamics: s.aerodynamics
  };
  if (!vehicle) return coastAttitude(s, next, h);
  if (attitude) {
    next.angularVelocity = w + h * (a.angular + 2 * b.angular + 2 * c.angular + d.angular) / 6;
    next.angle = angle + h * (w + 2 * w2 + 2 * w3 + w4) / 6;
  }
  return next;
}

function lunarDistance(s: Sample, moon = moonPosition(s.elapsed, s.gravityModel)): number {
  return Math.hypot(s.position.x - moon.x, s.position.y - moon.y);
}

export function predictTransfer(
  start: Sample, horizon: number, limit: number, maxSteps = 2400, vehicle?: Airframe, completeApproach = false
): Trajectory {
  if (!Number.isFinite(horizon) || horizon <= 0 || !(limit > 0)
      || !Number.isFinite(start.position.x + start.position.y + start.velocity.x + start.velocity.y + start.elapsed)) {
    return trajectory([], "invalid");
  }
  let current = start;
  const samples = [start];
  const end = start.elapsed + horizon;
  const lunarSpeed = Math.abs(moonRate(start.gravityModel)) * MOON.orbitRadius;
  let approach: LunarApproach | undefined;
  // 出发轨道的周期不能决定交会或再入终点。只补完当前接近段，到接触或径向转向为止。
  const pending = () => {
    if (!completeApproach) return false;
    if (lunarDistance(current) <= MOON_SOI_RADIUS) {
      // 地球引力会改变下一次近月点，越过上一低点时不能忽然补出一段新航线。
      return (current.gravityModel === "continuous" || !approach) && relativeMotion(current, "moon").radial < 0;
    }
    return current.gravityModel === "continuous" && dot(current.position, current.velocity) < 0
      && (approach !== undefined || magnitude(current.position) < EARTH.radius + EARTH.atmosphereHeight);
  };
  for (let i = 0; i < maxSteps && (current.elapsed < end || pending()); i++) {
    const speed = magnitude(current.velocity);
    const radius = magnitude(current.position);
    const altitude = radius - EARTH.radius;
    const body = start.gravityModel === "patched" ? primaryBody(current) : undefined;
    const distance = lunarDistance(current);
    let dt = Math.min(current.elapsed < end ? end - current.elapsed : Infinity, 24, 0.014 * radius / Math.max(speed, 1),
      0.024 * distance / (speed + lunarSpeed));
    // 月面附近按相对地形的速度细分。低速制动时原来约 4.7 秒的一步会跨过整段回升弧。
    if (distance < MOON.radius + 200_000) {
      const relative = relativeMotion(current, "moon");
      dt = Math.min(dt, Math.sqrt(.04 + Math.max(0, relative.gap) / 2000 + (relative.speed / 320) ** 2));
    }
    const air = altitude < EARTH.atmosphereHeight + (speed + 150) * dt ? vehicle : undefined;
    // 低空限制一步穿过的大气厚度，避免一次越过大部分稠密大气。
    if (air) dt = Math.min(dt, Math.max(800, altitude / 6) / Math.max(speed, 1), 0.5 + altitude / 25_000);
    // 高空姿态稳定后留足慢速再入的步数。2.5 秒仍在四阶积分的角阻尼稳定区内，低空由高度继续限步。
    if (air && current.aerodynamics) {
      const settled = current.gravityModel === "continuous" ? 2.5 : 2;
      dt = Math.min(dt, Math.abs(current.angularVelocity ?? 0) > .001 ? .5 : settled);
    }
    if (air && current.gravityModel === "continuous") {
      dt = Math.min(dt, .12 * Math.sqrt(1 + Math.max(0, altitude) / 250));
      // 大气顶处阻力骤停。用切向运动引起的径向增量估算最快出界时间，只细分越界附近几步。
      const climb = dot(current.position, current.velocity) / radius;
      if (climb > 0 && altitude < EARTH.atmosphereHeight) {
        const upper = climb + dt * speed * speed / (2 * radius);
        dt = Math.min(dt, Math.max(.025, (EARTH.atmosphereHeight - altitude) / upper));
      }
    }
    const at = (offset: number) => step(current, offset, body, air);
    const full = at(dt);
    const edge = body && sphereCrossing(current, full, at, body);
    const result = traceStep(current, edge ?? full, at, true);
    const beyond = magnitude(result.sample.position) >= limit;
    const next = beyond ? boundary(dt, at, p => magnitude(p.position) >= limit) : result.sample;
    if (!Number.isFinite(next.position.x + next.position.y + next.velocity.x + next.velocity.y + next.elapsed)
        || next.elapsed <= current.elapsed) return trajectory(samples, "invalid", approach);

    // 刚离架就关机时，最高点和触地可能落在同一积分步。保留真实的径向速度零点。
    if (current.gravityModel === "continuous" && radius < MOON.orbitRadius - MOON_SOI_RADIUS
        && dot(current.position, current.velocity) > 0 && dot(next.position, next.velocity) < 0) {
      const apex = boundary(next.elapsed - current.elapsed, at, s => dot(s.position, s.velocity) <= 0);
      if (apex.elapsed > current.elapsed && apex.elapsed < next.elapsed) samples.push(apex);
    }
    // 只有相对径向速度从负到正才能证明一次飞掠。到达预报边界不能推断已经最近。
    if (result.closest && result.closest.elapsed < next.elapsed) {
      const altitude = relativeMotion(result.closest, "moon").gap;
      if (altitude < MOON_SOI_RADIUS - MOON.radius && altitude < (approach?.altitude ?? Infinity)) {
        approach = { kind: "flyby", sample: result.closest, altitude };
        if (result.closest.elapsed > current.elapsed) samples.push(result.closest);
      }
    }
    samples.push(next);
    if (result.impact === "moon") return trajectory(samples, "moon-impact", { kind: "impact", sample: next, altitude: 0 });
    if (result.impact === "earth") return trajectory(samples, "earth-impact", approach);
    if (beyond) return trajectory(samples, "range", approach);
    current = next;
  }
  return trajectory(samples, current.elapsed >= end && !pending() ? "time" : "budget", approach);
}
