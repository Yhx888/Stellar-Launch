import { MoonMissionAutopilot } from "./autopilot";
import { FIXED_DT, FixedStepClock } from "./clock";
import { controlResponse, createControlState } from "./controls";
import { cloneFlight, MissionController } from "./mission";
import { createInitialFlightState, landingGearExtension, landingGearTarget, massForStage,
  predictFlightPath, refreshForces, separateStage, stepFlight } from "../simulation/flight";
import { circularOrbitSpeed, orbitalElements } from "../simulation/orbit";
import { EARTH } from "../simulation/physics";
import type { ControlInput, FlightPhase, FlightState, RocketConfig, Vector2 } from "../simulation/types";

const ACTIVE_FLIGHT_RATE = 3;
export const TIME_SCALES = [1, 2, 4, 16, 64];

export class FixedStepSimulator {
  state: FlightState;
  controls: ControlInput = createControlState();
  paused = false;
  timeScale = 1;
  readonly mission: MissionController;
  readonly moonAutopilot: MoonMissionAutopilot;
  private readonly clock = new FixedStepClock();
  private previousPhase: FlightPhase = "READY";
  private prevAutopilot = false;

  constructor(
    readonly config: RocketConfig, private readonly gravityModel: FlightState["gravityModel"] = "perturbed",
    private readonly unversionedReplay = false
  ) {
    const positive = (n: number) => Number.isFinite(n) && n > 0;
    if (!positive(config.payloadMass) || config.stages.length !== 3 || config.stages.some(stage =>
      !positive(stage.wetMass) || !positive(stage.thrust) || !positive(stage.referenceArea)
      || !Number.isFinite(stage.dragCoefficient) || stage.dragCoefficient < 0)) {
      throw new Error("三级火箭配置无效");
    }
    this.state = createInitialFlightState(config, gravityModel);
    this.mission = new MissionController(this.state, unversionedReplay);
    this.moonAutopilot = new MoonMissionAutopilot(config, unversionedReplay);
  }

  snapshot() {
    return {
      state: cloneFlight(this.state), controls: { ...this.controls }, paused: this.paused,
      timeScale: this.timeScale, accumulator: this.clock.pending, previousPhase: this.previousPhase,
      prevAutopilot: this.prevAutopilot, pilotPhase: this.moonAutopilot.phase, mission: this.mission.snapshot()
    };
  }

  restore(snapshot: ReturnType<FixedStepSimulator["snapshot"]>): void {
    const copy = {
      ...snapshot, state: cloneFlight(snapshot.state), controls: { ...snapshot.controls },
      mission: { ...snapshot.mission, checkpoint: cloneFlight(snapshot.mission.checkpoint) }
    };
    // 逃逸轨道的正无穷在 JSON 往返后变为 null，按原始位置与速度还原根数。
    for (const state of [copy.state, copy.mission.checkpoint]) {
      if (state.orbit.apoapsis === null) state.orbit = orbitalElements(state);
    }
    this.state = copy.state;
    this.controls = copy.controls;
    this.paused = copy.paused;
    this.timeScale = copy.timeScale;
    this.clock.pending = copy.accumulator;
    this.previousPhase = copy.previousPhase;
    this.prevAutopilot = copy.prevAutopilot;
    this.moonAutopilot.phase = copy.pilotPhase;
    this.mission.restore(copy.mission);
  }

  get effectiveTimeScale(): number {
    if (this.mission.freeFlight) return this.timeScale;
    // 历史记录在发射段固定按三倍时间累计，不能改变它们的步数。
    return this.state.gravityModel === "continuous" && !this.controls.autopilot ? 1 : ACTIVE_FLIGHT_RATE;
  }

  ignite(): void {
    this.state = refreshForces({ ...this.state, ignited: true, throttle: 1 }, this.config);
  }

  takeControl(): void {
    this.timeScale = 1;
    if (this.controls.autopilot) this.setControls({ ...this.controls, autopilot: false });
  }

