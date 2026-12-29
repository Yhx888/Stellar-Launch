import { afterEach, expect, test, vi } from "vitest";
import { createShell } from "../src/ui/shell";
import { createHud } from "../src/ui/hud";
import { FlightGame } from "../src/game/application";
import config from "../src/data/rocket.json";
import { EARTH, moonPosition, moonVelocity, MOON } from "../src/simulation/physics";
import { orbitalElements } from "../src/simulation/orbit";
import { createControlState } from "../src/game/controls";

function screen() {
  const elements = new Map<string, ReturnType<typeof element>>();
  let active: ReturnType<typeof element> | undefined;
  function element(id: string) {
    const attrs = new Map<string, string>();
    return {
      id, hidden: false, inert: false, disabled: false, textContent: "",
      style: { setProperty: vi.fn(), transform: "" }, classList: { toggle: vi.fn() },
      children: [] as unknown[],
      setAttribute(name: string, value: string) { attrs.set(name, value); },
      getAttribute(name: string) { return attrs.get(name); },
      focus() { active = this; }
    };
  }
  function get(id: string) {
    if (!elements.has(id)) elements.set(id, element(id));
    return elements.get(id)!;
  }
  get("game-shell").children = [
    "launch-gate", "lessons-menu", "help-menu", "pause-menu", "tool-rail", "map-legend", "notice", "flight-panel", "control-deck"
  ].map(get);
  vi.stubGlobal("document", { getElementById: get, querySelectorAll: () => [], get activeElement() { return active; } });
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  return { shell: createShell(false), get, focused: () => active?.id };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const cameraInfo = {
  width: 1280, height: 720, pixels: 100, metres: 1_000_000, zoom: 1, free: false,
  offsetX: 640, offsetY: 997.1, follow: 0,
  overlapsPath: (x: number, _y: number, w: number) => Math.abs(x - 640) < w
};
const mapOverlay = { mapMode: true, cameraInfo, encounterMarker: undefined, extensionMarker: undefined,
  burnExtensionMarker: undefined, mapMarker: () => undefined };

function instruments() {
  const { get } = screen();
  const game = new FlightGame(config, false);
  const hud = createHud();
  const draw = (frame: ReturnType<typeof game.frame>) => hud(frame, {
    ...mapOverlay, mapMode: false
  });
  game.command("EnterLaunch");
  game.command("CloseHelp");
  return { game, get, draw };
}

test("飞行仪表随日景、深空和地图换墨色，返回地面不残留深色主题", () => {
  const { draw, get, game } = instruments();
  const frame = game.frame();
  const ink = () => get("game-shell").getAttribute("data-dial");
  draw(frame);
  expect(ink()).toBe("coast");
  draw({ ...frame, state: { ...frame.state, altitude: 8_000 } });
  expect(ink()).toBe("sky");
  draw({ ...frame, state: { ...frame.state, altitude: 72_000 } });
  expect(ink()).toBe("night");
  createHud()(frame,mapOverlay);
  expect(ink()).toBe("night");
  draw(frame);
  expect(ink()).toBe("coast");
});

test("模拟视角标尺与相对读数投影到画面，退出后清理事件和网格", () => {
  const { game, get } = instruments();
  const draw = createHud();
  game.command("Space");
  while (game.session.sim.state.altitude < 3000) game.advance(1/60);
  const frame = game.frame();
  draw(frame, mapOverlay);
  expect(get("game-shell").getAttribute("data-view")).toBe("map");
  expect(get("view-name").textContent).toBe("模拟视角");
  expect(get("view-status").textContent).toContain("全轨迹");
  expect(get("scale-text").textContent).toBe("1000 km");
  expect(get("trail-legend").hidden).toBe(true);
  expect(get("map-scale").style.setProperty).toHaveBeenCalledWith("--ruler", "100px");
  expect(get("ship-label").textContent).toContain("m/s");
  expect(get("velocity-vector").hidden).toBe(false);
  expect(get("velocity-vector").style.transform).toMatch(/rotate\(-1\.57/);
  expect(get("earth-label").textContent).toContain("地球");
  expect(get("moon-label").hidden).toBe(true);
  expect(get("arrival-label").textContent).toMatch(/撞地.*\d\d:\d\d/);
  expect(get("impact-label").hidden).toBe(true);
  for (const id of ["ship-label", "arrival-label", "earth-label"]) {
    const x = Number(get(id).style.transform.match(/translate\(([\d.]+)px/)?.[1]);
    expect(Math.abs(x-640)).toBeGreaterThan(64);
  }
  draw(frame, { ...mapOverlay, mapMode: false, cameraInfo: { ...cameraInfo, zoom: 1.25 } });
  expect(get("view-status").textContent).toBe("视野 256 m");
  expect(get("trail-legend").hidden).toBe(true);
  draw(frame, { ...mapOverlay, mapMode: false, cameraInfo: { ...cameraInfo, zoom: .05 } });
  expect(get("trail-legend").hidden).toBe(false);
  for (const id of ["survey", "map-grid", "map-scale", "velocity-vector", "ship-bearing"]) expect(get(id).hidden).toBe(true);
  for (const id of ["ship-label", "earth-label", "arrival-label"]) expect(get(id).textContent).toBe("");
});

test("地图的点火窗口使用任务时间，顺行速度差只在合适的转移轨道显示", () => {
  const { get } = screen();
  const game = new FlightGame(config,true,"continuous");
  game.command("Orbit");
  const hud = createHud();
  const frame = game.frame();
  expect(frame.transfer).toBeDefined();
  hud(frame,mapOverlay);
  expect(get("transfer-data").hidden).toBe(false);
  expect(get("transfer-clock").textContent).toMatch(/01:3\d:\d\d/);
  expect(get("transfer-speed").textContent).toMatch(/17\d\d m\/s/);
  hud({...frame,transfer:{ ready:true, seconds:0, deltaV:12 }},mapOverlay);
  expect(get("transfer-clock").textContent).toContain("窗口内");
  expect(get("pitch-target").hidden).toBe(false);
  expect(get("guide-detail").textContent).toContain("顺行");
  hud({...frame,transfer:undefined},mapOverlay);
  expect(get("transfer-data").hidden).toBe(true);
  expect(get("transfer-speed").textContent).toBe("");
  hud(frame, {...mapOverlay,mapMode:false});
  expect(get("transfer-data").hidden).toBe(true);
});

test("固定近景显示实际竖向视野，拉到星球尺度时不显示无意义的 0%", () => {
  const { game,get }=instruments();
  const draw=createHud();
  const frame=game.frame();
  const show=(zoom:number)=>draw(frame,{ ...mapOverlay,mapMode:false,cameraInfo:{ ...cameraInfo,zoom } });
  show(1);
  expect(get("view-status").textContent).toContain("320 m");
  expect(get("body-view").hidden).toBe(false);
  expect(get("ship-reticle").hidden).toBe(true);
  show(320/1550);
  expect(get("view-status").textContent).toContain("1.55 km");
  show(320/8e6);
  expect(get("game-shell").getAttribute("data-dial")).toBe("night");
  expect(get("fit-label").textContent).toBe("近景");
  expect(get("ship-reticle").hidden).toBe(false);
  expect(get("view-status").textContent).toContain("8000 km");
  expect(get("view-status").textContent).not.toContain("0%");
  draw(frame,mapOverlay);
  expect(get("body-view").hidden).toBe(true);
  expect(get("ship-reticle").hidden).toBe(true);
  show(1);
  expect(get("fit-label").textContent).toBe("复位");
  expect(get("game-shell").getAttribute("data-dial")).toBe("coast");
  expect(get("ship-reticle").hidden).toBe(true);
});

test("地图拖离飞船后提供回看方位，复位后收起，待发时没有虚构的速度箭头", () => {
  const { game, get } = instruments();
  const draw = createHud();
  const frame = game.frame();
  draw(frame, { ...mapOverlay, cameraInfo: { ...cameraInfo, free: true, offsetX: -2000 } });
  expect(get("view-status").textContent).toContain("自由");
  expect(get("ship-bearing").hidden).toBe(false);
  expect(get("ship-bearing").style.setProperty).toHaveBeenCalledWith("--bearing", expect.stringMatching(/^-?3\.14/));
  expect(get("ship-label").hidden).toBe(true);
  draw(frame, mapOverlay);
  expect(get("ship-bearing").hidden).toBe(true);
  expect(get("velocity-vector").hidden).toBe(true);
});

test("换课时同步显示实际时间倍率，退出课堂收起详细遥测", () => {
  const { shell, get } = screen();
  const game = new FlightGame(config,false,"continuous");
  game.command("Lessons");
  game.command("Lesson6");
  shell.update("lessons",true,createControlState());
  for (let i=0; i<40; i++) game.advance(.1);
  shell.showLesson(game.lessons!);
  expect(get("lesson-rate").textContent).toContain("64×");
  Reflect.set(get("flight-details"),"open",true);
  shell.update("flight",false,createControlState());
  expect(Reflect.get(get("flight-details"),"open")).toBe(false);
});

test.each([[18.1624, "18.16 m/s"], [18.0032, ">18.00 m/s"], [17.991, "17.99 m/s"]])(
  "近月面板常显合速 %s，限速附近不把超限显示成达标", (speed, label) => {
    const { get, draw, game } = instruments();
    const frame = game.frame(), moon = moonPosition(0), v = moonVelocity(0);
    const state = { ...frame.state, altitude: 14_000_000, currentStage: 2,
      position: { x: moon.x, y: moon.y + MOON.radius + .174 }, velocity: { x: v.x + 3, y: v.y - Math.sqrt(speed*speed - 9) } };
    draw({ ...frame, state });
    expect(get("lunar-height").textContent).toBe("0.17 m");
    expect(get("lunar-speed").textContent).toBe(label);
    expect(get("lunar-speed-row").getAttribute("data-spare")).toBe("false");
    draw({ ...frame, state: { ...state, landed: true, contact: { descent: 2, drift: 0, tilt: 0 } } });
    expect(get("lunar-speed-row").getAttribute("data-spare")).toBe("true");
    expect(get("descent-row").getAttribute("data-spare")).toBe("false");
  });

test("常显读数随飞行阶段增减，近月只留月面读数", () => {
  const { get, draw, game } = instruments();
  const frame = game.frame();
  const shown = () => ["altitude","speed","vertical","apoapsis","periapsis","orbit"]
    .filter(id => get(id + "-row").getAttribute("data-spare") === "false");
  const at = (phase: typeof frame.phase, currentStage: number, altitude: number, verticalSpeed = 100) =>
    draw({ ...frame, phase, verticalSpeed, state: { ...frame.state, currentStage, altitude } });
  draw(frame);
  expect(shown()).toEqual(["altitude","speed"]);
  at("ASCENT", 0, 20_000);
  expect(shown()).toEqual(["altitude","speed"]);
  at("STAGE_1", 1, 60_000);
  expect(shown()).toEqual(["altitude","speed","apoapsis"]);
  at("STAGE_1", 1, 60_000, -80);
  expect(shown()).toEqual(["altitude","speed","vertical","apoapsis"]);
  at("INSERTION", 2, 150_000);
  expect(shown()).toEqual(["altitude","speed","apoapsis","periapsis","orbit"]);
  at("FREE_FLIGHT", 2, 150_000);
  expect(shown()).toEqual(["altitude","speed","apoapsis","periapsis"]);
  const moon = moonPosition(0);
  draw({ ...frame, phase: "FREE_FLIGHT", state: { ...frame.state, altitude: 14_000_000, currentStage: 2,
    position: { x: moon.x, y: moon.y + MOON.radius + 5000 } } });
  expect(get("lunar-data").hidden).toBe(false);
  expect(shown()).toEqual([]);
});

test("课堂只允许观看和选课，退出后焦点回到首页入口", () => {
  const { shell, get, focused } = screen();
  shell.update("title",false,createControlState());
  expect(get("lessons-menu").hidden).toBe(true);
  shell.update("lessons",false,createControlState());
  expect(get("lessons-menu").hidden || get("lessons-menu").inert).toBe(false);
  expect(get("control-deck").inert && get("flight-panel").inert).toBe(true);
  expect(focused()).toBe("lesson-play");
  shell.update("title",false,createControlState());
  expect(focused()).toBe("lessons-button");
});

test("读完首次手册后不会在发射台上方继续提示手册已开启", () => {
  vi.useFakeTimers();
  const { shell, get } = screen();
  shell.update("title",false,createControlState());
  shell.report("guide","");
  shell.update("help",false,createControlState());
  shell.update("flight",false,createControlState());
  expect(get("notice").getAttribute("aria-hidden")).toBe("true");
  expect(get("notice").textContent).toBe("");
});

test("误分级撞地退回发射准备时说明重新点火，安全检查点恢复不重置进度", () => {
  vi.useFakeTimers();
  const { shell, get } = screen();
  shell.report("recovered", "一级", true);
  expect(get("notice").textContent).toMatch(/发射台.*Space/);
  shell.report("recovered", "二级", false);
  expect(get("notice").textContent).toContain("检查点");
});

test("自动驾驶拒绝接管时通知保留手动与恢复途径", () => {
  vi.useFakeTimers();
  const { shell, get } = screen();
  shell.report("takeoverUnavailable", "");
  expect(get("notice").textContent).toMatch(/手动.*R/);
});

test("点火、分级、末级关机和零推力重启的图标、按键、文字与读屏名称一致", () => {
  const { get } = screen();
  const game = new FlightGame(config, false, "continuous");
  game.command("EnterLaunch");
  game.command("CloseHelp");
  const hud = createHud();
  const check = (label: string, shortcut: string) => {
    hud(game.frame(), { ...mapOverlay, mapMode: false });
    const stage = get("stage-button");
    expect(get("stage-action").textContent).toBe(label);
    expect(stage.getAttribute("data-action")).toBe(label);
    expect(stage.getAttribute("aria-keyshortcuts")).toBe(shortcut);
    expect(stage.getAttribute("aria-label")).toContain(label);
    expect(stage.getAttribute("title")).toContain(shortcut);
    expect(get("gear-button").disabled).toBe(game.session.sim.state.currentStage !== 2);
  };
  for (let i = 0; i < 2; i++) {
    check("点火", "Space");
    game.command("StageAction");
    check("分级", "Space");
    game.command("StageAction");
  }
  check("点火", "X");
  game.command("StageAction");
  check("关机", "X");
  for (let i = 0; i < 50; i++) {
    game.command("ArrowDown");
    game.command("ArrowDown", false);
  }
  check("重启", "X");
  expect(game.command("KeyX")).toBe("ignited");
  check("关机", "X");
  expect(game.command("StageAction")).toBe("cutoff");
  check("点火", "X");
});

test.each(["Space", "KeyX"])("三级未点火时指引和按钮同时说明两种点火键，用 %s 点火后只标 X 关机", key => {
  const { game, get, draw } = instruments();
  for (let i = 0; i < 4; i++) game.command("Space");
  draw(game.frame());
  const stage = get("stage-button");
  expect(get("guide-key").textContent).toBe("Space");
  expect(stage.getAttribute("title")).toContain("Space 或 X");
  expect(get("guide-detail").textContent).toContain("Space 或 X");
  expect(game.command(key)).toBe("ignited");
  draw(game.frame());
  expect(stage.getAttribute("title")).toBe("关机（X）");
  expect(get("guide-detail").textContent).not.toContain("Space 或 X");
});

test("操作支腿或末级关机接管自动驾驶，通知只播报最近一次动作", () => {
  vi.useFakeTimers();
  const { shell, get } = screen();
  const game = new FlightGame(config, true, "continuous");
  game.command("Orbit");
  game.command("KeyA");
  const event = game.command("KeyG");
  expect(event).toBe("gearOpened");
  expect(game.session.sim.controls.autopilot).toBe(false);
  shell.report(event!, "三级");
  expect(get("notice").textContent).toMatch(/展开.*起落架|起落架.*展开/);
  const close = game.command("KeyG");
  expect(close).toBe("gearClosed");
  shell.report(close!, "三级");
  expect(get("notice").textContent).toMatch(/收起.*起落架|起落架.*收起/);
  game.command("StageAction");
  game.command("KeyA");
  const cut = game.command("KeyX");
  expect(cut).toBe("cutoff");
  expect(game.session.sim.controls.autopilot).toBe(false);
  shell.report(cut!, "三级");
  expect(get("notice").textContent).toContain("关机");
  expect(get("notice").getAttribute("aria-hidden")).toBe("false");
  vi.advanceTimersByTime(2500);
  expect(get("notice").getAttribute("aria-hidden")).toBe("true");
});

test("低于 3200 米自动放腿，手动收腿持续提示 G，触月锁定控制，返轨恢复", () => {
  const { get } = screen();
  const game = new FlightGame(config, true, "continuous");
  game.command("Orbit");
  const hud = createHud(), frame = game.frame();
  const moon = moonPosition(0, "continuous"), v = moonVelocity(0, "continuous");
  const warning = get("gear-warning"), gear = get("gear-button");
  const show = (h: number, choice?: "open" | "closed") => {
    const state = { ...frame.state, gear: choice, landed: h === 0,
      position: { x: moon.x, y: moon.y + MOON.radius + h }, velocity: v };
    hud({ ...frame, state }, { ...mapOverlay, mapMode: false });
  };
  show(3201, "closed");
  expect(warning.hidden).toBe(true);
  show(3199);
  expect(gear.getAttribute("aria-pressed")).toBe("true");
  expect(get("gear-action").textContent).toBe("收腿");
  expect(gear.getAttribute("aria-label")).toContain("收起");
  expect(warning.hidden).toBe(true);
  for (const height of [3199, 250, 10, .1]) {
    show(height, "closed");
    expect(gear.getAttribute("aria-pressed")).toBe("false");
    expect(get("gear-action").textContent).toBe("放腿");
    expect(gear.getAttribute("aria-label")).toContain("展开");
    expect(warning.hidden).toBe(false);
    expect(warning.textContent).toMatch(/G.*(放腿|展开)/);
  }
  show(.1, "open");
  expect(warning.hidden).toBe(true);
  expect(warning.textContent).toBe("");
  show(.1, "closed");
  show(0, "closed");
  expect(warning.hidden).toBe(true);
  expect(warning.textContent).toBe("");
  const locked = ["key-up", "key-down", "key-left", "key-right", "stage-button", "gear-button",
    "autopilot-button", "time-button", "burn-legend"];
  for (const id of locked) expect(get(id).disabled, id).toBe(true);
  for (const id of ["map-button", "pause-button", "zoom-in", "fit-view"]) expect(get(id).disabled).toBe(false);
  game.command("KeyR");
  hud(game.frame(), { ...mapOverlay, mapMode: false });
  for (const id of locked) expect(get(id).disabled, id).toBe(false);
  expect(get("lunar-data").hidden).toBe(true);
  expect(gear.getAttribute("aria-pressed")).toBe("false");
});

test("飞行中解锁后返回首页立刻可用返回轨道，收起详情且无需刷新", () => {
  const { shell, get, focused } = screen();
  shell.update("flight", false, createControlState());
  expect(get("orbit-button").hidden).toBe(true);
  shell.report("orbit", "三级");
  shell.update("pause", false, createControlState());
  shell.report("restarted", "一级");
  shell.update("title", false, createControlState());
  expect(get("orbit-button").hidden).toBe(false);
  expect(focused()).toBe("enter-button");
  expect(Reflect.get(get("flight-details"),"open")).toBe(false);
  expect(get("notice").textContent).toBe("");
});

test("打开手册或暂停时隔离驾驶台并清除按住反馈", () => {
  const { shell, get } = screen();
  const held = { ...createControlState(), turnRight: true };
  shell.update("flight", false, held);
  expect(get("key-right").classList.toggle).toHaveBeenLastCalledWith("active", true);
  for (const mode of ["pause", "help"] as const) {
    shell.update(mode, false, held);
    expect(get("key-right").classList.toggle).toHaveBeenLastCalledWith("active", false);
    expect(get("control-deck").inert).toBe(true);
    expect(get("flight-panel").inert).toBe(true);
  }
  shell.update("flight", false, createControlState());
  expect(get("control-deck").inert).toBe(false);
  expect(get("flight-panel").inert).toBe(false);
});

test("自动升空穿过最大动压后，读数回落仍保留已达到的进度，重发才回到第一步", () => {
  const { get } = screen();
  const game = new FlightGame(config,false,"continuous");
  const draw = createHud();
  game.command("EnterLaunch");
  game.command("CloseHelp");
  game.command("KeyA");
  const marks = [];
  let previous = "";
  for (let i = 0; i < 1030; i++) {
    game.advance(1/60);
    const phase = game.session.sim.mission.phase;
    if (phase === previous) continue;
    previous = phase;
    draw(game.frame(), { ...mapOverlay,mapMode:false });
    if (phase === "ASCENT") expect(get("phase-name").textContent).not.toBe("最大动压");
    marks.push(get("phase-index").textContent);
  }
  expect(marks).toEqual(["01","02","03","03","04"]);
  game.command("Escape");
  game.command("Restart");
  draw(game.frame(),{ ...mapOverlay,mapMode:false });
  expect(get("phase-index").textContent).toBe("01");
});

test("仪表显示任务时间、质量、马赫数与实际姿态，手飞提示随转向和自动接管撤销", () => {
  const { game, get, draw } = instruments();
  draw(game.frame());
  expect(get("mission-clock").textContent).toBe("00:00:00");
  expect(get("vehicle-mass").textContent).toBe("83 t");
  expect(get("pitch").textContent).toBe("90°");
  expect(get("stage-button").classList.toggle).toHaveBeenLastCalledWith("suggested", true);
  game.command("Space");
  while (game.session.sim.state.altitude < 2500) game.advance(1/60);
  const frame = game.frame();
  draw(frame);
  expect(get("mach").textContent).toMatch(/^1\.\d\d$/);
  expect(get("pitch-target").textContent).toContain("63°");
  expect(get("pitch-target").textContent).toContain("±10°");
  expect(get("key-right").classList.toggle).toHaveBeenLastCalledWith("suggested", true);
  expect(get("stage-button").classList.toggle).toHaveBeenLastCalledWith("suggested", false);
  game.command("KeyA");
  draw(game.frame());
  expect(get("key-right").classList.toggle).toHaveBeenLastCalledWith("suggested", false);
  expect(get("pitch-target").hidden).toBe(true);
  draw({ ...frame, state: { ...frame.state, altitude: 200_000, elapsed: 3604.95, mass: 10_000 } });
  expect(get("mission-clock").textContent).toBe("01:00:04");
  expect(get("vehicle-mass").textContent).toBe("10 t");
  expect(get("air-row").hidden).toBe(true);
  expect(get("eccentricity").textContent).toBe(frame.state.orbit.eccentricity.toFixed(3));
});

test("预估触月与主线撞地分开标识，收油期间不提前告诉玩家已开始滑行", () => {
  const { get } = screen();
  const game = new FlightGame(config,false,"continuous");
  game.command("Lessons");
  game.command("Lesson7");
  for (let i = 0; i < 1092; i++) game.advance(1/60);
  const draw = createHud();
  draw(game.frame(),{ ...mapOverlay, cameraInfo:{ ...cameraInfo, burnContact:{ x:541, y:257 } } });
  expect(get("burn-legend").textContent).toMatch(/再推.*触月/);
  expect(get("burn-contact").hidden).toBe(false);
  expect(get("burn-contact").style.transform).toContain("541px");
  for (let i = 0; i < 108; i++) game.advance(1/60);
  draw(game.frame(),mapOverlay);
  expect(get("guide-title").textContent).toContain("收油");
  expect(get("burn-contact").hidden).toBe(true);
  for (let i = 0; i < 60; i++) game.advance(1/60);
  draw(game.frame(),mapOverlay);
  expect(get("guide-title").textContent).toContain("巡航");
  expect(get("burn-legend").hidden).toBe(true);
});

test("第五课稳定后驾驶台同步讲解末级关机，不再同时建议继续收油", () => {
  const { get } = screen();
  const game = new FlightGame(config, false, "continuous");
  game.command("Lessons");
  game.command("Lesson5");
  for (let i = 0; i < 680; i++) game.advance(1/60);
  const demo = { ...mapOverlay, cameraInfo:{ ...cameraInfo, lessonMode:true } };
  const draw = createHud();
  draw(game.frame(), demo);
  expect(game.lessons!.session.sim.controls.throttleDown).toBe(true);
  expect(get("guide-key").textContent).toBe("");
  expect(get("stage-button").classList.toggle).toHaveBeenLastCalledWith("suggested",false);
  for (let i = 0; i < 60; i++) game.advance(1/60);
  expect(game.frame().state.orbit.stable).toBe(true);
  draw(game.frame(),demo);
  expect(get("guide-detail").textContent).toMatch(/关机.*X/);
  expect(get("key-down").classList.toggle).toHaveBeenLastCalledWith("suggested", false);
  expect(get("guide-key").textContent).toBe("X");
  expect(get("stage-button").classList.toggle).toHaveBeenLastCalledWith("suggested", true);
  draw(game.frame(),mapOverlay);
  expect(get("guide-key").textContent).toBe("↓");
  for (let i = 0; i < 115; i++) game.advance(1/60);
  draw(game.frame(),demo);
  expect(get("guide-key").textContent).toBe("");
  expect(get("stage-button").classList.toggle).toHaveBeenLastCalledWith("suggested", false);
});

test("手飞奔月按当前关机弹道判断关机时机，只在真正预报触月时高亮 X", () => {
  const { get } = screen();
  const game = new FlightGame(config,true,"continuous");
  game.command("Orbit");
  game.command("KeyX");
  const frame = game.frame();
  const draw = createHud();
  const ready = { ...frame, transfer:{ ready:true, seconds:0, deltaV:210 } };
  draw(ready,mapOverlay);
  expect(get("guide-key").textContent).not.toBe("X");
  draw({ ...ready, primary:{ ...frame.primary!, end:"moon-impact" } },mapOverlay);
  expect(get("guide-key").textContent).toBe("X");
  expect(get("stage-button").classList.toggle).toHaveBeenLastCalledWith("suggested",true);
});

test("低空提前分离二级后，阶段和自动爬升指引都按剩余三级显示", () => {
  const { get, draw } = instruments();
  const game = new FlightGame(config, false, "continuous");
  game.command("EnterLaunch");
  game.command("CloseHelp");
  for (let press = 0; press < 4; press++) {
    game.command("Space");
    for (let frame = 0; frame < 11; frame++) game.advance(1/60);
  }
  draw(game.frame());
  expect(get("phase-name").textContent).toBe("二级分离");
  expect(get("guide-title").textContent).toBe("点燃三级");
  game.command("KeyA");
  game.advance(1/60);
  draw(game.frame());
  expect(get("guide-title").textContent).toContain("爬升");
  expect(get("guide-detail").textContent).toContain("2 km");
  for (let i = 0; i < 360 && game.session.sim.state.altitude < 2_000; i++) game.advance(1/60);
  draw(game.frame());
  expect(get("guide-title").textContent).toContain("转弯");
  expect(get("guide-detail").textContent).not.toContain("分离");
});

test("着陆报告标明真实的重发按钮和 R 能恢复的位置", () => {
  const { get, draw, game } = instruments();
  const frame = game.frame();
  for (const phase of ["INSERTION", "FREE_FLIGHT"] as const) {
    draw({ ...frame, phase, state: { ...frame.state, landed: true, currentStage: 2 } });
    const detail = get("guide-detail").textContent;
    expect(detail).toContain(phase === "FREE_FLIGHT" ? "返回轨道" : "检查点");
    expect(detail).toContain("重新发射");
    expect(detail).not.toContain("Esc");
  }
});

test("月面撞击恢复时保留接地瞬间合速度，给出下次制动的目标", () => {
  const { shell, get } = screen();
  const game = new FlightGame(config,true,"continuous");
  game.command("Orbit");
  const sim = game.session.sim;
  const moon = moonPosition(0,"continuous"), v = moonVelocity(0,"continuous");
  sim.state = { ...sim.state, position:{ x:moon.x, y:moon.y+MOON.radius+.05 },
    velocity:{ x:v.x+15, y:v.y-20 }, throttle:0, ignited:false };
  const event = game.advance(1/60);
  expect(event).toBe("recovered");
  expect(sim.state.orbit.stable).toBe(true);
  expect(sim.state.contact).toBeUndefined();
  shell.report(event!, "三级", false,game.session.failedContact);
  expect(get("notice").textContent).toMatch(/25\.00 m\/s.*18 m\/s/);
  game.advance(1/60);
  expect(game.session.failedContact).toBeUndefined();
  shell.dismiss();
});

test("触月时合速仅超限几毫米每秒也要让玩家看见差别", () => {
  const { shell, get } = screen();
  const impact = { descent: 17.734432238485397, drift: 3.099336464759066, tilt: .001424738255718228 };
  shell.report("recovered", "三级", false, impact);
  expect(get("notice").textContent).toContain("18.003 m/s");
  expect(get("notice").textContent).toContain("超过 18 m/s");
  shell.report("recovered", "三级", false, { descent: 18.000002, drift: 0, tilt: 0 });
  expect(get("notice").textContent).toContain("略高于 18 m/s");
  shell.dismiss();
});

test("手飞近月只在制动阶段显示目标角，安全关机后显示预计接地速度", () => {
  const { get, draw } = instruments();
  const game = new FlightGame(config, true, "continuous");
  game.command("Orbit");
  const { sim } = game.session;
  const moon = moonPosition(0,"continuous"), v = moonVelocity(0,"continuous");
  const place = (height: number, descent: number, drift: number) => {
    const position = { x: moon.x, y: moon.y + MOON.radius + height };
    const velocity = { x: v.x + drift, y: v.y - descent };
    sim.state = { ...sim.state, angle: Math.PI/2, position, velocity,
      altitude: Math.hypot(position.x, position.y) - EARTH.radius, orbit: orbitalElements({ position, velocity }) };
    draw(game.frame());
  };
  place(18_500,2110,895);
  expect(get("pitch-target").textContent).toBe("目标 113°");
  expect(get("guide-title").textContent).toMatch(/满推.*15\.\d km/);
  expect(get("guide-detail").textContent).toMatch(/14\.\d 秒/);
  place(180, 900, 0);
  expect(get("guide-title").textContent).toContain("高度");
  expect(get("guide-detail").textContent).toContain("制动");
  place(7,5,3);
  expect(get("pitch-target").hidden).toBe(true);
  expect(get("guide-title").textContent).toContain("预计接地");
  expect(get("guide-key").hidden).toBe(true);
  game.command("KeyX");
  draw(game.frame());
  expect(get("guide-key").textContent).toBe("X");
  expect(get("guide-detail").textContent).toContain("关机");
  game.command("KeyX");
  place(.002, 5, 3);
  expect(get("lunar-height").textContent).toBe("<0.01 m");
});

test("月面进近和接触前的读数分开显示，恢复后清除上次接地数据", () => {
  const { get, draw, game } = instruments();
  const frame = game.frame(), moon = moonPosition(0), v = moonVelocity(0);
  const state = { ...frame.state, altitude: 14_000_000, currentStage: 2,
    position: { x: moon.x, y: moon.y + MOON.radius + 4.23 }, velocity: { x: v.x + .33, y: v.y - 3.13 } };
  draw({ ...frame, state });
  expect(get("lunar-data").hidden).toBe(false);
  expect(get("lunar-height").textContent).toBe("4.23 m");
  expect(get("lunar-descent").textContent).toBe("3.13 m/s");
  expect(get("lunar-drift").textContent).toBe("0.33 m/s");
  draw({ ...frame, state: { ...state, landed: true, velocity: v, contact: { descent: 2.1, drift: -.26, tilt: Math.PI/18 } } });
  expect(get("lunar-title").textContent).toContain("触月前");
  expect(get("lunar-descent").textContent).toBe("2.10 m/s");
  expect(get("lunar-drift").textContent).toBe("-0.26 m/s");
  expect(get("lunar-height").textContent).toBe("10.0°");
  expect(get("guide-detail").textContent).toContain("0 m/s");
  expect(get("guide-title").textContent).toBe("接地速度 2.12 m/s");
  expect(get("game-shell").getAttribute("data-landed")).toBe("true");
  draw(frame);
  expect(get("lunar-data").hidden).toBe(true);
  expect(get("lunar-descent").textContent).toBe("");
  expect(get("game-shell").getAttribute("data-landed")).toBe("false");
});

test("显卡初始化失败时入口提供恢复办法，不会一直停在准备中", async () => {
  const { get } = screen();
  vi.doMock("lucide", async () => ({
    ...await vi.importActual<typeof import("lucide")>("lucide"), createIcons: vi.fn()
  }));
  vi.doMock("../src/render/scene", () => ({
    FlightScene: class { constructor() { throw new Error("WebGL 不可用"); } }
  }));
  try {
    await expect(import("../src/main")).rejects.toThrow("WebGL 不可用");
    expect(get("launch-status").textContent).toContain("WebGL 2");
    expect(get("launch-status").textContent).toContain("刷新");
  } finally {
    vi.doUnmock("lucide");
    vi.doUnmock("../src/render/scene");
  }
});

test("暂停和手册只允许当前菜单获得焦点，返回时恢复键盘操作位置", () => {
  const { shell, get, focused } = screen();
  const update = (mode: Parameters<typeof shell.update>[0]) => shell.update(mode, false, createControlState());
  update("title");
  expect(get("tool-rail").inert).toBe(true);
  update("help");
  expect(focused()).toBe("close-help-button");
  expect(get("map-legend").inert).toBe(true);
  update("flight");
  expect(focused()).toBe("space-canvas");
  get("map-button").focus();
  update("pause");
  expect(focused()).toBe("resume-button");
  expect(get("tool-rail").inert).toBe(true);
  expect(get("pause-menu").inert).toBe(false);
  get("recover-button").focus();
  update("pause");
  expect(focused()).toBe("recover-button");
  update("flight");
  expect(focused()).toBe("map-button");
  expect(get("tool-rail").inert || get("map-legend").inert).toBe(false);
  update("pause");
  shell.report("restarted", "一级");
  update("flight");
  expect(focused()).toBe("space-canvas");
});

test("通知到时退出读屏，重新发射立即撤销上局着陆提示并允许下一次点火播报", () => {
  vi.useFakeTimers();
  const { shell, get } = screen();
  const notice = get("notice");
  shell.report("landed", "");
  expect(notice.textContent).toContain("着陆");
  vi.advanceTimersByTime(6000);
  expect(notice.getAttribute("aria-hidden")).toBe("true");
  shell.report("landed", "");
  shell.report("restarted", "");
  expect(notice.textContent).toBe("");
  expect(vi.getTimerCount()).toBe(0);
  shell.report("ignited", "一级");
  expect(notice.getAttribute("aria-hidden")).toBe("false");
  expect(notice.textContent).toBe("一级点火");
  shell.dismiss();
});
