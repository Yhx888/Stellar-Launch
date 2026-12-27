import type { FlightState, GravityModel, Motion, Vector2 } from "./types";
import { add, magnitude, scale } from "./vector";

export const EARTH = {
  radius: 6_371_000,
  mu: 3.986004418e14,
  surfaceDensity: 1.225,
  scaleHeight: 8_500,
  atmosphereHeight: 180_000
} as const;

// 月球采用游戏化缩距的地心圆轨道，保证高倍率自由飞行下可在分钟级实现地月转移。
// 公转方向取负（顺时针）：与重力转弯入轨的轨道方向一致，
// 地月转移才是尾追交会而非迎头碰撞，捕获与动力降落才有可行的 Δv。
export const MOON = {
  radius: 1_737_000,
  mu: 4.9028e12,
  orbitRadius: 20_000_000,
  angularSpeed: -Math.sqrt(3.986004418e14 / 20_000_000 ** 3),
  initialAngle: Math.PI / 3
} as const;

// 箭体姿态角速度的指数阻尼系数，飞行积分与轨迹预测共用同一来源
export const ANGULAR_DAMPING = 0.82;

// 新模型的地月相对圆轨道由两体总引力决定。两个历史模型保留录制时的角速度。
const relativeRate = -Math.sqrt((EARTH.mu+MOON.mu)/MOON.orbitRadius**3);

export function moonRate(model?: GravityModel) {
  return model === "continuous" ? relativeRate : MOON.angularSpeed;
}

export function moonPosition(time: number, model?: GravityModel): Vector2 {
  const angle = MOON.initialAngle + moonRate(model) * time;
  return { x: Math.cos(angle) * MOON.orbitRadius, y: Math.sin(angle) * MOON.orbitRadius };
}

/** 月球公转速度矢量（moonPosition 的解析导数），软着陆判定与月面 HUD 共用 */
export function moonVelocity(time: number, model?: GravityModel): Vector2 {
  const rate = moonRate(model);
  const angle = MOON.initialAngle + rate * time;
  const speed = rate * MOON.orbitRadius;
  return { x: -Math.sin(angle) * speed, y: Math.cos(angle) * speed };
}

export function gravityAcceleration(position: Vector2): Vector2 {
  const radius = magnitude(position);
  if (radius < 1) return { x: 0, y: 0 };
  return scale(scale(position, 1 / radius), -EARTH.mu / (radius * radius));
}

// 缩距地月系统保留原有约 6000 km 的进近窗口，让自动驾驶有足够制动距离。
// 分段模型在此处切换主天体，旧摄动模型仍同时计算两项引力。
export const MOON_SOI_RADIUS = 0.3 * MOON.orbitRadius;

/** 仅用于近月显示坐标过渡。 */
export function moonInfluenceWeight(distanceToMoonCenter: number): number {
  const t = (distanceToMoonCenter - MOON_SOI_RADIUS) / (MOON_SOI_RADIUS * 0.5);
  if (t <= 0) return 1;
  if (t >= 1) return 0;
  return 1 - t * t * (3 - 2 * t);
}

/**
 * 地心非惯性系下的月球第三体摄动：直接项减去月球对地心的间接项，
 * 飞出影响球后仍按距离平方衰减。
 */
export function moonPerturbationAcceleration(position: Vector2, time: number, model?: GravityModel): Vector2 {
  const moon = moonPosition(time,model);
  const toMoon = { x: moon.x - position.x, y: moon.y - position.y };
  const distance = magnitude(toMoon);
  if (distance < 1) return { x: 0, y: 0 };
  const direct = scale(toMoon, MOON.mu / (distance * distance * distance));
  const indirect = scale(moon, -MOON.mu / (MOON.orbitRadius * MOON.orbitRadius * MOON.orbitRadius));
  return add(direct, indirect);
}

export function totalGravityAcceleration(position: Vector2, time: number, model?: GravityModel): Vector2 {
  return add(gravityAcceleration(position), moonPerturbationAcceleration(position, time, model));
}

