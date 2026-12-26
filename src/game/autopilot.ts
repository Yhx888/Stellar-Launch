import type { FlightState, RocketConfig, Vector2 } from "../simulation/types";
import { coastOrbit } from "../simulation/flight";
import { dot, magnitude } from "../simulation/vector";
import { EARTH, MOON, MOON_SOI_RADIUS, moonPosition, moonVelocity } from "../simulation/physics";

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function autopilotTargetAngle(position: Vector2, altitude: number, _periapsis: number = 0, _apoapsis: number = 0): number {
  const radialAngle = Math.atan2(position.y, position.x);
  if (altitude > 120_000) {
    return radialAngle - Math.PI / 2;
  }
  // 2 km - 120 km：平滑重力转弯（从径向转到顺行）
  const turn = smoothstep(2_000, 120_000, altitude);
  return radialAngle - turn * (Math.PI / 2);
}

const MIN_PERIAPSIS = 100_000;
const MAX_ECCENTRICITY = 0.12;
// 大推力下提前注入：距远地点 70 km 内就恢复燃烧，砍掉爬升末段最慢的滑行
const APOAPSIS_COAST_DISTANCE = 70_000;

export function autopilotThrottle(state: FlightState): number {
  if (state.orbit.periapsis >= MIN_PERIAPSIS && state.orbit.eccentricity < MAX_ECCENTRICITY) return 0;

  const radialVelocity = dot(state.position, state.velocity) / magnitude(state.position);
  if (
    state.orbit.apoapsis > 180_000
    && state.orbit.periapsis < MIN_PERIAPSIS
    && state.altitude < state.orbit.apoapsis - APOAPSIS_COAST_DISTANCE
    && radialVelocity > 0
  ) return 0;

  const speedKms = magnitude(state.velocity) / 1000;
  if (speedKms >= 7.5) return 0.5;
  if (speedKms >= 7.0) return 0.8;

  return 1;
}

export function shouldStage(stageIndex: number, altitude: number): boolean {
  return (stageIndex === 0 && altitude >= 35_000) || (stageIndex === 1 && altitude >= 105_000);
}

export function shortestAngleDifference(from: number, to: number): number {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from));
}

// —— 地月全程自动驾驶相位机：入轨→收油→等窗口→对准→TLI→巡航→动力下降→着陆 ——

export const PILOT_PHASES = ["ASCENT", "SHUTDOWN", "WAIT", "ALIGN", "TLI", "CRUISE", "DESCENT", "LANDED"] as const;
export type MoonMissionPhase = typeof PILOT_PHASES[number];

export interface AutopilotPlan {
  phase: MoonMissionPhase;
  targetAngle: number;
  throttle: number;
  timeScale: number;
  ignite: boolean;
  stage: boolean;
}

function wrapAngle(angle: number): number {
  const w = angle % (2 * Math.PI);
  return w > Math.PI ? w - 2 * Math.PI : w < -Math.PI ? w + 2 * Math.PI : w;
}

const TLI_APOAPSIS_TARGET = MOON.orbitRadius * 0.99 - EARTH.radius;
const DESCENT_DISTANCE = MOON_SOI_RADIUS * 0.95;
const FINAL_APPROACH_HEIGHT = 30_000;
export const LOW_ORBIT_LIMIT = 2_000_000;
const ALIGN_WINDOW = 0.16;
const BURN_WINDOW = 0.05;
const WAIT_SCALE = 64;

// 自动驾驶限制油门：留出推力余量让手动驾驶可以飞得更猛，增加可玩性
export const AUTOPILOT_THROTTLE_CAP = 0.85;
export const THROTTLE_RATE = 0.85;

export class MoonMissionAutopilot {
  phase: MoonMissionPhase = "ASCENT";

  constructor(private readonly config: RocketConfig) {}

