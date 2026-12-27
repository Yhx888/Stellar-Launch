import { expect, onTestFinished, test, vi } from "vitest";
import config from "../src/data/rocket.json";
import { FlightGame } from "../src/game/application";
import { ascentCue, localPitch } from "../src/game/flightCoach";
import { replayFlight } from "../src/game/session";
import { landingGearExtension } from "../src/simulation/flight";
import { createLessonPanel } from "../src/ui/lessons";

function classroom() {
  const game = new FlightGame(config, false, "continuous");
  game.command("Lessons");
  expect(game.screen).toBe("lessons");
  return game;
}

function watch(number: number) {
  const game = classroom();
  game.command("Lesson" + number);
  const lesson = game.lessons!;
  const nodes = new Map<string, { textContent: string }>();
  const get = (id: string) => {
    const node = nodes.get(id) ?? { textContent: "", style: {}, setAttribute() {}, classList: { toggle() {} } };
    nodes.set(id, node);
    return node;
  };
  vi.stubGlobal("document", { getElementById: get });
  onTestFinished(() => { vi.unstubAllGlobals(); });
  const draw = createLessonPanel();
  function at(second: number) {
    while (lesson.playing && lesson.seconds < second) game.advance(1 / 60);
    draw(lesson);
    return { key: get("lesson-key").textContent, title: get("lesson-title").textContent,
      detail: get("lesson-detail").textContent };
  }
  return { at, lesson, sim: lesson.session.sim };
}

test("起飞到第一次分级前各课连续衔接，2 km 和 18 km 的两次重力转弯都能跟着提示学", () => {
  const game = classroom();
  for (let i = 0; i < 2; i++) {
    const lesson = game.lessons!;
    while (lesson.playing) lesson.advance(1/60);
    const end = game.frame().state;
    game.command("NextLesson");
    expect(game.frame().state).toEqual(end);
  }
  const { at, sim, lesson } = watch(2);
  let turning = false;
  const turns: number[] = [];
  for (let i = 0; i <= lesson.duration * 60; i++) {
    const cue = at(i/60);
    const guide = ascentCue(sim.state, localPitch(sim.state, false));
    if (sim.controls.turnRight && !guide.turn) {
      expect(cue.key).toBe(turns.length === 1 ? "松手" : "35 km");
    }
    if (turning && !sim.controls.turnRight) {
      expect(cue.key).not.toBe("→");
      expect(cue.detail).toContain("松");
    }
    if (!turning && sim.controls.turnRight) {
      turns.push(Math.floor(sim.state.altitude / 1000));
      expect(cue.key).toBe("→");
    }
    turning = sim.controls.turnRight;
  }
  expect(turns).toEqual([2, 18]);
  expect(turning).toBe(false);
  expect(at(lesson.duration).detail).toContain("35");
});

test.each([3, 4])("第 %i 课只在实际分级或点火提示亮起时标空格，切图后不再提示来回切换", number => {
  const { at, lesson, sim } = watch(number);
  let space = 0;
  for (let i = 0; i <= lesson.duration * 60; i++) {
    const cue = at(i / 60);
    const guide = ascentCue(sim.state, localPitch(sim.state, false));
    expect(cue.key === "Space", `第 ${i} 帧`).toBe(!!guide.stage);
    if (cue.key === "Space") space++;
    if (guide.power === "ArrowDown") expect(cue.title).toContain("收油");
    if (lesson.mapMode) expect(["M", "F"]).not.toContain(cue.key);
    if (lesson.burnPreview) expect(cue.key).toBe("橙线");
  }
  expect(space).toBeGreaterThan(0);
});

test("第三课油门未归零时不提示松手，右转开始时字幕跟随演示按键", () => {
  const { at, sim } = watch(3);
  const cue = at(15);
  expect(sim.state.throttle).toBeGreaterThan(.3);
  expect(sim.controls.throttleDown).toBe(true);
  expect(cue.title).not.toContain("松手");
  expect(at(17.5).key).toBe("→");
  expect(sim.state.throttle).toBe(0);
  expect(sim.controls.turnRight).toBe(true);
  expect(at(22.4).key).not.toBe("→");
  expect(at(22.4).detail).toContain("105");
});

