import { expect, test } from "vitest";
import config from "../src/data/rocket.json";
import { FlightGame } from "../src/game/application";
import { replayFlight } from "../src/game/session";

function earlySeparation(delayFrames: number) {
  const game = new FlightGame(config, false);
  game.command("EnterLaunch");
  game.command("CloseHelp");
  game.command("Space");
  for (let i = 0; i < delayFrames; i++) game.advance(1 / 60);
  expect(game.command("Space")).toBe("separated");
  return game;
}

test.each([1, 6, 10])("点火隔 %i 帧就误分级，撞地只恢复一次并回到可重新点火的发射台", delay => {
  const game = earlySeparation(delay);
  const { sim } = game.session;
  const events = [];
  game.session.record();
  game.command("ArrowRight");
  for (let i = 0; i < 180; i++) {
    const event = game.advance(1 / 60);
    if (event) events.push(event);
  }
  expect(events).toEqual(["recovered"]);
  expect(game.running).toBe(false);
  expect(sim.state).toMatchObject({ altitude: 0, currentStage: 0, elapsed: 0, throttle: 0, ignited: false });
  expect(sim.state.detached).toBeUndefined();
  expect(sim.controls.turnRight).toBe(false);
  expect(replayFlight(config, JSON.parse(JSON.stringify(game.session.stop()))).snapshot()).toEqual(sim.snapshot());
  game.command("KeyR");
  expect(game.running).toBe(false);
  expect(game.command("Space")).toBe("ignited");
  game.advance(1 / 60);
  expect(sim.state.altitude).toBeGreaterThan(0);
});

test("误分级后还未撞地，R 保留分离后的级段，允许立即重新点火", () => {
  const game = earlySeparation(1);
  const { sim } = game.session;
  const saved = sim.state;
  game.command("KeyR");
  expect(sim.state).toEqual(saved);
  expect(game.command("Space")).toBe("ignited");
  for (let i = 0; i < 120; i++) game.advance(1 / 60);
  expect(sim.state.currentStage).toBe(1);
  expect(sim.state.altitude).toBeGreaterThan(100);
});

test("低空分级仍有两秒以上再次点火时机时，撞地恢复保留分离检查点", () => {
  const game = earlySeparation(18);
  const { sim } = game.session;
  let event;
  for (let i = 0; i < 240 && !event; i++) event = game.advance(1 / 60);
  expect(event).toBe("recovered");
  expect(sim.state.currentStage).toBe(1);
  expect(sim.state.ignited).toBe(false);
  for (let i = 0; i < 90; i++) expect(game.advance(1 / 60)).toBeUndefined();
  expect(game.command("Space")).toBe("ignited");
  for (let i = 0; i < 120; i++) expect(game.advance(1 / 60)).toBeUndefined();
  expect(sim.state.altitude).toBeGreaterThan(100);
});

test("旧分段引力回放仍从录制时的低空检查点恢复", () => {
  const game = new FlightGame(config, false);
  game.command("EnterLaunch");
  game.command("CloseHelp");
  game.session.record();
  game.command("Space");
  game.advance(1 / 60);
  game.command("Space");
  for (let i = 0; i < 15; i++) game.advance(1 / 60);
  const tape = game.session.stop();
  delete tape.initial.state.aerodynamics;
  delete tape.initial.mission.checkpoint.aerodynamics;
  const old = replayFlight(config, JSON.parse(JSON.stringify(tape)));
  expect(old.state.currentStage).toBe(1);
  expect(old.state.altitude).toBeGreaterThan(0);
  expect(old.state.elapsed).toBeLessThan(.5);
});
