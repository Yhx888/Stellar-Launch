import { expect, test } from "vitest";
import config from "../src/data/rocket.json";
import type { FlightKey } from "../src/game/controls";
import { vehicleId, type FlightRecording } from "../src/game/recording";
import { replayFlight } from "../src/game/session";
import { FixedStepSimulator } from "../src/game/simulator";

// 按 c6ec6d5 的 FlightSession 实际录制，数值为旧版 60 Hz 实飞结果。
const key = (code: FlightKey, pressed = true) => ({ code, pressed });
const frames = (count: number) => ({ delta: 1 / 60, frames: count });

function tape(...actions: FlightRecording["actions"]) {
  const initial = new FixedStepSimulator(config).snapshot();
  delete initial.state.gravityModel;
  delete initial.mission.checkpoint.gravityModel;
  return { initial, actions };
}

test("无版本回放在下一物理步保存分级，带版本或引力标识的记录仍可立即恢复新级段", () => {
  const old = tape(key("Space"), frames(2), key("Space"), key("KeyR"));
  const before = JSON.stringify(old);
  expect(replayFlight(config, old).state).toMatchObject({ currentStage: 0, elapsed: 0 });
  expect(JSON.stringify(old)).toBe(before);
  const tagged = { ...old, version: 1, vehicle: vehicleId(config) };
  expect(replayFlight(config, tagged).state.currentStage).toBe(1);
  for (const model of ["perturbed", "patched", "continuous"] as const) {
    const initial = new FixedStepSimulator(config, model).snapshot();
    expect(replayFlight(config, { initial, actions: old.actions }).state.currentStage).toBe(1);
  }
});

test("无版本回放按旧顺序恢复持续按键，暂停时依然释放", () => {
  const old = tape(key("Space"), key("ArrowRight"), frames(2), key("KeyR"), key("Space"), frames(4));
  const result = replayFlight(config, old);
  expect(result.controls.turnRight).toBe(true);
  expect(result.state.angle).toBeCloseTo(1.567838660659344, 12);
  old.actions.push(key("Escape"), key("Space"), key("ArrowLeft"), frames(12));
  const paused = replayFlight(config, old);
  expect(paused.paused).toBe(true);
  expect(paused.controls.turnRight || paused.controls.turnLeft).toBe(false);
  expect(paused.state).toEqual(result.state);
  result.recover();
  expect(result.controls.turnRight).toBe(false);
});

test("无版本回放在下一帧处理方向键退出自动驾驶，不提前套用同帧倍率", () => {
  const old = tape(key("Orbit"), key("KeyA"), frames(1), key("ArrowLeft"), key("KeyT"), frames(1));
  const result = replayFlight(config, old);
  expect(result.timeScale).toBe(1);
  expect(result.state.elapsed).toBeCloseTo(1 / 30, 12);
  expect(result.state.position.x).toBeCloseTo(260.60967907999526, 8);
});

test("无版本回放短按收油时沿用上一个物理步保存的轨道", () => {
  const old = tape(key("Orbit"), key("Space"), key("ArrowDown"), frames(69), key("ArrowDown", false),
    key("ArrowDown"), key("ArrowDown", false), key("KeyR"));
  expect(replayFlight(config, old).state).toMatchObject({ elapsed: 0, altitude: 150_000 });
});

test("无版本回放还原当年下穿太空边界后保存的回落检查点", () => {
  const old = tape(key("Space"), frames(1000), key("Space"), frames(6853), key("KeyR"));
  const result = replayFlight(config, old);
  expect(result.state.elapsed).toBeCloseTo(392.6416666664739, 8);
  expect(result.state.prevRadialVel).toBeCloseTo(-1431.2062929173342, 6);
});

test("无版本回放短暂接管后重新判断奔月相位", () => {
  const old = tape(key("Orbit"), key("KeyA"), frames(5447), key("ArrowRight"), frames(1),
    key("ArrowRight", false), key("KeyA"), frames(1));
  const result = replayFlight(config, old);
  expect(result.moonAutopilot.phase).toBe("SHUTDOWN");
  expect(result.state.position.x).toBeCloseTo(1571544.7435021347, 6);
});

test("无版本回放按当年的相位窗口判断对准时机", () => {
  const old = tape(key("Orbit"), key("KeyA"), frames(4995), key("KeyA"), frames(1),
    key("KeyT"), key("KeyT"), key("KeyT"), key("KeyT"), frames(250), key("KeyA"), frames(1));
  const result = replayFlight(config, old);
  expect(result.moonAutopilot.phase).toBe("ALIGN");
  expect(result.timeScale).toBe(16);
});

test.each(["perturbed", "patched", "continuous"] as const)(
  "%s 回放拒绝跨任务或超前级段的检查点、矛盾的自由飞行标志，保留分离瞬间合法快照", model => {
    const sim = new FixedStepSimulator(config, model);
    const pad = sim.snapshot();
    for (let i = 0; i < 4; i++) sim.activateStage();
    const separated = sim.snapshot();
    sim.enterFreeFlight();
    const orbit = sim.snapshot();
    const restore = (initial: typeof pad) => replayFlight(config, { initial, actions: [key("KeyR")] });
    expect(separated.state.currentStage).toBe(2);
    expect(restore(separated).state.currentStage).toBe(0);
    const invalid = [
      { ...pad, mission: { ...pad.mission, checkpoint: separated.state } },
      { ...separated, mission: { ...separated.mission, checkpoint: orbit.state } },
      { ...pad, mission: { ...pad.mission, freeFlight: true } },
      { ...orbit, mission: { ...orbit.mission, freeFlight: false } }
    ];
    for (const initial of invalid) expect.soft(() => restore(initial)).toThrow(/快照/);
  }
);
