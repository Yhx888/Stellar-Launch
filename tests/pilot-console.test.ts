import { expect, test } from "vitest";
import config from "../src/data/rocket.json";
import { FlightGame } from "../src/game/application";
import { replayFlight } from "../src/game/session";
import { landingGearExtension, createInitialFlightState } from "../src/simulation/flight";
import { MOON, moonPosition, moonVelocity } from "../src/simulation/physics";

function cockpit(orbit = true) {
  const game = new FlightGame(config,orbit,"continuous");
  if (orbit) game.command("Orbit");
  else { game.command("EnterLaunch"); game.command("CloseHelp"); }
  return game;
}

test("轨道关机后恢复仍然关机，暂停菜单和月面返轨不再自动加速", () => {
  const game = cockpit();
  const sim = game.session.sim;
  game.command("StageAction");
  game.advance(.01);
  game.command("KeyX");
  expect(sim.state.ignited).toBe(false);
  const cut = sim.state.elapsed;
  game.command("KeyA");
  game.advance(.1);
  game.command("Escape");
  game.command("Recover");
  expect(sim.state.elapsed).toBeCloseTo(cut,6);
  expect(sim.state.ignited || sim.controls.autopilot).toBe(false);
  game.command("KeyA");
  sim.state = { ...sim.state, landed:true };
  game.command("KeyR");
  game.advance(.1);
  expect(sim.controls.autopilot).toBe(false);
  expect(sim.effectiveTimeScale).toBe(1);
});

test("一倍手飞误分级的检查点留够两秒后，撞地不复位到起飞前", () => {
  const game = cockpit(false);
  game.command("Space");
  for (let i=0; i<33; i++) game.advance(1/60);
  game.command("Space");
  for (let i=0;i<360;i++) if (game.advance(1/60)==="recovered") break;
  expect(game.session.sim.state.currentStage).toBe(1);
  expect(game.session.sim.state.altitude).toBeGreaterThan(4);
});

test.each([[600,80],[1000,100],[50,30],[20,16]])("离月面 %i 米关机再接管，按制动需求重新点火并软着陆", (h,vDown) => {
  const game = cockpit(), sim = game.session.sim, t=8600;
  const moon=moonPosition(t,"continuous"), v=moonVelocity(t,"continuous");
  const position={x:moon.x,y:moon.y+MOON.radius+h};
  sim.state={ ...sim.state,elapsed:t,position,altitude:Math.hypot(position.x,position.y)-6371000,
    velocity:{x:v.x,y:v.y-vDown},angle:Math.PI/2,ignited:true,throttle:.15 };
  game.command("KeyX");
  expect(sim.state.ignited).toBe(false);
  game.command("KeyA");
  game.advance(1/60);
  expect(sim.state.throttle).toBeLessThan(.4);
  for(let i=0; i<2400&&game.running; i++) {
    if (game.advance(1/60)==="recovered") throw Error("意外撞月");
  }
  expect(sim.state.landed).toBe(true);
  expect(sim.state.contact!.descent).toBeLessThan(18);
});

test.each([[229.08,161.25,true],[78.62,112.16,false],[82.74,110,true]] as const)(
  "接管剩余 %i 米的超速下降，尚有足够距离时按实际速度保留制动", (gap,down,ignited) => {
    const game = cockpit(),sim=game.session.sim,t=10278;
    const m=moonPosition(t,"continuous"),v=moonVelocity(t,"continuous");
    const theta=Math.atan2(m.y,m.x)+Math.PI;
    const x=Math.cos(theta),y=Math.sin(theta);
    const position={x:m.x+x*(MOON.radius+gap),y:m.y+y*(MOON.radius+gap)};
    sim.state={ ...sim.state, elapsed:t, position, altitude:Math.hypot(position.x,position.y)-6371000,
      angle:theta, velocity:{x:v.x-down*x,y:v.y-down*y}, ignited,throttle:0 };
    game.command("KeyA");
    for(let i=0;i<1200&&game.running;i++) {
      if (game.advance(1/60)==="recovered") throw Error("尚有足够制动空间，接管不应坠毁");
    }
    expect(sim.state.landed).toBe(true);
    expect(sim.state.contact!.descent).toBeLessThan(18);
  });

