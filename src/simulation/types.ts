export interface Vector2 {
  x: number;
  y: number;
}

export interface RocketStageConfig {
  name: string;
  wetMass: number;
  thrust: number;
  dragCoefficient: number;
  referenceArea: number;
  color: string;
}

export interface RocketConfig {
  name: string;
  payloadMass: number;
  stages: RocketStageConfig[];
}

export interface OrbitalElements {
  apoapsis: number;
  periapsis: number;
  eccentricity: number;
  semiMajorAxis: number;
  stable: boolean;
}

export type GravityModel = "continuous" | "patched" | "perturbed";

export interface Motion {
  /** 早期记录没有此字段，按地月摄动模型回放。 */
  gravityModel?: GravityModel;
  /** 缺省沿用历史常阻力系数和无分离冲量的飞行模型。 */
  aerodynamics?: "compressible";
  position: Vector2;
  velocity: Vector2;
  elapsed: number;
}

/** 近距离可见的已分离级段。与主箭共用时刻和引力模型。 */
export interface DetachedStage {
  index: number;
  releasedAt: number;
  position: Vector2;
  velocity: Vector2;
  angle: number;
  angularVelocity: number;
}

export interface FlightState extends Motion {
  angle: number;
  angularVelocity: number;
  throttle: number;
  currentStage: number;
  mass: number;
  initialMass: number;
  ignited: boolean;
  crashed: boolean;
  landed: boolean;
  impact?: "earth" | "moon" | "invalid";
  detached?: DetachedStage;
  /** 两次分离间隔很短时，一级仍在镜头范围内。 */
  earlierStage?: DetachedStage;
  /** 未设置时按月面高度自动展开，手动收放从当时的真实开度接续。 */
  gear?: "open" | "closed";
  gearFrom?: number;
  gearStart?: number;
  contact?: { descent: number; drift: number; tilt: number };
  altitude: number;
  acceleration: number;
  dynamicPressure: number;
  orbit: OrbitalElements;
  prevRadialVel: number;
}

export interface ControlInput {
  turnLeft: boolean;
  turnRight: boolean;
  throttleUp: boolean;
  throttleDown: boolean;
  autopilot: boolean;
}

export const FLIGHT_PHASES = ["READY", "ASCENT", "MAX_Q", "STAGE_1", "SPACE", "INSERTION", "ORBIT", "FREE_FLIGHT"] as const;
export type FlightPhase = typeof FLIGHT_PHASES[number];

export interface CheckpointSnapshot {
  phase: FlightPhase;
  flight: FlightState;
}