  /** 仅在接管时推断相位。没有可用的制导方案时保留手动驾驶。 */
  sync(state: FlightState, cutoff?: () => FlightState): boolean {
    if (state.landed) {
      this.phase = "LANDED";
    } else if (this.distanceToMoonCenter(state) <= MOON_SOI_RADIUS) {
      this.phase = "DESCENT";
    } else if (!state.aerodynamics && state.orbit.apoapsis >= TLI_APOAPSIS_TARGET && !state.orbit.stable) {
      // 保留旧回放按远地点切换的时机。
      this.phase = "CRUISE";
    } else if (this.phase === "TLI" && (!state.aerodynamics || state.orbit.apoapsis < TLI_APOAPSIS_TARGET)
        && state.ignited && state.throttle > 0 && state.orbit.periapsis >= MIN_PERIAPSIS
        && state.altitude - state.orbit.periapsis <= APOAPSIS_COAST_DISTANCE && Math.abs(this.phaseError(state)) <= BURN_WINDOW) {
      // 短暂接管后仍处于近地点点火窗口。此时偏心率正在增加，重新圆化会抵消已获得的速度。
      return true;
    } else if (state.aerodynamics && state.orbit.apoapsis + EARTH.radius >= MOON.orbitRadius - DESCENT_DISTANCE) {
      // 远地点只能说明飞得到月球的轨道带。只有收油后仍会进入下降范围，才允许高速巡航。
      const { approach } = coastOrbit(cutoff?.() ?? state, this.config);
      if (approach && approach.altitude + MOON.radius <= DESCENT_DISTANCE) {
        this.phase = "CRUISE";
      } else {
        this.phase = "ASCENT";
        return this.canCircularize(state);
      }
    } else if (state.orbit.stable) {
      this.phase = state.throttle > 0.005 ? "SHUTDOWN" : "WAIT";
    } else {
      this.phase = "ASCENT";
    }
    return true;
  }

  plan(state: FlightState): AutopilotPlan {
    if (state.landed) {
      this.phase = "LANDED";
    } else if (this.phase === "ASCENT" && state.orbit.stable) {
      this.phase = state.throttle > 0.005 ? "SHUTDOWN" : "WAIT";
    } else if (this.phase === "SHUTDOWN" && state.throttle <= 0.005) {
      this.phase = "WAIT";
    } else if (this.phase === "WAIT" && this.waitSeconds(state) === 0) {
      this.phase = "ALIGN";
    } else if (this.phase === "ALIGN" && Math.abs(this.phaseError(state)) <= BURN_WINDOW) {
      this.phase = "TLI";
    } else if (this.phase === "TLI" && state.orbit.apoapsis >= TLI_APOAPSIS_TARGET) {
      this.phase = "CRUISE";
    } else if (this.phase === "CRUISE" && this.distanceToMoonCenter(state) <= DESCENT_DISTANCE) {
      this.phase = "DESCENT";
    }

    const prograde = Math.atan2(state.velocity.y, state.velocity.x);
    switch (this.phase) {
      case "ASCENT":
        if (state.altitude > 120_000) {
          // 闭环圆化：朝“圆轨道速度差”方向燃烧，同时消径向速度，
          // 避免大推力下顺行燃烧把远地点越抽越高后陷入漫长弹道滑行
          return this.circularizePlan(state);
        }
        return {
          phase: this.phase,
          targetAngle: autopilotTargetAngle(state.position, state.altitude),
          throttle: autopilotThrottle(state) * AUTOPILOT_THROTTLE_CAP,
          timeScale: 1,
          ignite: !state.ignited,
          stage: state.ignited && shouldStage(state.currentStage, state.altitude)
        };
      case "SHUTDOWN":
        return { phase: this.phase, targetAngle: prograde, throttle: 0, timeScale: 1, ignite: false, stage: false };
      case "ALIGN":
        // 对准段只需保持顺行滞空等相位收敛，16× 不影响点火窗口精度
        return { phase: this.phase, targetAngle: prograde, throttle: 0, timeScale: 16, ignite: false, stage: false };
      case "WAIT":
        return { phase: this.phase, targetAngle: prograde, throttle: 0, timeScale: WAIT_SCALE, ignite: false, stage: false };
      case "TLI":
        return { phase: this.phase, targetAngle: prograde, throttle: AUTOPILOT_THROTTLE_CAP, timeScale: 1, ignite: !state.ignited, stage: false };
      case "CRUISE": {
        const timeScale = this.distanceToMoonCenter(state) > MOON_SOI_RADIUS ? 64 : 16;
        return { phase: this.phase, targetAngle: prograde, throttle: 0, timeScale, ignite: false, stage: false };
      }
      case "DESCENT":
        return this.descentPlan(state);
      case "LANDED":
        return { phase: this.phase, targetAngle: state.angle, throttle: 0, timeScale: 1, ignite: false, stage: false };
    }
  }

