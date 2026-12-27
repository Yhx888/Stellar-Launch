import type { FlightPhase, FlightState } from "../simulation/types";
import { EARTH, MOON, MOON_SOI_RADIUS } from "../simulation/physics";

export function cloneFlight(state: FlightState): FlightState {
  return {
    ...state,
    position: { ...state.position },
    velocity: { ...state.velocity },
    ...(state.detached && { detached: {
      ...state.detached, position: { ...state.detached.position }, velocity: { ...state.detached.velocity }
    } }),
    ...(state.earlierStage && { earlierStage: {
      ...state.earlierStage, position: { ...state.earlierStage.position }, velocity: { ...state.earlierStage.velocity }
    } }),
    ...(state.contact && { contact: { ...state.contact } }),
    orbit: { ...state.orbit }
  };
}

export function phaseForState(state: FlightState, freeFlight = false): FlightPhase {
  if (freeFlight) return "FREE_FLIGHT";
  if (state.orbit.stable) return "ORBIT";
  if (state.altitude >= 100_000) return state.currentStage >= 2 ? "INSERTION" : "SPACE";
  if (state.currentStage >= 1) return "STAGE_1";
  if (state.dynamicPressure >= 25_000) return "MAX_Q";
  if (state.altitude > 10) return "ASCENT";
  return "READY";
}

export class MissionController {
  phase: FlightPhase = "READY";
  freeFlight = false;
  private checkpoint: FlightState;

  constructor(initialState: FlightState, private readonly unversionedReplay = false) {
    this.checkpoint = cloneFlight(initialState);
  }

  update(state: FlightState): FlightPhase {
    this.phase = phaseForState(state, this.freeFlight);
    return this.phase;
  }

  onSeparation(state: FlightState): void {
    this.update(state);
    // 两次按键可能落在同一渲染帧。分离成功后就应能恢复到新级段。
    if (!this.unversionedReplay && !this.freeFlight && state.altitude > 0 && state.prevRadialVel >= 0) this.saveCheckpoint(state);
  }

  onThrottleChange(state: FlightState, wasThrusting: boolean): void {
    // 短按可以在两个物理步之间收尽油门，未点火时调整刻度不构成关机。
    if (!this.unversionedReplay && wasThrusting && state.ignited) this.onEngineCutoff(state);
  }

  onEngineCutoff(state: FlightState): void {
    if (state.throttle === 0 && state.orbit.stable
      && state.orbit.apoapsis + EARTH.radius < MOON.orbitRadius - MOON_SOI_RADIUS) {
      this.saveCheckpoint(state);
    }
  }

  finishStep(state: FlightState, previousPhase: FlightPhase, wasThrusting: boolean): FlightPhase {
    const phase = this.update(state);
    if (state.crashed || state.landed) return phase;
    // 第一代回放只在物理步结算检查点，连回落经过的阶段也保存。现行规则只保留上升时的里程碑。
    const ascending = state.prevRadialVel >= 0 && state.altitude > 0;
    const milestone = phase !== previousPhase && (phase === "ORBIT" ||
      ((this.unversionedReplay || ascending) && ["STAGE_1", "SPACE", "INSERTION"].includes(phase)));
    if (milestone) this.saveCheckpoint(state);
    else if (wasThrusting && (this.unversionedReplay || state.ignited)) this.onEngineCutoff(state);
    return phase;
  }

  unlockFreeFlight(): void {
    this.freeFlight = true;
    this.phase = "FREE_FLIGHT";
  }

  // 滑行中的瞬时远地点随月球摄动变化，只有实际保存的稳定关机状态才刷新纪录。
  get stableCheckpointApoapsis(): number | undefined {
    const { orbit, throttle } = this.checkpoint;
    return orbit.stable && throttle === 0 ? orbit.apoapsis : undefined;
  }

  snapshot() {
    return { phase: this.phase, freeFlight: this.freeFlight, checkpoint: cloneFlight(this.checkpoint) };
  }

  restore(snapshot: ReturnType<MissionController["snapshot"]>): void {
    this.phase = snapshot.phase;
    this.freeFlight = snapshot.freeFlight;
    this.saveCheckpoint(snapshot.checkpoint);
  }

  saveCheckpoint(state: FlightState): void {
    this.checkpoint = cloneFlight(state);
  }

  recover(_failedState: FlightState): FlightState {
    const restored = { ...cloneFlight(this.checkpoint), crashed: false };
    this.phase = phaseForState(restored, this.freeFlight);
    return restored;
  }
}
