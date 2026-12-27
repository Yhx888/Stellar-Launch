import { massForStage, MOON_LANDING_SPEED_LIMIT, SEPARATION_SECONDS } from "../simulation/flight";
import { orbitalElements } from "../simulation/orbit";
import { EARTH } from "../simulation/physics";
import { relativeMotion } from "../simulation/world";
import { FIXED_DT } from "./clock";
import { FLIGHT_PHASES, type FlightState, type RocketConfig } from "../simulation/types";
import { isFlightKey, type FlightKey } from "./controls";
import { PILOT_PHASES } from "./autopilot";
import { TIME_SCALES, type FixedStepSimulator } from "./simulator";

type Snapshot = ReturnType<FixedStepSimulator["snapshot"]>;
type Action = { code: FlightKey; pressed: boolean } | { delta: number; frames: number };
export interface FlightRecording {
  version: 1;
  vehicle: string;
  initial: Snapshot;
  actions: Action[];
}

export const RECORD_LIMIT = 120_000;

// 只比较影响仿真的配置。重命名或更换配色不应使历史记录失效。
export function vehicleId(config: RocketConfig): string {
  return JSON.stringify([config.payloadMass, ...config.stages.map(s =>
    [s.wetMass, s.thrust, s.dragCoefficient, s.referenceArea])]);
}

function validFlight(state: FlightState, config: RocketConfig): boolean {
  if (!state?.position || !state.velocity || !state.orbit || !Number.isInteger(state.currentStage)
    || !config.stages[state.currentStage] || state.mass !== massForStage(config, state.currentStage)
    || ![state.position.x, state.position.y, state.velocity.x, state.velocity.y, state.elapsed,
      state.initialMass, state.altitude, state.acceleration, state.dynamicPressure, state.prevRadialVel,
      state.angle, state.angularVelocity, state.throttle].every(Number.isFinite)
    || state.elapsed < 0 || state.elapsed + FIXED_DT === state.elapsed
    || state.dynamicPressure < 0 || state.acceleration < 0 || state.throttle < 0 || state.throttle > 1
    || (state.initialMass !== massForStage(config, 0) &&
      !(state.currentStage === config.stages.length - 1 && state.initialMass === state.mass))
    || ![state.ignited, state.crashed, state.landed].every(v => typeof v === "boolean")) return false;
  if (state.crashed || state.impact !== (state.landed ? "moon" : undefined)) return false;
  const { gravityModel, aerodynamics } = state;
  if (gravityModel !== undefined && !["continuous","patched","perturbed"].includes(gravityModel)) return false;
  if (gravityModel === "continuous" && aerodynamics !== "compressible") return false;
  if (aerodynamics !== undefined && (aerodynamics !== "compressible" || (gravityModel !== "patched" && gravityModel !== "continuous"))) return false;
  const lunar = relativeMotion(state, "moon");
  if (state.altitude < -1e-5 || lunar.gap < -1e-5) return false;
  if (state.landed && (state.ignited || state.throttle !== 0 || lunar.gap > 1e-3 || lunar.speed > 1e-5)) return false;
  const { gear, gearStart, gearFrom, contact } = state;
  if (gear !== undefined || gearStart !== undefined || gearFrom !== undefined) {
    if (state.currentStage !== 2 || (gear !== "open" && gear !== "closed")
      || !Number.isFinite(gearStart) || !Number.isFinite(gearFrom)
      || gearStart! < 0 || gearStart! > state.elapsed || gearFrom! < 0 || gearFrom! > 1) return false;
  }
  if (contact !== undefined && (!state.landed || !contact ||
    ![contact.descent, contact.drift, contact.tilt].every(Number.isFinite) ||
    contact.descent < -1e-6 || Math.abs(contact.tilt) > Math.PI ||
    Math.hypot(contact.descent, contact.drift) > MOON_LANDING_SPEED_LIMIT + 1e-6)) return false;
  for (const key of ["detached", "earlierStage"] as const) {
    const part = state[key];
    if (part === undefined) continue;
    const offset = key === "detached" ? 1 : 2;
    if (!state.aerodynamics || state.landed || !part?.position || !part.velocity
      || part.index < 0 || part.index !== state.currentStage - offset
      || ![part.position.x, part.position.y, part.velocity.x, part.velocity.y,
        part.releasedAt, part.angle, part.angularVelocity].every(Number.isFinite)
      || part.releasedAt < 0 || part.releasedAt > state.elapsed
      || state.elapsed - part.releasedAt >= SEPARATION_SECONDS) return false;
  }
  if (state.detached && state.earlierStage && state.earlierStage.releasedAt > state.detached.releasedAt) return false;
  const height = Math.hypot(state.position.x, state.position.y) - EARTH.radius;
  if (!Number.isFinite(height) || Math.abs(height - state.altitude) > 1e-5) return false;
  const expected = orbitalElements(state);
  if (!Number.isFinite(expected.eccentricity) || !Number.isFinite(expected.periapsis)) return false;
  // 只有逃逸轨道的两个无穷值会在 JSON 往返后变为 null。
  return expected.stable === state.orbit.stable &&
    (["apoapsis", "periapsis", "semiMajorAxis", "eccentricity"] as const).every(key => {
      const actual = state.orbit[key];
      if (expected[key] === Infinity) return actual === Infinity || actual === null;
      return Number.isFinite(actual) && Math.abs(actual - expected[key]) <= 1e-8 * Math.max(1, Math.abs(expected[key]));
    });
}

