import { expect, test } from "vitest";
import config from "../src/data/rocket.json";
import { FlightGame } from "../src/game/application";
import { FlightLessons } from "../src/game/lessons";
import { FlightSession, replayFlight } from "../src/game/session";
import { landingGearExtension, moonInstruments, MOON_LANDING_SPEED_LIMIT } from "../src/simulation/flight";
import { circularOrbitSpeed, orbitalElements } from "../src/simulation/orbit";
import { distanceToMoonSurface, EARTH, MOON, moonPosition, moonRate } from "../src/simulation/physics";
import type { FlightState, GravityModel } from "../src/simulation/types";
import { magnitude } from "../src/simulation/vector";
import { flightGuidance } from "../src/ui/guidance";

const target = .99 * MOON.orbitRadius;

function orbit(model: GravityModel = "continuous") {
  const game = new FlightGame(config, true, model);
  game.command("Orbit");
  return game;
}

function phase(state: FlightState) {
  const a = (magnitude(state.position) + MOON.orbitRadius) / 2;
  const moon = moonPosition(state.elapsed + Math.PI * Math.sqrt(a ** 3 / EARTH.mu), state.gravityModel);
  const opposite = Math.atan2(-state.position.y, -state.position.x);
  const angle = Math.atan2(moon.y, moon.x) - opposite;
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

function timedOrbit(error: number, model: GravityModel = "continuous") {
  const game = orbit(model);
  const { sim } = game.session;
  sim.state = { ...sim.state, elapsed: (error - phase(sim.state)) / moonRate(model) };
  sim.mission.saveCheckpoint(sim.state);
  return game;
}

function guidance(game: FlightGame) {
  const { state, phase, autopilot, pilotPhase, wait, primary, transfer, lunarBrake } = game.frame();
  return flightGuidance(state, phase, autopilot, pilotPhase, wait, primary?.end, game.mapMode, transfer, lunarBrake);
}

test.each([-.0501, -.049, 0, .049, .0501, .1])(
  "相位误差 %f 时按仿真秒倒数至点火边缘，错过窗口后等待下一次交会", error => {
    const game = timedOrbit(error);
    const { sim } = game.session;
    const rate = moonRate("continuous");
    const relative = rate + magnitude(sim.state.velocity) / magnitude(sim.state.position);
    const ready = Math.abs(error) <= .05;
    const seconds = ready ? 0 : ((2 * Math.PI - error - .05) % (2 * Math.PI)) / relative;
    const frame = game.frame();
    expect(frame.transfer?.ready).toBe(ready);
    expect(frame.transfer?.seconds).toBeCloseTo(seconds, 5);
    expect(guidance(game).targetPitch).toBe(ready ? 0 : undefined);
    for (let i = 0; i < 4; i++) game.command("KeyT");
    expect(game.frame().timeScale).toBe(64);
    expect(game.frame().transfer).toEqual(frame.transfer);
    expect(game.frame().primary).toBe(frame.primary);
  }
);

test.each([0, 240, -250])("径向分量 %i m/s 时沿当前速度瞬时增速，远地点到达奔月目标", radial => {
  const game = orbit();
  const { sim } = game.session;
  const radius = EARTH.radius + 500_000;
  const position = { x: 0, y: radius };
  const velocity = { x: circularOrbitSpeed(radius), y: radial };
  sim.state = { ...sim.state, position, velocity, altitude: 500_000, orbit: orbitalElements({ position, velocity }) };
  const { transfer } = game.frame();
  expect(transfer?.deltaV).toBeGreaterThan(0);
  const k = 1 + transfer!.deltaV / magnitude(velocity);
  const orbitAfter = orbitalElements({ position, velocity: { x: velocity.x * k, y: velocity.y * k } });
  expect(orbitAfter.apoapsis + EARTH.radius).toBeCloseTo(target, 3);
});

test.each([[250, "KeyX"], [-550, "KeyA"]] as const)(
  "径向分量 %i m/s 且离近地点较远时按 %s 顺行点火，增速余量连续下降", (radial, action) => {
    const game = orbit();
    const { sim } = game.session;
    const altitude = 1_000_000;
    const position = { x: 0, y: EARTH.radius + altitude };
    const velocity = { x: circularOrbitSpeed(position.y), y: radial };
    sim.state = { ...sim.state, position, velocity, altitude, angle: Math.atan2(velocity.y, velocity.x),
      orbit: orbitalElements({ position, velocity }) };
    sim.state = { ...sim.state, elapsed: (-.049 - phase(sim.state)) / moonRate("continuous") };
    expect(sim.state.orbit.stable).toBe(true);
    expect(altitude - sim.state.orbit.periapsis).toBeGreaterThan(70_000);
    expect(game.frame().transfer?.ready).toBe(true);
    expect(guidance(game).targetPitch).toBeCloseTo(Math.atan2(radial, velocity.x) * 180 / Math.PI, 8);
    game.command(action);
    let previous = Infinity;
    for (let i = 0; i < 200 && sim.state.orbit.apoapsis + EARTH.radius < target; i++) {
      const transfer = game.frame().transfer;
      expect(transfer?.ready).toBe(true);
      expect(transfer!.deltaV).toBeLessThan(previous);
      previous = transfer!.deltaV;
      game.advance(.1);
    }
    expect(previous).toBeLessThan(20);
  }
);

test("待发、逆行、亚轨道、高偏心滑行、高轨和逃逸不提供近地顺行点火参考", () => {
  const game = orbit();
  const { sim } = game.session;
  expect(new FlightGame(config, false, "continuous").frame().transfer).toBeUndefined();
  for (const [height, factor] of [[150_000,-1], [150_000,.96], [150_000,1.1], [3_000_000,1], [150_000,1.5]] as const) {
    const position = { x: 0, y: EARTH.radius + height };
    const velocity = { x: circularOrbitSpeed(position.y)*factor, y: 0 };
    sim.state = { ...sim.state, position, velocity, altitude: height, orbit: orbitalElements({ position, velocity }) };
    expect(game.frame().transfer).toBeUndefined();
  }
});

test("手飞入轨关机后开始预报，窗外加速或窗内逆向制动时收起，重新滑行立即恢复", () => {
  const session = new FlightLessons(config, 5).session;
  const { sim } = session;
  const coast = session.frame(false).transfer;
  expect(coast?.seconds).toBeGreaterThan(0);
  session.input("KeyX");
  expect(session.frame(false).transfer).toBeUndefined();
  session.input("KeyX");
  expect(session.frame(false).transfer).toEqual(coast);
  const heading = Math.atan2(sim.state.velocity.y, sim.state.velocity.x);
  sim.state = { ...sim.state, angle: heading + Math.PI,
    elapsed: sim.state.elapsed - phase(sim.state) / moonRate("continuous") };
  expect(session.frame(false).transfer?.ready).toBe(true);
  session.input("KeyX");
  expect(session.frame(false).transfer).toBeUndefined();
});

test.each([.5, 6, 9.5])("窗口内手飞顺行点火 %f 秒后交给 A 继续奔月，不掉头或覆盖关机检查点", seconds => {
  const game = timedOrbit(-.049);
  const { sim } = game.session;
  const start = sim.snapshot().mission.checkpoint;
  for (let i = 0; i < 4; i++) game.command("KeyT");
  game.command("KeyX");
  for (let i = 0; i < seconds * 10; i++) game.advance(.1);
  expect(game.frame().transfer?.ready).toBe(true);
  game.session.record();
  expect(game.command("KeyA")).toBe("automatic");
  expect(sim.moonAutopilot.phase).toBe("TLI");
  let previous = sim.state.orbit.apoapsis;
  for (let i = 0; i < 180 && sim.moonAutopilot.phase === "TLI"; i++) {
    expect(sim.effectiveTimeScale).toBe(1);
    game.advance(.1);
    expect(sim.state.orbit.apoapsis).toBeGreaterThan(previous);
    previous = sim.state.orbit.apoapsis;
  }
  expect(sim.moonAutopilot.phase).toBe("CRUISE");
  expect(game.frame().primary?.approach?.kind).toBe("impact");
  expect(sim.snapshot().mission.checkpoint).toEqual(start);
  expect(replayFlight(config, JSON.parse(JSON.stringify(game.session.stop()))).snapshot()).toEqual(sim.snapshot());
  game.command("KeyR");
  expect(sim.state).toEqual(start);
  expect(sim.effectiveTimeScale).toBe(1);
  expect(sim.controls.autopilot).toBe(false);
});

test("手飞窗口内显示顺行增速，预测关机会返地时仍明确继续加速，已有触月预报再提示 X", () => {
  const game = timedOrbit(-.049);
  game.command("KeyM");
  expect(guidance(game).detail).toMatch(/顺行.*X/);
  game.command("KeyX");
  expect(guidance(game).power).toBeUndefined();
  for (let i = 0; i < 60; i++) game.advance(.1);
  const frame = game.frame();
  expect(frame.primary?.end).toBe("earth-impact");
  const cue = guidance(game);
  expect(cue.title).toContain("奔月");
  expect(cue.targetPitch).toBeCloseTo(Math.asin(frame.verticalSpeed / frame.speed) * 180 / Math.PI, 8);
  expect(cue.detail).toContain(Math.round(frame.transfer!.deltaV) + " m/s");
  expect(cue.detail).toContain("返地");
  expect(cue.power).toBeUndefined();
  game.command("KeyM");
  expect(guidance(game)).toEqual(cue);
  for (let i = 0; i < 60 && game.frame().primary?.end !== "moon-impact"; i++) game.advance(.1);
  expect(game.frame().primary?.end).toBe("moon-impact");
  expect(guidance(game).targetPitch).toBeUndefined();
  expect(guidance(game).detail).toContain("X");
  game.command("KeyX");
  expect(guidance(game).title).toBe("飞向月球");
});

test.each([-.065, .05])("相位误差 %f 时开始加速，接管时仍未入窗或已过窗，不误入奔月点火", error => {
  const game = timedOrbit(error);
  game.command("KeyX");
  for (let i = 0; i < 60; i++) game.advance(.1);
  expect(game.frame().transfer).toBeUndefined();
  expect(guidance(game).title).toBe("返回地球");
  game.command("KeyA");
  expect(game.session.sim.moonAutopilot.phase).toBe("ASCENT");
});

test("手动增速不足就关机，真实返地预报和纠偏接管优先", () => {
  const game = timedOrbit(-.049);
  game.command("KeyX");
  for (let i = 0; i < 60; i++) game.advance(.1);
  game.command("KeyX");
  expect(game.frame().transfer).toBeUndefined();
  expect(game.frame().primary?.end).toBe("earth-impact");
  expect(guidance(game).title).toBe("返回地球");
  game.command("KeyA");
  expect(game.session.sim.moonAutopilot.phase).toBe("ASCENT");
});

test.each([[1, "TLI"], [10, "ASCENT"]] as const)(
  "自动奔月途中向右微调 %i 次后按 A，以当前姿态判定 %s，不沿用过期相位", (taps, expected) => {
    const game = timedOrbit(-.049);
    game.command("KeyA");
    for (let i = 0; i < 60; i++) game.advance(.1);
    expect(game.session.sim.moonAutopilot.phase).toBe("TLI");
    for (let i = 0; i < taps; i++) {
      game.command("ArrowRight");
      game.command("ArrowRight", false);
    }
    expect(!!game.frame().transfer?.ready).toBe(expected === "TLI");
    game.command("KeyA");
    expect(game.session.sim.moonAutopilot.phase).toBe(expected);
  }
);

test.each(["patched","perturbed"] as const)("%s 旧回放保留手动加速后按 A 恢复圆化的行为", model => {
  const game = timedOrbit(-.049, model);
  game.session.record();
  game.command("KeyX");
  for (let i = 0; i < 60; i++) game.advance(.1);
  game.command("KeyA");
  game.advance(1/60);
  expect(game.session.sim.moonAutopilot.phase).toBe("ASCENT");
  const tape = JSON.parse(JSON.stringify(game.session.stop()));
  expect(replayFlight(config,tape).snapshot()).toEqual(game.session.sim.snapshot());
});

test.each(["continuous", "patched", "perturbed"] as const)(
  "%s 奔月末段收油时正式飞行保持一倍，旧回放保留原来的巡航时序", model => {
    const game = timedOrbit(-.049, model);
    const { sim } = game.session;
    game.command("KeyA");
    for (let i = 0; i < 1000 && sim.moonAutopilot.phase !== "CRUISE"; i++) game.advance(1/60);
    expect(sim.moonAutopilot.phase).toBe("CRUISE");
    expect(sim.state.throttle).toBeGreaterThan(.8);
    game.session.record();
    let frames = 0;
    for (; frames < 70 && sim.state.throttle > 0; frames++) {
      expect(sim.effectiveTimeScale).toBe(model === "continuous" ? 1 : 64);
      const elapsed = sim.state.elapsed;
      game.advance(1/60);
      if (model === "continuous") expect(sim.state.elapsed - elapsed).toBeCloseTo(1/60, 8);
    }
    expect(sim.state.throttle).toBe(0);
    expect(frames).toBe(model === "continuous" ? 60 : 1);
    game.advance(1/60);
    expect(sim.effectiveTimeScale).toBe(64);
    expect(replayFlight(config, JSON.parse(JSON.stringify(game.session.stop()))).snapshot()).toEqual(sim.snapshot());
  }
);

test("自动入轨先收油，随后从等待到奔月点火逐帧不断档，离开时清除指引", { timeout: 20000 }, () => {
  const game = new FlightGame(config, false, "continuous");
  game.command("EnterLaunch");
  game.command("CloseHelp");
  game.command("KeyA");
  const { sim } = game.session;
  let seconds = Infinity, deltaV = Infinity, shutdown = false, align = false, burn = false;
  for (let i = 0; i < 2000 && sim.moonAutopilot.phase !== "CRUISE"; i++) {
    game.advance(.1);
    if (!sim.mission.freeFlight || sim.state.orbit.apoapsis + EARTH.radius >= target) continue;
    const { transfer, pilotPhase, state } = game.frame();
    if (pilotPhase === "SHUTDOWN") {
      shutdown = true;
      expect(transfer).toBeUndefined();
      continue;
    }
    expect(transfer).toBeDefined();
    expect(transfer!.ready).toBe(Math.abs(phase(state)) <= .05);
    expect(transfer!.seconds).toBeLessThanOrEqual(seconds + .01);
    seconds = transfer!.seconds;
    if (pilotPhase === "ALIGN" && seconds > 0) align = true;
    if (pilotPhase === "TLI") {
      burn = true;
      expect(transfer!.deltaV).toBeLessThan(deltaV);
      deltaV = transfer!.deltaV;
    }
  }
  expect(shutdown && align && burn).toBe(true);
  expect(sim.moonAutopilot.phase).toBe("CRUISE");
  expect(game.frame().transfer).toBeUndefined();
});

test("仅依窗口和剩余顺行增速手飞点火、关机，形成真实月球交会并可交给自动驾驶", { timeout: 20000 }, () => {
  const game = orbit();
  const { sim } = game.session;
  const initial = game.frame().transfer!;
  expect(initial.seconds).toBeCloseTo(5461.72, 1);
  expect(initial.deltaV).toBeCloseTo(1771.48, 1);
  for (let i = 0; i < 4; i++) game.command("KeyT");
  for (let i = 0; i < 1100 && !game.frame().transfer?.ready; i++) game.advance(.1);
  expect(game.frame().transfer?.ready).toBe(true);
  expect(Math.abs(sim.state.elapsed - initial.seconds)).toBeLessThan(10);
  const heading = Math.atan2(sim.state.velocity.y, sim.state.velocity.x);
  for (let i = 0; i < 30 && Math.abs(sim.state.angle - heading) > .01; i++) {
    game.command("ArrowRight");
    game.command("ArrowRight", false);
  }
  expect(game.command("KeyX")).toBe("ignited");
  for (let i = 0; i < 800; i++) {
    const { transfer } = game.frame();
    expect(transfer?.ready).toBe(true);
    if (transfer!.deltaV < 4) break;
    game.advance(transfer!.deltaV > 30 ? .1 : 1/60);
  }
  expect(game.command("KeyX")).toBe("cutoff");
  expect(Math.abs(sim.state.orbit.apoapsis + EARTH.radius - target)).toBeLessThan(70_000);
  expect(game.frame().primary?.approach?.kind).toBe("impact");
  expect(game.command("KeyA")).toBe("automatic");
  expect(sim.moonAutopilot.phase).toBe("CRUISE");
  for (let i = 0; i < 2500 && !sim.state.landed; i++) game.advance(.1);
  expect(sim.state.landed).toBe(true);
  expect(game.frame().transfer).toBeUndefined();
});

test("从发射台全程手飞，按首个触月提示关机，两次逆向制动后软着陆并返回原轨道", { timeout: 20_000 }, () => {
  const game = new FlightGame(config, false, "continuous");
  game.command("EnterLaunch");
  game.command("CloseHelp");
  const { sim } = game.session;
  const events: string[] = [];
  let frame = 0;
  // 60 Hz 实飞按键。帧号从零开始，按键发生在该帧推进前，同帧按顺序处理。
  function at(next: number, key?: "Space" | "ArrowLeft" | "ArrowRight" | "ArrowDown" | "KeyT" | "KeyX" | "KeyM", down = true) {
    for (; frame < next; frame++) {
      const event = game.advance(1/60);
      if (event) events.push(event);
      if (sim.controls.autopilot || event === "recovered") throw Error(`第 ${frame} 帧脱离手飞`);
    }
    if (key) return game.command(key, down);
  }

  at(0, "Space");
  at(634, "ArrowRight"); at(738, "ArrowRight", false);
  at(1959, "ArrowRight"); at(2109, "ArrowRight", false);
  expect(at(2779, "Space")).toBe("separated");
  at(2795, "Space");
  at(3187, "ArrowDown");
  at(3529, "ArrowRight"); at(3529, "ArrowDown", false); at(3828, "ArrowRight", false);
  expect(at(5570, "Space")).toBe("separated");
  at(6826, "Space");
  at(9242, "ArrowLeft"); at(9258, "ArrowLeft", false);
  at(9261, "ArrowDown"); at(9451, "ArrowDown", false);
  expect(at(9589, "KeyX")).toBe("cutoff");
  const checkpoint = sim.state;
  expect(checkpoint).toMatchObject({ currentStage: 2, ignited: false, throttle: 0, orbit: { stable: true } });
  expect(events).toEqual(["orbit"]);

  at(9619, "KeyM");
  expect(game.mapMode).toBe(true);
  expect(game.frame().transfer?.seconds).toBeGreaterThan(5500);
  for (const time of [9619,9628,9637,9646]) at(time, "KeyT");
  at(14886);
  expect(sim.effectiveTimeScale).toBe(64);
  expect(game.frame().transfer?.ready).toBe(true);
  at(14904, "KeyT");
  for (let i = 0; i < 11; i++) {
    at(14916 + 12*i, "ArrowRight");
    at(14918 + 12*i, "ArrowRight", false);
  }
  at(15066);
  const cue = guidance(game);
  expect(Math.abs(cue.pitch - cue.targetPitch!)).toBeLessThan(2);
  expect(game.frame().transfer?.deltaV).toBeCloseTo(1718, 0);
  expect(at(15066, "KeyX")).toBe("ignited");
  while (frame < 15651 && game.frame().primary?.end !== "moon-impact") at(frame + 1);
  expect(frame).toBe(15651);
  expect(game.frame().primary?.approach?.kind).toBe("flyby");
  expect(guidance(game).cutoff).toBeFalsy();
  at(15652);
  expect(game.frame().primary?.approach?.kind).toBe("impact");
  expect(guidance(game).cutoff).toBe(true);
  // 指令延迟 300 ms。实际交会早于参考增速归零，关机后应仍能触月。
  at(15670);
  expect(game.frame().transfer?.deltaV).toBeGreaterThan(100);
  expect(at(15670, "KeyX")).toBe("cutoff");
  expect(game.frame().primary?.end).toBe("moon-impact");
  const arrival = game.frame().primary!.approach!.sample.elapsed;
  for (const time of [15688,15697,15706,15715,21674]) at(time, "KeyT");
  expect(sim.effectiveTimeScale).toBe(1);
  expect(Math.abs(game.frame().primary!.approach!.sample.elapsed - arrival)).toBeLessThan(.005);
  at(21686, "ArrowRight"); at(22699, "ArrowRight", false);
  expect(at(25448, "KeyX")).toBe("ignited");
  expect(Math.round(guidance(game).pitch)).toBe(114);
  expect(moonInstruments(sim.state).descent).toBeGreaterThan(2000);
  expect(at(26288, "KeyX")).toBe("cutoff");
  expect(Math.abs(moonInstruments(sim.state).drift)).toBeLessThan(1);
  at(26323, "ArrowRight"); at(26453, "ArrowRight", false);
  game.session.record();
  at(28053);
  const approach = game.session.stop();
  expect(at(28061, "KeyX")).toBe("ignited");
  expect(distanceToMoonSurface(sim.state.position, sim.state.elapsed, "continuous")).toBeCloseTo(59, 0);
  expect(Math.round(guidance(game).pitch)).toBe(90);
  expect(landingGearExtension(sim.state)).toBe(1);
  at(28090);
  expect(guidance(game).detail).toContain("准备按 X");
  expect(guidance(game).cutoff).toBeFalsy();
  at(28109);
  expect(guidance(game)).toMatchObject({ title: "预计接地 6.03 m/s", cutoff: true });
  expect(at(28109, "KeyX")).toBe("cutoff");
  at(28212);
  expect(sim.state.landed).toBe(false);
  at(28213);
  expect(events).toEqual(["orbit", "landed"]);
  expect(sim.state.landed).toBe(true);
  const { descent, drift } = sim.state.contact!;
  expect(Math.hypot(descent, drift)).toBeCloseTo(6.03, 2);
  expect(game.command("KeyR")).toBe("restored");
  expect(sim.state).toEqual(checkpoint);
  expect(sim.effectiveTimeScale).toBe(1);
  expect(sim.controls.autopilot).toBe(false);

  // 只重放最后一次回正后的滑行。提前八帧点火、缩短五帧，接地合速略超阈值。
  const hard = new FlightSession(replayFlight(config, approach));
  hard.input("KeyX");
  for (let i = 0; i < 132; i++) {
    if (i === 43) hard.input("KeyX");
    if (i === 44 || i === 131) {
      const { descent, drift } = moonInstruments(hard.sim.state);
      expect(Math.hypot(descent, drift)).toBeLessThan(18);
      const f = hard.frame(false);
      const warning = flightGuidance(f.state, f.phase, false, undefined, undefined, f.primary?.end, true, f.transfer, f.lunarBrake);
      expect(warning.title).toContain(">18.00 m/s");
      expect(warning.detail).toContain("超速");
      expect(warning.cutoff).toBeFalsy();
    }
    hard.advance(1/60);
  }
  expect(hard.advance(1/60)).toBe("recovered");
  const impact = hard.failedContact!;
  const speed = Math.hypot(impact.descent, impact.drift);
  expect(speed).toBeGreaterThan(MOON_LANDING_SPEED_LIMIT);
  expect(speed).toBeLessThan(MOON_LANDING_SPEED_LIMIT + .005);
  expect(hard.sim.state).toEqual(checkpoint);
});

test.each(["continuous", "patched", "perturbed"] as const)("%s 重绘转移参考不改变状态或指令回放", model => {
  const game = orbit(model);
  const { sim } = game.session;
  game.session.record();
  game.command("KeyA");
  game.advance(.1);
  const before = sim.snapshot();
  const frame = game.frame();
  expect(frame.transfer?.seconds).toBeGreaterThan(frame.wait! * 64);
  expect(game.frame().primary).toBe(frame.primary);
  expect(sim.snapshot()).toEqual(before);
  const tape = JSON.parse(JSON.stringify(game.session.stop()));
  expect(replayFlight(config, tape).snapshot()).toEqual(before);
});

test("首代无版本、无引力标记的记录回放后查看窗口不会改写原始快照", () => {
  const game = orbit("perturbed");
  const initial = game.session.sim.snapshot();
  const legacy = JSON.parse(JSON.stringify({ initial, actions: [] }, (key, value) =>
    key === "gravityModel" ? undefined : value));
  const session = new FlightSession(replayFlight(config, legacy));
  const before = session.sim.snapshot();
  expect(session.frame(false).transfer).toEqual(game.frame().transfer);
  expect(session.sim.snapshot()).toEqual(before);
  expect(before.state.gravityModel).toBeUndefined();
});
