import { orbitalElements, mapOrbit } from "./orbit";
import { EARTH, moonPosition, moonVelocity, distanceToMoonSurface } from "./physics";
import { advanceMotion } from "./dynamics";
import { relativeMotion, traceStep } from "./world";
import { trajectory, type Trajectory } from "./transfer";
import type { DetachedStage, FlightState, Motion, RocketConfig, Vector2 } from "./types";

// 月面软着陆阈值：相对月球速度低于此值视为成功着陆而非坠毁
export const MOON_LANDING_SPEED_LIMIT = 18;
export const SEPARATION_SECONDS = 4.5;

export function landingGearTarget(state: FlightState, height = distanceToMoonSurface(state.position,state.elapsed,state.gravityModel)) {
  return state.currentStage === 2 && (state.gear === "open" || (state.gear === undefined && height < 3200));
}

export function landingGearExtension(state: FlightState, height = distanceToMoonSurface(state.position,state.elapsed,state.gravityModel)) {
  if (state.currentStage !== 2) return 0;
  const smooth = (t: number) => t <= 0 ? 0 : t >= 1 ? 1 : t*t*(3-2*t);
  if (state.gear === undefined) return smooth((3200-height)/2750);
  const end = state.gear === "open" ? 1 : 0;
  if (state.gearStart === undefined || state.gearFrom === undefined) return end;
  const t = smooth((state.elapsed-state.gearStart)/1.15);
  return state.gearFrom*(1-t) + end*t;
}

export function massForStage(config: RocketConfig, stageIndex: number): number {
  return config.payloadMass + config.stages.slice(stageIndex).reduce((sum, stage) => sum + stage.wetMass, 0);
}

export function createInitialFlightState(config: RocketConfig, gravityModel: FlightState["gravityModel"] = "perturbed"): FlightState {
  const position = { x: 0, y: EARTH.radius };
  const velocity = { x: 0, y: 0 };
  const mass = massForStage(config, 0);
  return {
    gravityModel,
    aerodynamics: gravityModel === "perturbed" ? undefined : "compressible",
    position,
    velocity,
    angle: Math.PI / 2,
    angularVelocity: 0,
    throttle: 0,
    currentStage: 0,
    mass,
    initialMass: mass,
    ignited: false,
    crashed: false,
    landed: false,
    elapsed: 0,
    altitude: 0,
    acceleration: 0,
    dynamicPressure: 0,
    orbit: orbitalElements({ position, velocity }),
    prevRadialVel: 0
  };
}

/** 指令可能早于下一个固定步被展示或存档。零步长只结算当下受力，旧回放保留原读数。 */
export function refreshForces(state: FlightState, config: RocketConfig): FlightState {
  if (!state.aerodynamics || state.landed || state.crashed) return state;
  const { acceleration, dynamicPressure, prevRadialVel } = advanceMotion(state, config.stages[state.currentStage]!, 0);
  return { ...state, acceleration, dynamicPressure, prevRadialVel };
}

export function separateStage(state: FlightState, config: RocketConfig): FlightState {
  if (state.currentStage >= config.stages.length - 1) return state;
  const currentStage = state.currentStage + 1;
  const upper = {
    ...state,
    currentStage,
    mass: massForStage(config, currentStage),
    ignited: false
  };
  if (!state.aerodynamics || state.altitude <= .001) return refreshForces(upper, config);

  // 弹簧只赋予两段 1.5 m/s 的轴向相对速度。按对方质量分配速度增量，保持质心速度不变。
  const release = (mass: number) => ({
    x: state.velocity.x + 1.5 * mass / state.mass * Math.cos(state.angle),
    y: state.velocity.y + 1.5 * mass / state.mass * Math.sin(state.angle)
  });
  const detached = {
    index: state.currentStage, releasedAt: state.elapsed, position: state.position,
    velocity: release(-upper.mass), angle: state.angle, angularVelocity: state.angularVelocity
  };
  const velocity = release(state.mass - upper.mass);
  const orbit = orbitalElements({ position: state.position, velocity });
  return refreshForces({ ...upper, velocity, detached, earlierStage: state.detached, orbit }, config);
}

function coastStage(state: FlightState, stage: DetachedStage, config: RocketConfig, dt: number) {
  if (state.elapsed + dt - stage.releasedAt >= SEPARATION_SECONDS) return;
  const hardware = config.stages[stage.index]!;
  const next = advanceMotion({
    ...stage, elapsed: state.elapsed, gravityModel: state.gravityModel, aerodynamics: state.aerodynamics,
    mass: hardware.wetMass, ignited: false, throttle: 0
  }, hardware, dt);
  const { position, velocity, angle, angularVelocity } = next;
  if (next.altitude <= 0 || relativeMotion(next, "moon").gap <= 0 || !Number.isFinite(position.x + position.y)) return;
  return { ...stage, position, velocity, angle, angularVelocity };
}

/** 接触前后分别读数。法向向下为正，切向以当地顺时针为正。 */
export function moonInstruments(state: Motion & { angle: number }) {
  const m = moonPosition(state.elapsed,state.gravityModel), v = moonVelocity(state.elapsed,state.gravityModel);
  const normal = Math.atan2(state.position.y - m.y, state.position.x - m.x);
  const x = Math.cos(normal), y = Math.sin(normal);
  const vx = state.velocity.x - v.x, vy = state.velocity.y - v.y;
  return {
    descent: -(vx * x + vy * y),
    drift: vx * y - vy * x,
    tilt: Math.atan2(Math.sin(state.angle - normal), Math.cos(state.angle - normal))
  };
}

