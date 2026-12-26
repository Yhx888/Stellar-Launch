import { circularOrbitSpeed } from "../simulation/orbit";
import { ANGULAR_DAMPING, moonPosition } from "../simulation/physics";
import type { FlightState } from "../simulation/types";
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