  private distanceToMoonCenter(state: FlightState): number {
    const moon = moonPosition(state.elapsed);
    return Math.hypot(state.position.x - moon.x, state.position.y - moon.y);
  }

  private canCircularize(state: FlightState): boolean {
    if (state.altitude <= 120_000 || state.altitude > LOW_ORBIT_LIMIT) return false;
    const radius = magnitude(state.position);
    const brake = this.config.stages[state.currentStage]!.thrust * AUTOPILOT_THROTTLE_CAP / state.mass - EARTH.mu / radius ** 2;
    if (brake <= 0) return false;
    // 给掉头和建立推力留四秒，再按匀减速估算制动距离。圆化前不能跌回转弯段或冲出近地引力区。
    const distance = (speed: number) => speed * (4 + speed / (2 * brake));
    const descent = Math.max(0, -dot(state.position, state.velocity) / radius);
    const excess = Math.max(0, magnitude(state.velocity) - Math.sqrt(EARTH.mu / radius));
    return state.altitude - distance(descent) > 120_000
      && radius + distance(excess) < MOON.orbitRadius - MOON_SOI_RADIUS;
  }

  /** 高空闭环圆化：把速度直接收敛到当前半径的圆轨道速度 */
  private circularizePlan(state: FlightState): AutopilotPlan {
    const r = magnitude(state.position);
    const vCirc = Math.sqrt(EARTH.mu / r);
    // 切向取当前角动量方向，与重力转弯的飞行方向一致
    const sign = state.position.x * state.velocity.y - state.position.y * state.velocity.x >= 0 ? 1 : -1;
    const desired = { x: (-state.position.y / r) * sign * vCirc, y: (state.position.x / r) * sign * vCirc };
    const error = { x: desired.x - state.velocity.x, y: desired.y - state.velocity.y };
    const errMag = magnitude(error);
    const targetAngle = Math.atan2(error.y, error.x);
    const alignment = Math.cos(shortestAngleDifference(state.angle, targetAngle));
    // 线性收油期间仍会积累速度，按剩余速度差反推关机前的油门上限。
    const acceleration = this.config.stages[state.currentStage]!.thrust / state.mass;
    const throttle = Math.sqrt(2 * THROTTLE_RATE * errMag / acceleration);
    return {
      phase: this.phase,
      targetAngle,
      throttle: alignment > 0.86 ? Math.min(AUTOPILOT_THROTTLE_CAP, throttle) : 0,
      timeScale: 1,
      ignite: !state.ignited,
      stage: state.ignited && shouldStage(state.currentStage, state.altitude)
    };
  }

  /** 近圆轨道上按相对角速度估算玩家还需等待的秒数。 */
  waitSeconds(state: FlightState): number {
    const error = this.phaseError(state);
    if (Math.abs(error) <= BURN_WINDOW) return 0;
    const { position, velocity } = state;
    const omega = (position.x * velocity.y - position.y * velocity.x) / dot(position, position);
    const rate = MOON.angularSpeed - omega;
    // 误差正在增大时已经错过本次窗口，等下一圈再降到对准倍率。
    if (Math.abs(error) <= ALIGN_WINDOW && error * rate < 0) return 0;
    if (Math.abs(rate) < 1e-12) return Infinity;
    const sweep = (-Math.sign(rate) * error - ALIGN_WINDOW + 2 * Math.PI) % (2 * Math.PI);
    return sweep / (Math.abs(rate) * WAIT_SCALE);
  }