test("手动默认为一倍，接管发射也会从三倍降到一倍，视角切换不干预飞行", () => {
  const game = cockpit(false);
  expect(game.frame().timeScale).toBe(1);
  expect(game.command("StageAction")).toBe("ignited");
  game.advance(.1);
  expect(game.session.sim.state.elapsed).toBeCloseTo(.1);
  game.command("KeyA");
  expect(game.frame().timeScale).toBe(3);
  game.command("ArrowLeft");
  expect(game.frame().timeScale).toBe(1);
  game.command("ArrowLeft",false);
  const before = game.session.sim.state.elapsed;
  game.advance(.1);
  expect(game.session.sim.state.elapsed-before).toBeCloseTo(.1);
  expect(game.command("StageAction")).toBe("separated");
  expect(game.session.sim.state.currentStage).toBe(1);
  game.command("KeyG");
  expect(game.session.sim.state.gear).toBeUndefined();
});

test.each(["ArrowUp","ArrowDown","ArrowLeft","ArrowRight","StageAction","KeyG","KeyX","Space"])(
  "手动高倍率下 %s 在第一个物理步之前恢复一倍并保留回放", code => {
  const game = cockpit();
  const sim = game.session.sim;
  game.session.record();
  for(let i=0;i<4;i++) game.command("KeyT");
  game.command("KeyM");
  expect(sim.effectiveTimeScale).toBe(64);
  game.command(code);
  expect(sim.effectiveTimeScale).toBe(1);
  game.advance(.1);
  expect(sim.state.elapsed).toBeCloseTo(.1);
  const record = JSON.parse(JSON.stringify(game.session.stop()));
  expect(replayFlight(config,record).snapshot()).toEqual(sim.snapshot());
});

test("驾驶台末级关机重启与收放腿均能接管自动驾驶，暂停隔离输入", () => {
  const game = cockpit();
  const sim = game.session.sim;
  game.command("KeyA");
  game.advance(.1);
  game.command("KeyG");
  expect(sim.controls.autopilot).toBe(false);
  expect(sim.effectiveTimeScale).toBe(1);
  expect(sim.state.gear).toBe("open");
  expect(landingGearExtension(sim.state)).toBe(0);
  for (let i=0; i<5; i++) game.advance(.1);
  const halfway = landingGearExtension(sim.state);
  expect(halfway).toBeGreaterThan(.1);
  expect(halfway).toBeLessThan(1);
  game.command("Escape");
  game.command("KeyG");
  game.command("StageAction");
  game.advance(.1);
  expect(landingGearExtension(sim.state)).toBe(halfway);
  game.command("Resume");
  game.command("KeyG");
  expect(landingGearExtension(sim.state)).toBeCloseTo(halfway,8);
  for (let i=0; i<16; i++) game.advance(.1);
  expect(landingGearExtension(sim.state)).toBe(0);
  game.command("StageAction");
  expect(sim.state.ignited).toBe(true);
  game.command("StageAction");
  expect(sim.state.ignited).toBe(false);
  expect(sim.state.throttle).toBe(0);
  game.command("StageAction");
  expect(sim.state.ignited).toBe(true);
  expect(sim.state.currentStage).toBe(2);
});

test("近月自动放腿，手动收起仍按真实接地速度判定，返回轨道清除手动选择", () => {
  const game = cockpit();
  const sim = game.session.sim;
  const moon = moonPosition(0,"continuous"), v = moonVelocity(0,"continuous");
  const position = {x:moon.x,y:moon.y+MOON.radius+8};
  sim.state = { ...sim.state, position, velocity:{x:v.x,y:v.y-2},angle:Math.PI/2 };
  expect(landingGearExtension(sim.state)).toBe(1);
  game.command("KeyG");
  for (let i=0;i<50 && game.running;i++) game.advance(.1);
  expect(sim.state.landed).toBe(true);
  expect(landingGearExtension(sim.state)).toBe(0);
  expect(sim.state.contact!.descent).toBeLessThan(18);
  game.command("KeyR");
  expect(sim.state.gear).toBeUndefined();
  expect(landingGearExtension(createInitialFlightState(config,"continuous"))).toBe(0);
});
