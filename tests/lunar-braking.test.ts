import { expect, test } from "vitest";
import config from "../src/data/rocket.json";
import { FlightGame } from "../src/game/application";
import { replayFlight } from "../src/game/session";
import { moonInstruments, MOON_LANDING_SPEED_LIMIT, refreshForces } from "../src/simulation/flight";
import { orbitalElements } from "../src/simulation/orbit";
import { EARTH, MOON, moonPosition, moonVelocity } from "../src/simulation/physics";

function approach(height: number, normal: number, drift: number, descent: number, tilt: number, throttle = 0) {
  const game = new FlightGame(config, true, "continuous");
  game.command("Orbit");
  const { sim } = game.session;
  const moon = moonPosition(0, "continuous"), v = moonVelocity(0, "continuous");
  const x = Math.cos(normal), y = Math.sin(normal), radius = MOON.radius + height;
  const position = { x: moon.x + x * radius, y: moon.y + y * radius };
  const velocity = { x: v.x + y * drift - x * descent, y: v.y - x * drift - y * descent };
  sim.state = refreshForces({
    ...sim.state, position, velocity, angle: normal + tilt, ignited: throttle > 0, throttle,
    altitude: Math.hypot(position.x, position.y) - EARTH.radius, orbit: orbitalElements({ position, velocity })
  }, config);
  game.session.record();
  expect(game.command("KeyA")).toBe("automatic");
  return game;
}

function expectLanding(game: FlightGame) {
  const { sim } = game.session;
  let event;
  for (let i = 0; i < 60 * 150 && !event; i++) event = game.advance(1 / 60);
  expect(event).toBe("landed");
  const { descent, drift } = sim.state.contact!;
  expect(Math.hypot(descent, drift)).toBeLessThanOrEqual(MOON_LANDING_SPEED_LIMIT);
  const tape = JSON.parse(JSON.stringify(game.session.stop()));
  expect(replayFlight(config, tape).snapshot()).toEqual(sim.snapshot());
}

test.each([[70, Math.PI, -1], [200, Math.PI, 1], [1000, .5, -1], [1000, .5, 1]])(
  "低空环月 %i m、方位 %f、方向 %i 掉头时不朝月面点火，制动后可软着陆", (height, normal, direction) => {
    const speed = Math.sqrt(MOON.mu / (MOON.radius + height));
    const game = approach(height, normal, direction * speed, 0, -direction * (Math.PI / 2 + .2));
    const { sim } = game.session;
    for (let i = 0; i < 600 && !sim.state.ignited; i++) game.advance(1 / 120);
    expect(sim.state.ignited).toBe(true);
    expect(Math.cos(moonInstruments(sim.state).tilt)).toBeGreaterThan(-.02);
    expectLanding(game);
  }
);

test.each([[200, 50, 40], [60, 30, -40], [25, 12, -40], [25, 12, 40]])(
  "离月面 %i m、下降 %i m/s、横移 %i m/s 交回制导，先减小下沉再消除侧漂", (height, descent, drift) => {
    expectLanding(approach(height, Math.PI / 2, drift, descent, .1, .1));
  }
);

test("剩余高度不足制动时仍按真实碰撞速度判定并返回轨道", () => {
  const game = approach(1, .5, 40, 80, 0);
  expect(game.advance(.1)).toBe("recovered");
  expect(game.session.sim.state.orbit.stable).toBe(true);
});

test.each([5999, 5949, 5899, 5799, 5739, 5695, 5640, 3900])(
  "距月心 %i km 交回自动驾驶，仅在实际掉头时降至两倍，转稳后恢复巡航", distance => {
    const game = approach(distance * 1000 - MOON.radius, .8, -440, 2550, 2.7);
    const { sim } = game.session;
    const rates = new Set<number>();
    let slowFrames = 0, maxTurn = 0;
    for (let i = 0; i < 600; i++) {
      const before = sim.state.angle;
      game.advance(1 / 60);
      rates.add(sim.effectiveTimeScale);
      if (sim.effectiveTimeScale === 2) slowFrames++;
      const turn = sim.state.angle - before;
      maxTurn = Math.max(maxTurn, Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) * 60);
    }
    expect([...rates]).toEqual([2, 64]);
    expect(slowFrames).toBeLessThan(5 * 60);
    expect(maxTurn).toBeLessThan(6.5);
    expect(sim.effectiveTimeScale).toBe(64);
  }
);

test("月面制动刚对准但尚有余转时不加速，收住角速度后再恢复六十四倍", () => {
  const { sim } = approach(2_000_000, .5, -300, 2000, 0).session;
  const { targetAngle } = sim.moonAutopilot.plan(sim.state);
  const aligned = { ...sim.state, angle: targetAngle };
  expect(sim.moonAutopilot.plan({ ...aligned, angularVelocity: .8 }).timeScale).toBe(2);
  expect(sim.moonAutopilot.plan(aligned).timeScale).toBe(64);
});

test.each([[600_000, 2], [200_000, 16], [60_000, 4], [10_000, 1]])(
  "月面高度 %i m 时根据画面角速率限速，避免小幅修正反复跳档，预期 %i 倍", (height, rate) => {
    const { sim } = approach(height, .5, 0, 500, 0).session;
    const { targetAngle } = sim.moonAutopilot.plan(sim.state);
    const correction = sim.moonAutopilot.plan({ ...sim.state, angle: targetAngle - .2, angularVelocity: .1 });
    expect(correction.timeScale).toBe(rate);
  }
);

test.each(["WAIT", "ALIGN", "CRUISE"] as const)("%s 阶段手动调姿后交回制导，转正前限速且不改变旧回放", phase => {
  for (const model of ["patched", "perturbed", "continuous"] as const) {
    const game = new FlightGame(config, true, model);
    game.command("Orbit");
    game.command("ArrowRight");
    for (let i = 0; i < 300; i++) game.advance(1 / 60);
    game.command("ArrowRight", false);
    game.command("KeyA");
    const { sim } = game.session;
    // 最早的回放要等第一个物理步才推断接管相位，先完成同步再指定待测阶段。
    if (!sim.state.aerodynamics) game.advance(1 / 120);
    sim.moonAutopilot.phase = phase;
    const speed = phase === "ALIGN" ? 16 : 64;
    game.advance(1 / 60);
    expect(sim.effectiveTimeScale).toBe(model === "continuous" ? 2 : speed);
    if (model !== "continuous") continue;
    let maxTurn = 0;
    for (let i = 0; i < 240; i++) {
      const before = sim.state.angle;
      game.advance(1 / 60);
      maxTurn = Math.max(maxTurn, Math.abs(sim.state.angle - before) * 60);
    }
    expect(maxTurn).toBeLessThan(6.5);
    expect(sim.effectiveTimeScale).toBe(speed);
  }
});
