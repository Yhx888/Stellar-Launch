import { trajectoryFollow, trajectoryReference } from "../render/trajectory";
import { moonVelocity } from "../simulation/physics";
import type { Trajectory } from "../simulation/transfer";
import type { FlightState, Motion, Vector2 } from "../simulation/types";
import { primaryBody, relativeMotion, type Body } from "../simulation/world";
import { formatAltitude, formatSpeed, lunarAltitude, lunarSpeed, missionTime } from "./format";

interface BodyReading {
  altitude: number;
  speed: number;
  label: string;
}

export interface MapEvent {
  kind: "earth-impact" | "moon-impact" | "flyby";
  /** 与主线相同的显示坐标，单位为米。 */
  point: Vector2;
  label: string;
  seconds: number;
}

export interface MapReadings {
  speed: number;
  /** 从世界坐标 +X 轴逆时针量取的弧度。 */
  direction?: number;
  speedLabel: string;
  earth: BodyReading;
  moon: BodyReading;
  event?: MapEvent;
  impact?: MapEvent;
}

function speedText(speed: number) {
  return speed > 0 && speed < 1 ? "<1 m/s" : formatSpeed(speed);
}

function bodyReading(state: FlightState, body: Body): BodyReading {
  const motion = relativeMotion(state, body);
  const altitude = Math.max(0, motion.gap);
  const speed = motion.speed < 1e-8 ? 0 : motion.speed;
  const label = body === "earth" ? `地球 · ${formatAltitude(altitude)} · ${speedText(speed)}`
    : `月球 · ${lunarAltitude(altitude)} · ${lunarSpeed(speed)}`;
  return { altitude, speed, label };
}

/** 已绘制主线时直接传入该帧的 follow，读数无需再遍历预报样本。 */
export function mapReadings(state: FlightState, primary?: Trajectory, frameFollow?: number): MapReadings {
  const start = primary?.samples[0];
  const path = primary && !state.landed && !state.crashed && start?.elapsed === state.elapsed
    && (start.gravityModel ?? "perturbed") === (state.gravityModel ?? "perturbed")
    && start.position.x === state.position.x && start.position.y === state.position.y
    && start.velocity.x === state.velocity.x && start.velocity.y === state.velocity.y
    && primary.end !== "invalid" && primary.end !== "inactive" ? primary : undefined;
  const follow = path ? frameFollow ?? trajectoryFollow(state, path) : Number(primaryBody(state) === "moon");
  // 在起点对主线变换求导。随月比例处于过渡区时，也只扣除对应比例的月心公转速度。
  const v = moonVelocity(state.elapsed, state.gravityModel);
  const x = state.velocity.x - follow * v.x, y = state.velocity.y - follow * v.y;
  const magnitude = Math.hypot(x, y);
  const speed = magnitude < 1e-8 ? 0 : magnitude;
  const reading: MapReadings = {
    speed, direction: speed > 0 ? Math.atan2(y, x) : undefined,
    speedLabel: follow === 1 ? lunarSpeed(speed) : speedText(speed),
    earth: bodyReading(state, "earth"), moon: bodyReading(state, "moon")
  };
  const end = path?.samples.at(-1);
  if (!path || !end || !(end.elapsed > state.elapsed)) return reading;

  const { point } = trajectoryReference(state.elapsed, follow, state.gravityModel);
  function event(kind: MapEvent["kind"], sample: Motion, title: string): MapEvent | undefined {
    const seconds = sample.elapsed - state.elapsed;
    if (!(seconds > 0) || !Number.isFinite(seconds)) return;
    const anchor = point(sample);
    if (!Number.isFinite(anchor.x + anchor.y)) return;
    const clock = missionTime(Math.ceil(seconds)).replace(/^00:/, "");
    return { kind, point: anchor, seconds, label: `${title} · ${clock}` };
  }
  if (path.end === "earth-impact" || path.end === "moon-impact") {
    const lunar = path.end === "moon-impact";
    if (Math.abs(relativeMotion(end, lunar ? "moon" : "earth").gap) <= .01) {
      reading.impact = event(path.end, end, lunar ? "触月" : "撞地");
    }
  }
  // 返地前可能先掠月。掠月取预报确认的最近点，不能把轨迹末端的时间套在它上面。
  const pass = path.approach;
  if (pass?.kind === "flyby" && pass.sample.elapsed < end.elapsed && Number.isFinite(pass.altitude) && pass.altitude > 0) {
    const height = pass.altitude >= 10_000 ? Math.round(pass.altitude / 1000) + " km" : formatAltitude(pass.altitude);
    reading.event = event("flyby", pass.sample, "掠月 " + height);
  }
  reading.event ??= reading.impact;
  return reading;
}
