import { expect, test } from "vitest";
import config from "../src/data/rocket.json";
import { FlightGame } from "../src/game/application";
import { relativeMotion } from "../src/simulation/world";
import { MOON_LANDING_SPEED_LIMIT } from "../src/simulation/flight";

const rates = [
  { name: "30 Hz", deltas: [1 / 30] },
  { name: "60 Hz", deltas: [1 / 60] },
  { name: "120 Hz", deltas: [1 / 120] },
  { name: "144 Hz", deltas: [1 / 144] },
  { name: "混合刷新率", deltas: [1 / 144, 1 / 60, 1 / 30, 1 / 90, 1 / 75, 1 / 120] }
];

const missions = (["patched","continuous"] as const).flatMap(model => rates.map(schedule => ({...schedule,model})));
test.each(missions)("$model 同一指令链在 $name 下五分钟内完成任务，无意外恢复", { timeout: 30_000 }, ({ name, deltas, model }) => {
  const game = new FlightGame(config, false, model);
  if (model === "continuous") expect(game.frame().timeScale).toBe(1);
  game.command("EnterLaunch");
  game.command("CloseHelp");
  game.command("KeyA");
  const sim = game.session.sim;
  const events = [];
  const durations: number[] = [];
  const start = performance.now();
  let frames = 0, seconds = 0, lastSpeed = 0, maxTurnRate = 0;
  while (game.running && seconds < 300) {
    const delta = deltas[frames % deltas.length]!;
    const previous = sim.state;
    const before = performance.now();
    const event = game.advance(delta);
    const turn = sim.state.angle - previous.angle;
    maxTurnRate = Math.max(maxTurnRate, Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) / delta);
    durations.push(performance.now() - before);
    if (event) events.push(event);
    if (event === "landed") lastSpeed = relativeMotion(previous, "moon").speed;
    frames++;
    seconds += delta;
  }
  const elapsed = performance.now() - start;
  durations.sort((a, b) => a - b);
  const p95 = durations[Math.floor(durations.length * 0.95)]!;
  console.log(`${name} · ${frames} 帧 · 航程 ${seconds.toFixed(2)} 秒 · 末帧前相对月速 ${lastSpeed.toFixed(2)} m/s · 无界面耗时 ${elapsed.toFixed()} ms · 推进 P95 ${p95.toFixed(3)} ms`);
  expect(events).toEqual(["orbit", "landed"]);
  expect(sim.state.landed).toBe(true);
  expect(seconds).toBeLessThanOrEqual(300);
  // 转到近月制动姿态时也要看清方向变化，按 60 Hz 折算每帧不超过约 6°。
  if (model === "continuous") expect(maxTurnRate).toBeLessThan(6.5);
  expect(lastSpeed).toBeLessThan(MOON_LANDING_SPEED_LIMIT);
  game.command("KeyR");
  expect(sim.state.orbit.stable).toBe(true);
  expect(sim.state.throttle).toBe(0);
});