  toggleGear(): void {
    const { state } = this;
    if (state.currentStage !== 2 || state.landed || this.paused) return;
    this.state = { ...state, gear: landingGearTarget(state) ? "closed" : "open",
      gearStart: state.elapsed, gearFrom: landingGearExtension(state) };
  }

  toggleEngine(): void {
    if (this.state.currentStage !== 2 || this.state.landed || this.paused) return;
    if (!this.state.ignited || this.state.throttle === 0) return this.ignite();
    this.state = refreshForces({ ...this.state, ignited: false, throttle: 0 },this.config);
    this.mission.onEngineCutoff(this.state);
  }

  activateStage(): void {
    if (this.state.landed || this.paused) return;
    if (!this.state.ignited) {
      this.ignite();
      return;
    }
    const separated = separateStage(this.state, this.config);
    if (separated === this.state) return;
    this.state = separated;
    this.mission.onSeparation(separated);
  }

  restart(): void {
    // 旧回放中途重发也要使用录制当时的气动模型。
    this.state = { ...createInitialFlightState(this.config, this.gravityModel), aerodynamics: this.state.aerodynamics };
    this.controls = createControlState();
    this.clock.pending = 0;
    this.timeScale = 1;
    this.paused = false;
    this.previousPhase = "READY";
    this.prevAutopilot = false;
    this.moonAutopilot.phase = "ASCENT";
    this.mission.freeFlight = false;
    this.mission.update(this.state);
    this.mission.saveCheckpoint(this.state);
  }

  enterFreeFlight(): void {
    const altitude = 150_000;
    const radius = EARTH.radius + altitude;
    const position = { x: 0, y: radius };
    const velocity = { x: circularOrbitSpeed(radius), y: 0 };
    const currentStage = this.config.stages.length - 1;
    const mass = massForStage(this.config, currentStage);
    this.state = refreshForces({
      ...createInitialFlightState(this.config, this.gravityModel),
      aerodynamics: this.state.aerodynamics,
      position,
      velocity,
      angle: 0,
      angularVelocity: 0,
      altitude,
      currentStage,
      mass,
      initialMass: mass,
      orbit: orbitalElements({ position, velocity })
    }, this.config);
    this.clock.pending = 0;
    this.timeScale = 1;
    this.mission.freeFlight = true;
    this.mission.update(this.state);
    this.mission.saveCheckpoint(this.state);
    this.moonAutopilot.sync(this.state);
  }

  recover(): void {
    const hitEarth = this.state.crashed && this.state.impact === "earth";
    this.state = this.mission.recover(this.state);
    if (hitEarth && this.state.aerodynamics && !this.mission.freeFlight && this.state.currentStage > 0 && !this.state.ignited) {
      // 低空误分级后，检查点可能只够滑行几帧。自动恢复要留两秒给玩家点火，主动按 R 仍可回分离点。
      let coast = this.state;
      for (let i = 0; i < 2 * this.effectiveTimeScale / FIXED_DT; i++) {
        coast = stepFlight(coast, this.config, FIXED_DT);
        if (coast.crashed) return this.restart();
      }
    }
    if (!this.unversionedReplay) {
      this.controls = { ...createControlState(), autopilot: this.controls.autopilot };
      this.previousPhase = this.mission.phase;
    }
    this.timeScale = 1;
    this.clock.pending = 0;
    if (!this.state.aerodynamics) this.moonAutopilot.sync(this.state);
    else if (this.controls.autopilot) this.engageAutopilot();
    else this.moonAutopilot.phase = "ASCENT";
  }