/** 连续引力模型下，月面制动要扣除月心公转的加速度。 */
export function gravityRelativeToMoon(state: Motion, moon: Vector2): Vector2 {
  const g = totalGravityAcceleration(state.position, state.elapsed, state.gravityModel);
  const w2 = moonRate(state.gravityModel) ** 2;
  return { x: g.x + w2 * moon.x, y: g.y + w2 * moon.y };
}

export function distanceToMoonSurface(position: Vector2, time: number, model?: GravityModel): number {
  const moon = moonPosition(time,model);
  return magnitude({ x: position.x - moon.x, y: position.y - moon.y }) - MOON.radius;
}

// 指数大气：海平面密度 1.225 kg/m³、标高 8 500 m，180 km 以上视为真空
export function atmosphericDensity(altitude: number): number {
  if (altitude >= EARTH.atmosphereHeight || altitude < 0) return 0;
  return EARTH.surfaceDensity * Math.exp(-altitude / EARTH.scaleHeight);
}

/** 干空气声速，单位 m/s。标准大气分层温度只用于声速，高于 85 km 沿用顶层温度。 */
export function speedOfSound(altitude: number): number {
  const h = Math.min(85_000, Math.max(0, altitude));
  const kelvin = h < 11_000 ? 288.15 - .0065 * h
    : h < 20_000 ? 216.65
    : h < 32_000 ? 216.65 + .001 * (h - 20_000)
    : h < 47_000 ? 228.65 + .0028 * (h - 32_000)
    : h < 51_000 ? 270.65
    : h < 71_000 ? 270.65 - .0028 * (h - 51_000)
    : 214.65 - .002 * (h - 71_000);
  return Math.sqrt(1.4 * 287.05 * kelvin);
}

export function airData({ velocity, altitude, angle }: Pick<FlightState, "velocity" | "angle" | "altitude">) {
  const speed = magnitude(velocity);
  if (speed === 0 || altitude >= EARTH.atmosphereHeight) return { mach: 0, angleOfAttack: 0 };
  const alpha = angle - Math.atan2(velocity.y, velocity.x);
  return { mach: speed / speedOfSound(altitude), angleOfAttack: Math.atan2(Math.sin(alpha), Math.cos(alpha)) };
}

function ramp(value: number, low: number, high: number): number {
  const t = Math.min(1, Math.max(0, (value - low) / (high - low)));
  return t * t * (3 - 2 * t);
}

export function dragAcceleration(
  velocity: Vector2,
  altitude: number,
  mass: number,
  dragCoefficient: number,
  referenceArea: number,
  angle?: number
) {
  const density = atmosphericDensity(altitude);
  if (density === 0) return { x: 0, y: 0, angular: 0 };
  const speed = magnitude(velocity);
  if (speed === 0) return { x: 0, y: 0, angular: 0 };
  const inverse = 1 / speed;
  let force = 0.5 * density * speed * speed * dragCoefficient * referenceArea;
  let angular = 0;
  if (angle !== undefined) {
    // 以配置中的轴向亚音速系数为基准，跨音速波阻平滑抬升，侧向迎风增加阻力。
    const mach = speed / speedOfSound(altitude);
    const wave = 1 + .55 * ramp(mach, .72, 1.08) - .48 * ramp(mach, 1.08, 1.85) - .2 * ramp(mach, 1.5, 3.3);
    const sine = (velocity.x * Math.sin(angle) - velocity.y * Math.cos(angle)) * inverse;
    force *= wave * (1 + .85 * sine * sine);
    // 压力中心在质心后方。将有效力臂与单位质量转动惯量的比值标定为每米 0.00012。
    angular = -force / mass * sine * .00012;
  }
  const a = -force / mass;
  return { x: velocity.x * inverse * a, y: velocity.y * inverse * a, angular };
}

export function combinedAcceleration(parts: Vector2[]): Vector2 {
  return parts.reduce(add, { x: 0, y: 0 });
}
