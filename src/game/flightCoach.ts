import { circularOrbitSpeed } from "../simulation/orbit";
import { MOON_LANDING_SPEED_LIMIT } from "../simulation/flight";
import { ANGULAR_DAMPING, gravityRelativeToMoon, MOON_SOI_RADIUS, moonPosition, moonVelocity } from "../simulation/physics";
import type { Trajectory } from "../simulation/transfer";
import type { FlightState, RocketConfig } from "../simulation/types";
import { relativeMotion } from "../simulation/world";
import { autopilotThrottle, shortestAngleDifference, shouldStage } from "./autopilot";
import { MANUAL_THROTTLE_RATE, MANUAL_TORQUE } from "./controls";

export interface FlightCue {
  pitch: number;
  targetPitch?: number;
  tolerance?: number;
  turn?: "ArrowLeft" | "ArrowRight";
  power?: "ArrowUp" | "ArrowDown";
  stage?: boolean;
  coast?: boolean;
}

const degrees = 180 / Math.PI;

/** 当地顺时针切线为 0°，沿径向向上为 90°。 */
export function localPitch(state: FlightState, lunar: boolean): number {
  const moon = lunar ? moonPosition(state.elapsed, state.gravityModel) : undefined;
  const horizontal = Math.atan2(state.position.y - (moon?.y ?? 0), state.position.x - (moon?.x ?? 0)) - Math.PI / 2;
  return shortestAngleDifference(horizontal, state.angle) * degrees;
}

export type LunarBrake =
  | { kind: "brake"; targetPitch: number; drop: number; seconds: number }
  | { kind: "coast"; speed: number }
  | { kind: "overspeed"; speed: number };

/** 用当前局部引力估算对准后满推刹停所需的高度。是否已能安全关机只认数值预报的接触速度。 */
export function landingCue(state: FlightState, config: RocketConfig, path?: Trajectory): LunarBrake | undefined {
  if (state.gravityModel !== "continuous" || state.currentStage !== 2 ||
      path?.end !== "moon-impact" || path.approach?.kind !== "impact") return;
  const moon = moonPosition(state.elapsed, state.gravityModel);
  const x = state.position.x - moon.x, y = state.position.y - moon.y;
  const radius = Math.hypot(x, y);
  if (radius >= MOON_SOI_RADIUS) return;
  const v = moonVelocity(state.elapsed, state.gravityModel);
  const vx = state.velocity.x - v.x, vy = state.velocity.y - v.y;
  const speed = relativeMotion(path.approach.sample, "moon").speed;
  if (speed <= MOON_LANDING_SPEED_LIMIT) return { kind: "coast", speed };

  const vv = vx*vx + vy*vy;
  // 眼下低于限值仍可能在剩余的落差内重新加速超限。
  if (vv <= MOON_LANDING_SPEED_LIMIT ** 2) return { kind: "overspeed", speed };
  const closing = -(vx*x + vy*y);
  if (closing <= 0) return;
  const g = gravityRelativeToMoon(state, moon);
  const thrust = config.stages[state.currentStage]!.thrust / state.mass;
  // 满推加速度的模长固定。解 |v + g·t| = thrust·t，推力同时抵消横移、下降和这段时间的引力冲量。
  const a = thrust*thrust - g.x*g.x - g.y*g.y;
  if (a <= 0) return;
  const b = vx*g.x + vy*g.y;
  const time = (b + Math.sqrt(b*b + a*vv)) / a;
  const ax = -vx - g.x*time, ay = -vy - g.y*time;
  const targetPitch = Math.atan2(ax*x + ay*y, ax*y - ay*x) * degrees;
  // 匀减速到零相当于以初速前进半程时间。近切向飞行只取这段直线上离月面最近的位置。
  const travel = Math.min(time/2, closing/vv);
  const drop = radius - Math.hypot(x + vx*travel, y + vy*travel);
  return { kind: "brake", targetPitch, drop, seconds: time };
}

/** 每次只给一个按键建议，玩家可随时偏离路线。 */
export function ascentCue(state: FlightState, pitch: number): FlightCue {
  const { currentStage, altitude, throttle, ignited, position: p, velocity: v } = state;
  const coast = autopilotThrottle(state) === 0;
  if (ignited ? shouldStage(currentStage, altitude) : !coast) return { pitch, coast, stage: true };

  const r = Math.hypot(p.x, p.y);
  const radial = (p.x * v.x + p.y * v.y) / r;
  const deficit = circularOrbitSpeed(r) - (p.y * v.x - p.x * v.y) / r;
  // 若转弯过头，切向速度已足却还在下降，先抬头再制动，避免继续拉长远地点。
  const brake = currentStage === 2 && deficit <= 0 && radial < 0;
  if (brake && Math.abs(pitch - 90) < 18) {
    return { pitch, targetPitch: 90, power: throttle < 1 ? "ArrowUp" : undefined };
  }
  // 收油仍有推力。按加速度线性递减估算余量，留两成给重力和姿态偏差。
  const reserve = 0.8 * state.acceleration * throttle / (2 * MANUAL_THROTTLE_RATE);
  if (coast || (currentStage === 2 && deficit <= reserve)) {
    if (ignited && throttle > 0) return { pitch, coast, power: "ArrowDown" };
  } else if (throttle < 1) return { pitch, power: "ArrowUp" };

  // 手飞采用分段目标，避免玩家一直追着小幅变化的提示点按。滑行时就可预调注入姿态。
  let targetPitch = altitude < 2_000 ? 90 : altitude < 18_000 ? 63 : 36;
  if (brake) targetPitch = 90;
  else if (coast || (currentStage === 2 && altitude >= 100_000)) {
    // 先消除径向速度，留出末段转回水平的时间。临近圆轨道时限制小速度差造成的剧烈摆动。
    const correction = Math.atan2(-1.3 * radial, Math.max(550, deficit)) * degrees;
    targetPitch = Math.max(-25, Math.min(25, correction));
  }
  // 角速度按指数衰减，松键仍有余转。把一秒的最大转角留给驾驶员反应。
  const settled = pitch / degrees + state.angularVelocity / ANGULAR_DAMPING;
  const error = shortestAngleDifference(settled, targetPitch / degrees);
  const margin = MANUAL_TORQUE / ANGULAR_DAMPING;
  const turn = Math.abs(error) < margin ? undefined : error > 0 ? "ArrowLeft" : "ArrowRight";
  return { pitch, coast, targetPitch, turn, tolerance: margin * degrees };
}