export function stepFlight(state: FlightState, config: RocketConfig, dt: number): FlightState {
  const stage = config.stages[state.currentStage];
  if (!stage || state.crashed || state.landed || dt <= 0) return state;
  const at = (offset: number) => advanceMotion(state, stage, offset);
  const next = at(dt);
  if (![next.altitude, next.velocity.x, next.velocity.y, next.elapsed].every(Number.isFinite)) {
    return { ...state, crashed: true, impact: "invalid", ignited: false, throttle: 0, angularVelocity: 0 };
  }
  if (next.altitude === 0 && next.velocity.x === 0 && next.velocity.y === 0) return { ...state, ...next };
  const { sample, impact } = traceStep(state, next, at);
  const resolved = { ...state, ...sample, orbit: orbitalElements(sample) };
  if (state.detached) resolved.detached = impact ? undefined : coastStage(state, state.detached, config, dt);
  if (state.earlierStage) resolved.earlierStage = impact ? undefined : coastStage(state, state.earlierStage, config, dt);
  if (!impact) return resolved;
  const stopped = { ...resolved, impact, ignited: false, throttle: 0, angularVelocity: 0 };
  if (impact === "moon" && state.aerodynamics) stopped.contact = moonInstruments(sample);
  if (impact === "earth" || relativeMotion(sample, "moon").speed > MOON_LANDING_SPEED_LIMIT) {
    return { ...stopped, crashed: true };
  }
  const velocity = moonVelocity(sample.elapsed,sample.gravityModel);
  return { ...stopped, velocity, landed: true, acceleration: 0, dynamicPressure: 0,
    orbit: orbitalElements({ position: sample.position, velocity }), prevRadialVel: 0 };
}

/** 画面只外推一次短点火，让当前弹道和点火后的落点都能看清。 */
export function burnPreviewSeconds(altitude: number, lowAltitudeSeconds = Math.min(6, 1 + Math.sqrt(Math.max(0, altitude) / 400))): number {
  const t = Math.max(0, Math.min(1, (altitude - 35_000) / 85_000));
  return lowAltitudeSeconds - (lowAltitudeSeconds - 2) * t * t * (3 - 2 * t);
}

export function predictFlightPath(state: FlightState, config: RocketConfig, horizon: number, dt: number): Vector2[] {
  // 仿真接口允许请求长达一分钟的低空连续点火，不受画面取景限制。
  return forecastFlight(state, config, horizon, dt, burnPreviewSeconds(state.altitude, 60)).points;
}

export function coastOrbit(state: FlightState, config: RocketConfig, afterBurn = false) {
  return mapOrbit(state, { mass: state.mass, stage: config.stages[state.currentStage]! }, afterBurn);
}

export function forecastFlight(
  state: FlightState, config: RocketConfig, horizon: number, dt: number, burnSeconds = burnPreviewSeconds(state.altitude)
): Trajectory {
  if (state.landed || state.crashed) return trajectory([], "inactive");
  if (!(dt > 0 && horizon > 0 && burnSeconds >= 0 && Number.isFinite(dt + horizon + burnSeconds))) {
    return trajectory([], "invalid");
  }
  const thrusting = state.ignited && state.throttle > 0;
  const duration = thrusting ? Math.min(horizon, burnSeconds) : 0;
  const samples: Motion[] = [state];
  // 脱落级不再影响主箭。推力变化和残余转动对落点敏感，积分步长比绘图间隔更短。
  let current = state.detached || state.earlierStage ? { ...state, detached: undefined, earlierStage: undefined } : state;
  const continuous = state.gravityModel === "continuous";
  const spacing = Math.min(continuous || state.aerodynamics ? .1 : .25, dt);
  const tick = Math.min(1 / 120, dt);
  const substeps = continuous ? Math.max(1, Math.floor(spacing / tick)) : state.aerodynamics ? Math.ceil(spacing / .025) : 1;
  // 消去整步时长的舍入尾数，避免 4.300000000000001 秒之类的窗口追加零长线段。
  const steps = continuous ? Math.max(1, Math.ceil(duration / tick * (1 - 2 * Number.EPSILON)))
    : Math.max(1, Math.ceil(duration / spacing)) * substeps;
  if (steps > 10_000) return trajectory(samples, "budget");
  const interval = continuous ? tick : duration / steps;
  for (let i = 0; i < steps && duration > 0; i++) {
    // 只缩短末步。预估时长连续跨过绘图间隔时，不能重排此前的转向和点火步。
    const last = i + 1 === steps;
    const next = stepFlight(current, config, last && continuous && steps * tick > duration ? duration - i * tick : interval);
    if (next.crashed || next.landed) {
      samples.push(next);
      if (next.impact === "moon") return trajectory(samples, "moon-impact", { kind: "impact", sample: next, altitude: 0 });
      return trajectory(samples, next.impact === "earth" ? "earth-impact" : "invalid");
    }
    current = next;
    if (last || (i + 1) % substeps === 0) samples.push(current);
  }
  if (duration >= horizon) return trajectory(samples, "time");
  const coast = coastOrbit({ ...current, orbit: orbitalElements(current) }, config, duration > 0);
  if (!thrusting) return coast;
  return trajectory(samples.concat(coast.samples.slice(1)), coast.end, coast.approach);
}
