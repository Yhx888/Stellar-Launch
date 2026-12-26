import type { FlightState, Motion, RocketConfig, Vector2 } from "../simulation/types";
import type { Trajectory } from "../simulation/transfer";
import { coastOrbit } from "../simulation/flight";
import { dot, magnitude } from "../simulation/vector";
import { EARTH, MOON, MOON_SOI_RADIUS, moonPosition, moonRate, moonVelocity, totalGravityAcceleration } from "../simulation/physics";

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
// 倍率在一帧开始时采样，必须在转入制动姿态前先降速，覆盖低帧率下的巡航余量。
const BRAKE_TURN_MARGIN = 20_000;
const FINAL_APPROACH_HEIGHT = 30_000;
export const LOW_ORBIT_LIMIT = 2_000_000;
const ALIGN_WINDOW = 0.16;
const BURN_WINDOW = 0.05;
const WAIT_SCALE = 64;

// 自动驾驶限制油门：留出推力余量让手动驾驶可以飞得更猛，增加可玩性
export const AUTOPILOT_THROTTLE_CAP = 0.85;
export const THROTTLE_RATE = 0.85;

function turnLimitedScale(state: FlightState, angleError: number, requested: number): number {
  if (state.gravityModel !== "continuous" || requested <= 2) return requested;
  // 按 controlResponse 的姿态增益估计画面角速度，已经对准也需顾及余转。
  const turnRate = Math.max(.8 * Math.abs(angleError), Math.abs(state.angularVelocity));
  return turnRate * requested > 5 ? 2 : requested;
}

export class MoonMissionAutopilot {
  phase: MoonMissionPhase = "ASCENT";

  constructor(private readonly config: RocketConfig, private readonly unversionedReplay = false) {}

  /** 仅在接管时推断相位。没有可用的制导方案时保留手动驾驶。 */
  sync(state: FlightState, cutoff?: () => FlightState): boolean {
    if (state.landed) {
      this.phase = "LANDED";
    } else if (this.distanceToMoonCenter(state) <= MOON_SOI_RADIUS) {
      this.phase = "DESCENT";
    } else if (!state.aerodynamics && state.orbit.apoapsis >= TLI_APOAPSIS_TARGET && !state.orbit.stable) {
      // 保留旧回放按远地点切换的时机。
      this.phase = "CRUISE";
    } else if (state.gravityModel === "continuous" && state.currentStage === 2 && this.transferManeuver(state, false)?.injecting) {
      // 手飞也能发起奔月点火。按仪表的顺行条件接续，避免先反推圆化并覆盖原来的轨道检查点。
      this.phase = "TLI";
    } else if (state.gravityModel !== "continuous" && !this.unversionedReplay && this.phase === "TLI"
        && (!state.aerodynamics || state.orbit.apoapsis < TLI_APOAPSIS_TARGET)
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
      case "TLI":
        return { phase: this.phase, targetAngle: prograde, throttle: AUTOPILOT_THROTTLE_CAP, timeScale: 1, ignite: !state.ignited, stage: false };
      case "ALIGN":
      case "WAIT":
      case "CRUISE": {
        let requested = this.phase === "ALIGN" ? 16 : WAIT_SCALE;
        if (this.phase === "CRUISE") {
          const distance = this.distanceToMoonCenter(state);
          if (state.gravityModel === "continuous") {
            // 收油还会产生近一秒的推力。提前加速会让整段增速和触月倒计时在一帧内跳完。
            requested = state.ignited && state.throttle > 0 ? 1
              : distance < DESCENT_DISTANCE + BRAKE_TURN_MARGIN ? 4 : 64;
          } else requested = distance > MOON_SOI_RADIUS ? 64 : 16;
        }
        const timeScale = turnLimitedScale(state, shortestAngleDifference(state.angle, prograde), requested);
        return { phase: this.phase, targetAngle: prograde, throttle: 0, timeScale, ignite: false, stage: false };
      }
      case "DESCENT":
        return this.descentPlan(state);
      case "LANDED":
        return { phase: this.phase, targetAngle: state.angle, throttle: 0, timeScale: 1, ignite: false, stage: false };
    }
  }