function validSnapshot(s: Snapshot, config: RocketConfig): boolean {
  return !!s?.mission && !!s.controls && validFlight(s.state, config) && validFlight(s.mission.checkpoint, config)
    && !s.mission.checkpoint.landed && s.mission.checkpoint.elapsed <= s.state.elapsed
    // 分离指令和下一步之间，旧检查点可以落后于主箭，但不能超前或来自另一种起飞配置。
    && s.mission.checkpoint.currentStage <= s.state.currentStage
    && s.mission.checkpoint.initialMass === s.state.initialMass
    && s.mission.freeFlight === (s.mission.phase === "FREE_FLIGHT")
    && (s.mission.checkpoint.gravityModel ?? "perturbed") === (s.state.gravityModel ?? "perturbed")
    && s.mission.checkpoint.aerodynamics === s.state.aerodynamics
    && [s.controls.autopilot, s.controls.throttleDown, s.controls.throttleUp, s.controls.turnLeft, s.controls.turnRight,
      s.mission.freeFlight, s.prevAutopilot, s.paused].every(v => typeof v === "boolean")
    && FLIGHT_PHASES.includes(s.previousPhase) && FLIGHT_PHASES.includes(s.mission.phase)
    && PILOT_PHASES.includes(s.pilotPhase) && TIME_SCALES.includes(s.timeScale)
    && Number.isFinite(s.accumulator) && s.accumulator >= 0 && s.accumulator <= 6.41;
}

export function readRecording(input: unknown, config: RocketConfig) {
  if (!input || typeof input !== "object") throw new Error("飞行记录无效");
  const tape = input as Partial<FlightRecording>;
  // 旧版没有版本与火箭标识，仍须通过完整快照和指令校验。
  const tagged = "version" in tape || "vehicle" in tape;
  if (tagged) {
    if (tape.version !== 1) throw new Error("不支持的回放版本");
    if (tape.vehicle !== vehicleId(config)) throw new Error("回放与火箭配置不匹配");
  }
  if (!tape.initial || !validSnapshot(tape.initial, config)) throw new Error("回放快照无效");
  if (!Array.isArray(tape.actions) || tape.actions.length > RECORD_LIMIT) throw new Error("回放指令表无效");
  let frames = 0;
  for (const action of tape.actions) {
    if (!action || typeof action !== "object") throw new Error("回放指令无效");
    if ("code" in action) {
      if (!isFlightKey(action.code) || typeof action.pressed !== "boolean" || "frames" in action || "delta" in action)
        throw new Error("回放按键指令无效");
    } else {
      if (!Number.isSafeInteger(action.frames) || action.frames < 1 || !Number.isFinite(action.delta)
          || action.delta <= 0 || "pressed" in action) throw new Error("回放时间指令无效");
      frames += action.frames;
      if (frames > RECORD_LIMIT) throw new Error("回放帧数超过上限");
    }
  }
  // 第一代记录既没有格式标识，也没有引力字段。后来的版本 1 仍可能省略引力，操作顺序已不同。
  const unversioned = !tagged && tape.initial.state.gravityModel === undefined
    && tape.initial.mission.checkpoint.gravityModel === undefined;
  return { initial: tape.initial, actions: tape.actions, unversioned };
}
