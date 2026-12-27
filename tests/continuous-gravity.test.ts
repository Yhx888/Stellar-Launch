import { expect, test } from "vitest";
import { FixedStepSimulator } from "../src/game/simulator";
import { FlightSession, replayFlight } from "../src/game/session";
import config from "../src/data/rocket.json";
import { EARTH, MOON, MOON_SOI_RADIUS, moonPosition, moonRate, moonVelocity } from "../src/simulation/physics";
import { coastGravity, relativeMotion } from "../src/simulation/world";
import { createInitialFlightState, stepFlight } from "../src/simulation/flight";
import type { FlightState } from "../src/simulation/types";

const model = "continuous" as const;

test("连续引力的制导和回放共用新月相，进近不向月面点火加速，关机返轨可恢复", {timeout:30000}, () => {
  const sim = new FixedStepSimulator(config,model);
  const session = new FlightSession(sim);
  session.input("KeyA");
  let burnInward = 0;
  let recorded = false;
  for (let i=0; i<18000 && !sim.state.landed; i++) {
    const event = session.advance(1/60);
    if (event === "recovered") throw Error("连续引力下未能软着陆");
    if(sim.moonAutopilot.phase==="DESCENT") {
      const s = sim.state, m = moonPosition(s.elapsed,model);
      const radial = ((s.position.x-m.x)*Math.cos(s.angle)+(s.position.y-m.y)*Math.sin(s.angle));
      if (radial<0 && s.throttle>.08) burnInward++;
      if (!recorded && relativeMotion(s,"moon").gap < 6000) { session.record(); recorded=true; }
    }
  }
  expect(sim.state.landed).toBe(true);
  expect(burnInward).toBe(0);
  expect(relativeMotion(sim.state,"moon").speed).toBeLessThan(.0001);
  expect(replayFlight(config,JSON.parse(JSON.stringify(session.stop()))).snapshot()).toEqual(sim.snapshot());
  session.input("KeyR");
  expect(sim.state.orbit.stable).toBe(true);
  expect(sim.state.throttle).toBe(0);
});

test("地月同时绕质心公转，地心系扣除月球对地心的加速度，保留历史月相", () => {
  const rate = moonRate(model);
  expect(rate).toBeCloseTo(-Math.sqrt((EARTH.mu + MOON.mu)/MOON.orbitRadius**3),14);
  expect(moonRate()).toBe(MOON.angularSpeed);
  expect(moonPosition(0,model)).toEqual(moonPosition(0));
  for (const t of [0, 1750, 8870]) {
    const m = moonPosition(t,model);
    const p = { x:m.x*.72, y:m.y*.72 };
    const gravity = coastGravity(p,t,undefined,model);
    const a = -EARTH.mu/(MOON.orbitRadius*.72)**2 + MOON.mu*((.28*MOON.orbitRadius)**-2-MOON.orbitRadius**-2);
    expect(gravity.x).toBeCloseTo(m.x/MOON.orbitRadius*a,11);
    expect(gravity.y).toBeCloseTo(m.y/MOON.orbitRadius*a,11);
    expect(relativeMotion({position:m,velocity:moonVelocity(t,model),elapsed:t,gravityModel:model},"moon").speed).toBeLessThan(1e-9);
  }
});

test("旧影响球界面两侧的飞行加速度连续，六千公里只作为制导窗口", () => {
  const state = createInitialFlightState(config, model);
  expect(state.aerodynamics).toBe("compressible");
  const m = moonPosition(3456,model);
  const g = (d: number) => coastGravity({x:m.x+MOON_SOI_RADIUS+d,y:m.y},3456,undefined,model);
  expect(Math.hypot(g(.01).x-g(-.01).x,g(.01).y-g(-.01).y)).toBeLessThan(1e-8);
});

test("无推力飞越旧界面时雅可比积分守恒，飞船不会凭空被月球捕获", () => {
  const elapsed = 6578;
  const m = moonPosition(elapsed,model), v = moonVelocity(elapsed,model);
  const position = { x: m.x + 6_400_000, y: m.y + 300_000 };
  let s: FlightState = { ...createInitialFlightState(config,model),elapsed,position,
    velocity:{x:v.x-2600,y:v.y+1470},altitude:Math.hypot(position.x,position.y)-EARTH.radius };
  const w = moonRate(model);
  const invariant = (s: FlightState) => {
    const p = s.position, center = moonPosition(s.elapsed,model);
    const D = Math.hypot(center.x-p.x,center.y-p.y);
    const potential = EARTH.mu/Math.hypot(p.x,p.y)+MOON.mu*(1/D-(p.x*center.x+p.y*center.y)/MOON.orbitRadius**3);
    return 2*potential - s.velocity.x**2-s.velocity.y**2 + 2*w*(p.x*s.velocity.y-p.y*s.velocity.x);
  };
  const initial = invariant(s);
  let minimum = Infinity, drift = 0;
  for(let i=0;i<120*600;i++) {
    s = stepFlight(s,config,1/120);
    if(i%120===0) {
      minimum = Math.min(minimum,relativeMotion(s,"moon").gap+MOON.radius);
      drift = Math.max(drift, Math.abs(invariant(s)-initial));
    }
  }
  expect(minimum).toBeLessThan(MOON_SOI_RADIUS);
  expect(s.crashed || s.landed).toBe(false);
  expect(drift/Math.abs(initial)).toBeLessThan(1e-8);
});