  private engageAutopilot(): void {
    this.timeScale = 1;
    this.prevAutopilot = this.moonAutopilot.sync(this.state, () => {
      // 大推力级收油需要约一秒，残余冲量足以错过月球。仅在可能交会时预演这段操作。
      let coast = this.state;
      while (coast.ignited && coast.throttle > 0 && !coast.crashed && !coast.landed) {
        const targetAngle = Math.atan2(coast.velocity.y, coast.velocity.x);
        const input = controlResponse(coast, this.controls, FIXED_DT, this.mission.freeFlight, { targetAngle, throttle: 0 });
        coast = stepFlight(input, this.config, FIXED_DT);
      }
      return coast;
    });
    if (!this.prevAutopilot) this.controls = { ...this.controls, autopilot: false };
    // 玩家把油门收到底后交还下降控制，按关机接管，首次制动也能依需要的推力重新点火。
    if (this.prevAutopilot && this.state.gravityModel === "continuous" && this.moonAutopilot.phase === "DESCENT"
      && this.state.ignited && this.state.throttle === 0) {
      this.state = { ...this.state, ignited: false };
    }
  }

  setControls(next: ControlInput): void {
    const enabling = !this.controls.autopilot && next.autopilot;
    // 在同一帧内先接管再按 T 时，后一个指令应从 1× 开始计算。
    if (!this.unversionedReplay && this.controls.autopilot && !next.autopilot) {
      this.prevAutopilot = false;
      this.timeScale = 1;
    }
    this.controls = next;
    if (enabling && this.state.aerodynamics) this.engageAutopilot();
  }

  cycleTimeScale(): number {
    const index = TIME_SCALES.indexOf(this.timeScale);
    this.timeScale = TIME_SCALES[(index + 1) % TIME_SCALES.length] ?? 1;
    return this.timeScale;
  }

  predictForward(horizon: number, dt: number): Vector2[] {
    return predictFlightPath(this.state, this.config, horizon, dt);
  }

  update(frameDelta: number): void {
    if (this.paused || !Number.isFinite(frameDelta) || frameDelta <= 0) return;
    // 月面软着陆后冻结仿真：不再响应油门/姿态输入，避免 HUD 与着陆状态矛盾；恢复/重发仍可用
    if (this.state.landed) {
      this.moonAutopilot.phase = "LANDED";
      return;
    }
    // 在计入本帧前退出自动加速，避免接管的第一个按键被放大 64 倍。
    if (this.prevAutopilot && !this.controls.autopilot) this.timeScale = 1;
    if (this.state.aerodynamics && this.controls.autopilot && !this.prevAutopilot) this.engageAutopilot();
    this.clock.advance(frameDelta, this.effectiveTimeScale, this.tick);
    if (this.state.landed) this.moonAutopilot.phase = "LANDED";
    if (this.state.orbit.stable && !this.state.crashed && !this.mission.freeFlight) this.mission.unlockFreeFlight();
  }

  private tick = (dt: number): boolean => {
    const wasThrusting = this.state.throttle > 0;
    if (this.controls.autopilot && !this.prevAutopilot) this.moonAutopilot.sync(this.state);
    this.prevAutopilot = this.controls.autopilot;
    const plan = this.controls.autopilot ? this.moonAutopilot.plan(this.state) : undefined;
    if (plan) {
      if (plan.stage) {
        this.activateStage();
        this.activateStage();
      } else if (plan.ignite && !this.state.ignited) {
        // 近月交还驾驶时，制动只需小油门，沿用发射满推力会先冲高再失速。
        if (this.state.gravityModel === "continuous" && plan.phase === "DESCENT") {
          this.state = { ...this.state, ignited:true, throttle:plan.throttle };
        } else this.ignite();
      }
      if (this.mission.freeFlight) this.timeScale = plan.timeScale;
    }

    const controlled = controlResponse(this.state, this.controls, dt, this.mission.freeFlight, plan);
    this.state = stepFlight(controlled, this.config, dt);
    this.previousPhase = this.mission.finishStep(this.state, this.previousPhase, wasThrusting);
    return !this.state.landed && !this.state.crashed;
  };
}
