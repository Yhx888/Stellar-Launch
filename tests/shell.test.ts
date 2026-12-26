import { afterEach, expect, test, vi } from "vitest";
import { createShell } from "../src/ui/shell";
import { createHud } from "../src/ui/hud";
import { FlightGame } from "../src/game/application";
import config from "../src/data/rocket.json";
import { moonPosition, moonVelocity, MOON } from "../src/simulation/physics";
import { createControlState } from "../src/game/controls";

function screen() {
  const elements = new Map<string, ReturnType<typeof element>>();
  let active: ReturnType<typeof element> | undefined;
  function element(id: string) {
    const attrs = new Map<string, string>();
    return {
      id, hidden: false, inert: false, textContent: "", style: { setProperty: vi.fn(), transform: "" }, classList: { toggle: vi.fn() },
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
  get("game-shell").children = ["launch-gate", "help-menu", "pause-menu", "tool-rail", "map-legend", "notice"].map(get);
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
const mapOverlay = { mapMode: true, cameraInfo, encounterMarker: undefined, extensionMarker: undefined, mapMarker: () => undefined };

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
  expect(get("view-status").textContent).toContain("125%");
  for (const id of ["survey", "map-grid", "map-scale", "velocity-vector", "ship-bearing"]) expect(get(id).hidden).toBe(true);
  for (const id of ["ship-label", "earth-label", "arrival-label"]) expect(get(id).textContent).toBe("");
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
  expect(get("orbit-row").hidden).toBe(false);
  expect(get("eccentricity").textContent).toBe(frame.state.orbit.eccentricity.toFixed(3));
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
