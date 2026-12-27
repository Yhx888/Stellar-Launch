import { refreshForces } from "../simulation/flight";
import { EARTH } from "../simulation/physics";
import { orbitalElements } from "../simulation/orbit";
import type { RocketConfig } from "../simulation/types";
import { FlightSession } from "./session";
import { FixedStepSimulator } from "./simulator";
import type { FlightKey } from "./controls";

// 来自一趟手飞的按键记录。时间是 60 Hz 录像帧，所有运动仍由 120 Hz 的正式模拟器推进。
type Action = readonly [frame: number, key: FlightKey, down?: boolean];
const launch: readonly Action[] = [
  [0,"Space"], [634,"ArrowRight"], [738,"ArrowRight",false],
  [1959,"ArrowRight"], [2109,"ArrowRight",false], [2779,"Space"], [2795,"Space"],
  [3187,"ArrowDown"], [3529,"ArrowRight"], [3529,"ArrowDown",false], [3828,"ArrowRight",false],
  [5570,"Space"], [6826,"Space"], [9242,"ArrowLeft"], [9258,"ArrowLeft",false],
  // 入轨后先松开收油键，留出辨认「关机」的时间。油门若归零，X 的含义就会变成重启。
  [9261,"ArrowDown"], [9451,"ArrowDown",false], [9589,"KeyX"],
  [9874,"KeyT"], [9934,"KeyT"], [9994,"KeyT"], [10054,"KeyT"], [10114,"KeyT"],
  [10219,"KeyA"], [10459,"ArrowDown"], [10474,"ArrowDown",false], [10699,"KeyR"]
];

// 对准窗口和着陆前的两个实飞切片。直接从这里起播，跳过等窗口和巡航的百万步积分。
const alignment = {
  elapsed: 5536.549999961507, position: { x:1119497.0045293367, y:6424208.048988929 },
  velocity: { x:7707.461920884128, y:-1381.650559737227 },
  angle:-6.458661853813911, angularVelocity:-.001193401786581572, throttle:0, ignited:false
};
const approach = {
  elapsed:10595.333333221226, position:{ x:3184362.2431147136, y:-18621321.211443372 },
  velocity:{ x:-3912.1857744560143, y:-1299.748554522546 },
  angle:-9.906801206748979, angularVelocity:.000021295963788016827, throttle:.2349283269579699, ignited:true
};

interface Clip {
  start: number;
  end: number;
  entry?: typeof alignment;
  mapAt?: number;
  burnAt?: number;
}
const clips: readonly Clip[] = [
  { start:-180, end:380 },
  { start:380, end:2490 },
  { start:2490, end:3930 },
  { start:5330, end:7300, mapAt:5810, burnAt:6940 },
  { start:8750, end:9830, mapAt:8750, burnAt:8750 },
  { start:9830, end:10970, mapAt:9830 },
  { start:0, end:1440, entry:alignment, mapAt:0, burnAt:480 },
  { start:0, end:1380, entry:approach }
];

/** 课堂与玩家共享规则和画面，但不共享快照、控制状态、任务事件或记录器。 */
export class FlightLessons {
  readonly session: FlightSession;
  private readonly clip: Clip;
  private frame = 0;
  private pending = 0;
  private nextAction = 0;
  private hold = 0;
  paused = false;

  constructor(config: RocketConfig, readonly index = 0) {
    this.clip = clips[index]!;
    const sim = new FixedStepSimulator(config, "continuous");
    this.session = new FlightSession(sim);
    const { start, entry } = this.clip;
    if (entry) {
      sim.enterFreeFlight();
      const { x, y } = entry.position;
      sim.state = refreshForces({ ...sim.state, ...entry, altitude: Math.hypot(x,y) - EARTH.radius,
        orbit: orbitalElements(entry) }, config);
      sim.mission.saveCheckpoint(sim.state);
      this.session.input("KeyA");
    } else {
      this.frame = Math.min(start,0);
      while (this.frame < start) this.tick();
    }
  }

  get seconds() { return (this.frame - this.clip.start) / 60; }
  get duration() { return (this.clip.end - this.clip.start) / 60; }
  get ended() { return this.frame >= this.clip.end; }
  get playing() { return !this.paused && !this.ended; }
  get reading() { return this.hold > 0 && !this.ended; }
  get mapMode() { return this.frame >= (this.clip.mapAt ?? Infinity); }
  get burnPreview() { return this.frame >= (this.clip.burnAt ?? Infinity); }
  get last() { return this.index === clips.length - 1; }

  private tick() {
    if (!this.clip.entry) {
      while (launch[this.nextAction]?.[0] === this.frame) {
        const [, code, down] = launch[this.nextAction++]!;
        this.session.input(code,down);
      }
    }
    if (this.frame >= 0) this.session.advance(1/60);
    this.frame++;
  }

  /** 换字幕时先停住演示，留出阅读时间。只推迟下一帧，不改动飞行状态和按键记录。 */
  holdFor(seconds: number) { this.hold = seconds; }

  advance(delta: number) {
    if (!this.playing || !Number.isFinite(delta) || delta <= 0) return;
    if (this.hold > 0) {
      this.hold -= Math.min(.1,delta);
      return;
    }
    this.pending += Math.min(.1,delta) * 60;
    while (this.pending >= 1 - 1e-9 && !this.ended) {
      this.tick();
      this.pending--;
    }
  }
}