  private distanceToMoonCenter(state: FlightState): number {
    const moon = moonPosition(state.elapsed,state.gravityModel);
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
    if (Math.abs(error) <= (this.unversionedReplay ? ALIGN_WINDOW : BURN_WINDOW)) return 0;
    const { position, velocity } = state;
    const omega = (position.x * velocity.y - position.y * velocity.x) / dot(position, position);
    const rate = moonRate(state.gravityModel) - omega;
    // 误差正在增大时已经错过本次窗口，等下一圈再降到对准倍率。
    if (Math.abs(error) <= ALIGN_WINDOW && error * rate < 0) return 0;
    if (Math.abs(rate) < 1e-12) return Infinity;
    const sweep = (-Math.sign(rate) * error - ALIGN_WINDOW + 2 * Math.PI) % (2 * Math.PI);
    return sweep / (Math.abs(rate) * WAIT_SCALE);
  }

  /** 顺行瞬时增速用 m/s，窗口倒计时用仿真秒，与实际播放倍率无关。 */
  transferEstimate(state: FlightState, path: Trajectory | undefined, automatic: boolean) {
    if (!path) return;
    const maneuver = this.transferManeuver(state, automatic);
    if (!maneuver) return;
    const { ready, error, deltaV } = maneuver;
    const seconds = ready ? 0 : this.secondsToBurn(path, error);
    if (seconds === undefined || !Number.isFinite(seconds)) return;
    return { seconds, deltaV, ready } as const;
  }

  private transferManeuver(state: FlightState, automatic: boolean) {
    const { position, velocity, orbit } = state;
    if (state.crashed || state.landed || state.altitude > LOW_ORBIT_LIMIT
      || orbit.periapsis < MIN_PERIAPSIS || orbit.apoapsis >= TLI_APOAPSIS_TARGET) return;
    const momentum = position.x * velocity.y - position.y * velocity.x;
    if (!(momentum * moonRate(state.gravityModel) > 0)) return;

    const error = this.phaseError(state);
    const ready = Math.abs(error) <= BURN_WINDOW;
    const radius = magnitude(position), speed = magnitude(velocity);
    const powered = state.ignited && state.throttle > 0;
    const coasting = !powered && orbit.stable && orbit.apoapsis <= LOW_ORBIT_LIMIT
      && (!automatic || this.phase === "WAIT" || this.phase === "ALIGN");
    // 顺行点火会抬高偏心率，但不改变速度方向。此方向可达的最小偏心率是 |径向速度| / 速率。
    const injecting = ready && powered
      && Math.abs(dot(position, velocity)) < MAX_ECCENTRICITY * radius * speed
      && (automatic ? this.phase === "TLI"
        : Math.abs(shortestAngleDifference(state.angle, Math.atan2(velocity.y, velocity.x))) < .1);
    if (!coasting && !injecting) return;

    // 把当前速度等比例放大。由角动量得到远地点速度与点火后速度之比，再用机械能守恒反求增速。
    const target = EARTH.radius + TLI_APOAPSIS_TARGET;
    const ratio = momentum / (target * speed);
    const square = 2 * EARTH.mu * (1 / radius - 1 / target) / (1 - ratio * ratio);
    const deltaV = Math.sqrt(square) - speed;
    if (!(deltaV > 0 && Number.isFinite(deltaV))) return;
    return { ready, error, deltaV, injecting };
  }