  /** 霍曼转移相位差：为 0 时点火可在到达远地点时与月球交会 */
  private phaseError(state: FlightState): number {
    const r1 = magnitude(state.position);
    const a = (r1 + MOON.orbitRadius) / 2;
    const transferTime = Math.PI * Math.sqrt(a ** 3 / EARTH.mu);
    const rocketAngle = Math.atan2(state.position.y, state.position.x);
    const moonAtArrival = MOON.initialAngle + MOON.angularSpeed * (state.elapsed + transferTime);
    return wrapAngle(moonAtArrival - (rocketAngle + Math.PI));
  }

  /** 动力下降：把月面相对速度收敛到保守刹车剖面，近面软着陆 */
  private descentPlan(state: FlightState): AutopilotPlan {
    const moon = moonPosition(state.elapsed);
    const moonVel = moonVelocity(state.elapsed);
    const rel = { x: state.position.x - moon.x, y: state.position.y - moon.y };
    const relV = { x: state.velocity.x - moonVel.x, y: state.velocity.y - moonVel.y };
    const relDist = magnitude(rel);
    const moonAltitude = relDist - MOON.radius;
    const up = { x: rel.x / relDist, y: rel.y / relDist };
    const thrust = this.config.stages[state.currentStage]?.thrust ?? 0;
    const gravityMoon = MOON.mu / (relDist ** 2);
    const maxAccel = thrust / state.mass;
    const brake = maxAccel * 0.25;
    // 为收油留出 1.5 秒，越接近月面越平缓地过渡到 3 m/s。
    const reserve = 1.5 * brake;
    const speed = Math.sqrt(reserve ** 2 + 2 * brake * Math.max(moonAltitude, 0));
    const targetDescent = Math.min(4_500, 3 + speed - reserve);
    const deceleration = targetDescent < 4_500 ? brake * targetDescent / speed : 0;
    const radial = dot(relV, up);
    let lift = gravityMoon + deceleration - 1.2 * (radial + targetDescent);
    if (state.aerodynamics && moonAltitude <= FINAL_APPROACH_HEIGHT && lift <= 0) {
      // 末段若降得太慢，让月球引力恢复下降，避免掉头向地面加速后转不回来。
      // 横向速度超过接地目标时仍允许切向制动，低空环月才能脱轨。
      const drift = relV.x * up.y - relV.y * up.x;
      if (Math.abs(drift) <= 3) {
        return { phase: this.phase, targetAngle: Math.atan2(up.y, up.x), throttle: 0, timeScale: 1, ignite: false, stage: false };
      }
      lift = 0;
    }
    // 横向漂移单独阻尼，避免很小的速度误差让箭体反复掉头。
    const command = {
      x: up.x * lift - 0.25 * (relV.x - up.x * radial),
      y: up.y * lift - 0.25 * (relV.y - up.y * radial)
    };
    const thrustDir = Math.atan2(command.y, command.x);
    // 仅在推力方向与需求大致对齐时加油，避免转向期间反向加速
    const alignment = Math.cos(shortestAngleDifference(state.angle, thrustDir));
    return {
      phase: this.phase,
      targetAngle: thrustDir,
      throttle: alignment > 0.86 ? Math.min(AUTOPILOT_THROTTLE_CAP, magnitude(command) / maxAccel) : 0,
      timeScale: moonAltitude > 1_200_000 ? 64 : moonAltitude > 150_000 ? 16 : moonAltitude > FINAL_APPROACH_HEIGHT ? 4 : 1,
      ignite: !state.ignited,
      stage: false
    };
  }
}