test("第五课只在稳定且按钮为关机时提示 X，留足辨认时间，关机后立即撤去按键", () => {
  const { at, lesson, sim } = watch(5);
  let available = 0, unsafe = 0;
  for (let frame = 0; frame <= lesson.duration * 60; frame++) {
    const cue = at(frame / 60);
    const { orbit, ignited, throttle } = sim.state;
    if (sim.controls.turnLeft) expect(cue.detail).toContain("左");
    if (orbit.stable && sim.controls.throttleDown) {
      expect(cue.key).not.toBe("↓");
      expect(cue.title).toContain("松");
    }
    if (cue.key !== "X") continue;
    if (!orbit.stable || !ignited || throttle <= 0 || sim.controls.throttleDown) unsafe++;
    else available++;
  }
  expect(unsafe).toBe(0);
  expect(available).toBeGreaterThanOrEqual(120);
  expect(at(lesson.duration).detail).toMatch(/重启|重新点火/);
  expect(sim.state.ignited).toBe(false);
  expect(sim.state.orbit.stable).toBe(true);
});

test("第六课真实按 T 循环五档，演示自动加速、方向键接管及检查点恢复", () => {
  const { lesson, sim } = watch(6);
  const rates = [sim.effectiveTimeScale];
  lesson.session.record();
  while (lesson.playing) {
    lesson.advance(1 / 60);
    if (rates.at(-1) !== sim.effectiveTimeScale) rates.push(sim.effectiveTimeScale);
  }
  const tape = lesson.session.stop();
  expect(tape.actions.flatMap(a => "code" in a && a.pressed ? [a.code] : [])).toEqual([
    "KeyT", "KeyT", "KeyT", "KeyT", "KeyT", "KeyA", "ArrowDown", "KeyR"
  ]);
  expect(rates).toEqual([1, 2, 4, 16, 64, 1, 64, 1]);
  expect(replayFlight(config, JSON.parse(JSON.stringify(tape))).snapshot()).toEqual(sim.snapshot());
});

test("第七课关机后才显示六十四倍巡航，点火时保留推力预估", () => {
  const { at, sim, lesson } = watch(7);
  expect(at(7).key).not.toBe("M");
  expect(lesson.mapMode).toBe(true);
  expect(at(19).key).toBe("橙线");
  expect(sim.state.throttle).toBeGreaterThan(0);
  expect(lesson.burnPreview).toBe(true);
  let braking = 0, cruising = 0;
  while (lesson.playing) {
    const cue = at(lesson.seconds + 1 / 120);
    if (sim.moonAutopilot.phase !== "CRUISE") {
      expect(cue.key).not.toBe("64×");
    } else if (sim.state.throttle > 0) {
      expect(sim.effectiveTimeScale).toBe(1);
      expect(cue.key).toBe("1×");
      braking++;
    } else if (sim.effectiveTimeScale === 64) {
      expect(cue.key).toBe("64×");
      cruising++;
    } else expect(cue.key).not.toBe("64×");
  }
  expect(braking).toBeGreaterThanOrEqual(50);
  expect(cruising).toBeGreaterThanOrEqual(120);
  expect(sim.effectiveTimeScale).toBe(64);
  expect(sim.state.throttle).toBe(0);
});

test("第八课自动放腿不提示按键干预，触月后才显示着陆结果与返轨键", () => {
  const { at, sim, lesson } = watch(8);
  expect(at(0).key).not.toBe("G");
  expect(at(11.1).detail).toContain("预计接地");
  expect(at(11.1).detail).toContain("满推");
  expect(at(15.8).title).not.toBe("最后几米");
  for (let i = 16 * 60; i <= lesson.duration * 60; i++) {
    const cue = at(i / 60);
    expect(cue.key === "R").toBe(sim.state.landed);
    expect(cue.title.includes("成功")).toBe(sim.state.landed);
  }
  expect(sim.state.landed).toBe(true);
});

test.each([1, 2, 3, 4, 5, 6, 7, 8])("第 %i 课每条字幕都留足阅读时间，停下来读时飞行状态不变，暂停不消耗阅读时间", number => {
  const { at, lesson, sim } = watch(number);
  const shown: { text: string; seconds: number }[] = [];
  let held = 0;
  while (lesson.playing) {
    const { title, detail } = at(lesson.seconds);
    const text = title + detail;
    if (shown.at(-1)?.text !== text) shown.push({ text, seconds: 0 });
    const { reading } = lesson;
    const before = sim.state;
    if (reading && !held++) {
      lesson.paused = true;
      for (let i = 0; i < 600; i++) lesson.advance(1 / 60);
      lesson.paused = false;
      expect(lesson.reading).toBe(true);
    }
    lesson.advance(1 / 60);
    if (reading) expect(sim.state).toBe(before);
    shown.at(-1)!.seconds += 1 / 60;
  }
  expect(held).toBeGreaterThan(0);
  // 最后一条在结束后仍然可见，其余字幕连读带看每秒不超过七个字。
  for (const { text, seconds } of shown.slice(0, -1)) expect(text.length / seconds, text).toBeLessThanOrEqual(7);
  expect(lesson.reading).toBe(false);
});