  private secondsToBurn({ end, samples }: Trajectory, error: number) {
    if (end !== "closed" || samples.length < 2) return;
    const initial = samples[0]!, period = samples.at(-1)!.elapsed - initial.elapsed;
    const turn = 2 * Math.PI;
    const gain = turn + moonRate(initial.gravityModel) * period;
    if (!(period > 0 && gain > 0)) return;
    // 当前顺行近地椭圆上相对相位单调递增。越过窗口后按整圈相位增量跳到下一次接近。
    const sweep = (turn - BURN_WINDOW - error) % turn;
    const cycles = Math.floor(sweep / gain);
    const remaining = sweep - cycles * gain;
    // 在本帧已有的定时轨道样本里二分，计入沿椭圆变化的角速度和转移时长。
    let lo = 0, hi = samples.length - 1, start = 0, finish = gain;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      const advance = (this.phaseError(samples[mid]!) - error + turn) % turn;
      if (advance < remaining) { lo = mid; start = advance; }
      else { hi = mid; finish = advance; }
    }
    const part = (remaining - start) / (finish - start);
    return cycles * period + (samples[lo]!.elapsed - initial.elapsed)
      + part * (samples[hi]!.elapsed - samples[lo]!.elapsed);
  }

  /** 霍曼转移相位差：为 0 时点火可在到达远地点时与月球交会 */
  private phaseError(state: Motion): number {
    const r1 = magnitude(state.position);
    const a = (r1 + MOON.orbitRadius) / 2;
    const transferTime = Math.PI * Math.sqrt(a ** 3 / EARTH.mu);
    const rocketAngle = Math.atan2(state.position.y, state.position.x);
    const moonAtArrival = MOON.initialAngle + moonRate(state.gravityModel) * (state.elapsed + transferTime);
    return wrapAngle(moonAtArrival - (rocketAngle + Math.PI));
  }

  /** 动力下降：把月面相对速度收敛到保守刹车剖面，近面软着陆 */
  private descentPlan(state: FlightState): AutopilotPlan {
    const moon = moonPosition(state.elapsed,state.gravityModel);
    const moonVel = moonVelocity(state.elapsed,state.gravityModel);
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
    if (state.gravityModel === "continuous") {
      // 月面坐标中的径向速度变化还包含地球潮汐、月心公转和横向运动。以同一重力场计算所需推力。
      const g = totalGravityAcceleration(state.position,state.elapsed,state.gravityModel);
      const w2 = moonRate(state.gravityModel)**2;
      const relative = { x:g.x + w2*moon.x, y:g.y + w2*moon.y };
      const radial = dot(relV,up);
      const drift = relV.x*up.y - relV.y*up.x;
      const down = 3 + speed - reserve;
      // 远距离滑行时只修正横移。进入制动区再削减相对速度，不能为了赶时间反向朝月面猛推。
      const limit = 1530 + .00105*moonAltitude;
      // 两条制动曲线的交界处使用连续的一阶导数，避免末段油门跳变。
      const band = 180;
      const blend = Math.min(1,Math.max(0,.5+.5*(down-limit)/band));
      const target = down*(1-blend) + limit*blend - band*blend*(1-blend);
      // 超速接管时目标随实际下降速度缩紧，再为发动机的响应滞后补一份超速余量。
      const overspeed = Math.max(0,-radial-target);
      const deceleration = (target+2*overspeed)*((1-blend)*brake/speed + blend*.00105);
      const freeRadial = dot(relative,up) + drift*drift/relDist;
      const needed = deceleration - 1.2*(radial+target) - freeRadial;
      const nearSurface = moonAltitude <= FINAL_APPROACH_HEIGHT;
      const driftSpeed = Math.abs(drift);
      const floor = !nearSurface && radial > -100
        ? -Math.min(.06*maxAccel, .12*(radial+100)) : 0;
      const capture = Math.min(.32, .001*Math.max(0,-radial-1600));
      // 远处保留切向速度，避免先横向猛推、再反向抵消地球潮汐。高速侧掠接管时提前制动。
      const farDamping = .0004 + .0036 * smoothstep(1000, 2200, driftSpeed);
      const damping = .25 - (.25 - farDamping) * smoothstep(120_000, 400_000, moonAltitude);
      const lateral = (radial/relDist-damping)*drift - (relative.x*up.y-relative.y*up.x);
      const fastTurn = nearSurface && driftSpeed > 100;
      const axisUp = fastTurn ? Math.cos(state.angle)*up.x + Math.sin(state.angle)*up.y : 0;
      let lift = Math.max(floor + capture, needed);
      if (nearSurface) {
        // 横移时抵消下沉。高速掉头若箭头朝下，先将目标抬过当地水平，避免贴地缓慢对准。
        const support = smoothstep(4, 20, driftSpeed) * Math.max(0, -freeRadial - 1.6*radial);
        lift = Math.max(lift, support, -axisUp * Math.abs(lateral));
      }
      const coast = lift===0 && Math.abs(lateral)<.8 && driftSpeed<6;
      const command = { x:up.x*lift + up.y*lateral, y:up.y*lift - up.x*lateral };
      const targetAngle = coast ? Math.atan2(up.y,up.x) : Math.atan2(command.y,command.x);
      const angleError = shortestAngleDifference(state.angle, targetAngle);
      const facing = Math.cos(angleError);
      // 高速掉头要等箭轴回到当地水平附近，低速修正时渐增油门，避免反复开关。
      const alignment = nearSurface && !fastTurn ? smoothstep(.65, .94, facing) : Number(facing > .94);
      const throttle = coast || axisUp < -.015 ? 0 : alignment * Math.min(AUTOPILOT_THROTTLE_CAP, magnitude(command)/maxAccel);
      const requested = moonAltitude > 480_000 ? 64 : moonAltitude > 90_000 ? 16 : moonAltitude > 16_000 ? 4 : 1;
      return {
        phase:this.phase, targetAngle, throttle, ignite: !state.ignited && throttle>0, stage:false,
        timeScale: turnLimitedScale(state, angleError, requested)
      };
    }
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