test("在第一条字幕期间重播，也会重新留出阅读时间", () => {
  watch(1);
  const game = classroom();
  const draw = createLessonPanel();
  draw(game.lessons!);
  while (game.lessons!.reading) game.advance(1 / 60);
  expect(game.lessons!.seconds).toBe(0);
  game.command("ReplayLesson");
  draw(game.lessons!);
  expect(game.lessons!.reading).toBe(true);
});

test("首页选看任意一节飞行课堂，暂停和重播只控制演示，不产生玩家飞行记录", () => {
  const game = classroom();
  const saved = game.session.sim.snapshot();
  game.session.record();
  game.command("Lesson8");
  const start = game.frame().state;
  expect(start.currentStage).toBe(2);
  expect(game.frame().autopilot).toBe(true);
  expect(landingGearExtension(start)).toBe(0);
  game.advance(.05);
  game.command("Space");
  const paused = game.frame().state;
  expect(paused.elapsed).toBeGreaterThan(start.elapsed);
  for (const cmd of ["KeyA","KeyG","KeyR","KeyX","KeyT","KeyM","StageAction","Burn","Orbit","EnterLaunch"]) {
    game.command(cmd);
    game.advance(.1);
    expect(game.frame().state).toBe(paused);
  }
  expect(game.mapMode || game.burnPreview || game.running).toBe(false);
  game.command("ReplayLesson");
  expect(game.frame().state).toEqual(start);
  expect(game.running).toBe(true);
  game.command("ArrowLeft");
  expect(game.lessons?.index).toBe(6);
  game.command("ArrowRight");
  expect(game.lessons?.index).toBe(7);
  game.command("Escape");
  expect(game.screen).toBe("title");
  expect(game.lessons).toBeUndefined();
  expect(game.session.stop().actions).toEqual([]);
  expect(game.session.sim.snapshot()).toEqual(saved);
  expect(game.frame().state.elapsed).toBe(0);
  game.command("Orbit");
  expect(game.screen).toBe("title");
});

test.each([1/30,1/60,1/144])("八节课使用实际指令和动力学，跨每帧 %f 秒可重现手飞关机入轨、窗口点火及软着陆", dt => {
  const game = classroom();
  const stages = new Set<number>();
  let burn = false, transfer = false, gear = false, takeover = false, map = false;
  for (let i = 0; i < 8; i++) {
    expect(game.lessons?.index).toBe(i);
    expect(game.running).toBe(true);
    for (let time = 0; time < 38 && game.running; time += dt) {
      expect(game.advance(dt)).toBeUndefined();
      const demo = game.lessons!.session.sim;
      stages.add(demo.state.currentStage);
      expect(demo.state.gravityModel).toBe("continuous");
      expect(demo.state.crashed).toBe(false);
      burn ||= game.burnPreview && demo.state.throttle > 0;
      map ||= game.mapMode;
      transfer ||= demo.controls.autopilot && demo.moonAutopilot.phase === "TLI" && demo.state.throttle > 0;
      takeover ||= i === 5 && demo.controls.throttleDown && demo.effectiveTimeScale === 1;
      const extension = landingGearExtension(demo.state);
      gear ||= extension > 0 && extension < 1;
    }
    expect(game.running).toBe(false);
    expect(game.lessons!.ended).toBe(true);
    const frame = game.frame();
    if (i === 0) expect(frame.state.altitude).toBeGreaterThan(300);
    if (i === 1) expect(frame.state.angle).toBeLessThan(1.4);
    if (i === 2) expect(frame.state.currentStage).toBe(1);
    if (i === 3) expect(frame.state.currentStage).toBe(2);
    if (i === 4) {
      expect(frame.state.orbit.stable).toBe(true);
      expect(frame.state.throttle).toBe(0);
      expect(frame.state.ignited || frame.autopilot).toBe(false);
    }
    if (i < 7) game.command("NextLesson");
  }
  expect([...stages]).toEqual([0, 1, 2]);
  expect({ burn, transfer, gear, takeover, map }).toEqual({ burn:true, transfer:true, gear:true, takeover:true, map:true });
  const landed = game.frame().state;
  expect(landed.landed).toBe(true);
  expect(landed.contact!.descent).toBeLessThan(4);
  game.command("Practice");
  expect(game.screen).toBe("flight");
  expect(game.frame().timeScale).toBe(1);
  expect(game.frame().state.elapsed).toBe(0);
  expect(game.session.sim.mission.freeFlight || game.mapMode || game.burnPreview || game.running).toBe(false);
  expect(game.command("Space")).toBe("ignited");
});
