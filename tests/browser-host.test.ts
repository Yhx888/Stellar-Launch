import { afterEach, expect, test, vi } from "vitest";
import config from "../src/data/rocket.json";
import { FlightGame } from "../src/game/application";
import { mountBrowser } from "../src/platform/browser";
import type { FlightScene } from "../src/render/scene";

// 挂载正式宿主和事件监听器，只替换界面和显卡。复用相同事件源才能发现旧实例残留。
const shellUpdate = vi.hoisted(() => vi.fn());
const buttons = vi.hoisted(() => new Map<string, EventTarget>());
vi.mock("../src/ui/hud", () => ({
  createHud: () => vi.fn(),
  byId(id: string) {
    if (!buttons.has(id)) buttons.set(id, new EventTarget());
    return buttons.get(id);
  }
}));
vi.mock("../src/ui/shell", () => ({
  createShell: () => ({ update: shellUpdate, notify: vi.fn(), dismiss: vi.fn(), report: vi.fn() })
}));

afterEach(() => {
  shellUpdate.mockClear();
  buttons.clear();
  vi.unstubAllGlobals();
});

function page(hostname = "localhost") {
  let sequence = 0;
  const pending = new Map<number, FrameRequestCallback>();
  const win = Object.assign(new EventTarget(), {
    requestAnimationFrame(callback: FrameRequestCallback) {
      pending.set(++sequence, callback);
      return sequence;
    },
    cancelAnimationFrame(id: number) { pending.delete(id); }
  });
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const captured = new Set<number>();
  const classes = new Set<string>();
  const canvas = Object.assign(new EventTarget(), {
    ariaBusy: "true",
    classList: { add(name: string) { classes.add(name); }, remove(name: string) { classes.delete(name); } },
    setPointerCapture(id: number) { captured.add(id); },
    hasPointerCapture: (id: number) => captured.has(id),
    releasePointerCapture(id: number) { captured.delete(id); }
  });
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("location", { hostname });
  const key = (code: string, options = {}) => win.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { code, ...options }));
  const pointer = (type: string, options = {}) => canvas.dispatchEvent(Object.assign(new Event(type, { cancelable: true }),
    { pointerId: 4, pointerType: "mouse", button: 0, buttons: 1, clientX: 410, clientY: 193, ...options }));
  const wheel = (deltaY: number, options = {}) => pointer("wheel", { deltaY, deltaMode: 0, offsetX: 360, offsetY: 111, ...options });
  const click = (id: string) => buttons.get(id)!.dispatchEvent(new Event("click"));
  const hide = (persisted: boolean) => win.dispatchEvent(Object.assign(new Event("pagehide"), { persisted }));
  function flush(now: number) {
    expect(pending.size).toBe(1);
    const [frame] = pending.values();
    pending.clear();
    frame!(now);
  }
  function mount(enter = true) {
    const game = new FlightGame(config, false);
    let submitted = 0;
    const scene = {
      mapMode: false, burnPreview: false, update: vi.fn(), resize: vi.fn(), dispose: vi.fn(), resetFlightVisuals: vi.fn(),
      zoomBy: vi.fn(), panBy: vi.fn(), resetCamera: vi.fn(), cameraMoving: false,
      toggleMapMode() { this.mapMode = !this.mapMode; },
      inspectFrame: vi.fn(() => ({
        frame: ++submitted, loss: false, stale: false, missing: false, centerError: 0, lengthError: 0, pathError: 0.003, mapExtent: 0, geometries: 7
      }))
    };
    const host = mountBrowser(canvas as HTMLCanvasElement, game, scene as unknown as FlightScene, vi.fn());
    if (enter) {
      click("enter-button");
      click("close-help-button");
    }
    const debug = Reflect.get(win, "starLaunchDebug") as {
      measure(active: boolean): void; setManual(active: boolean): void; step(n: number): void;
      stats: { frames: number; maxPathError: number; realTime?: {
        seconds: number; fps: number; p95: number; max: number; longFrames: number;
        work: { max: number; overBudget: number };
        stalls: { gap: number; between?: number; phase: string; priorWork?: number; render: number }[]
      } };
    };
    return { sim: game.session.sim, game, scene, host, debug };
  }
  return { win, doc, canvas, pending, key, click, hide, flush, mount, captured, classes, pointer, wheel };
}

test("待发时缩放沿用帧循环，到达目标或暂停均停止绘制，不推进任务时钟", () => {
  const { mount, key, flush, pending } = page();
  const { scene, sim, host } = mount();
  flush(0);
  scene.cameraMoving = true;
  key("Equal");
  flush(100);
  expect(pending.size).toBe(1);
  flush(125);
  expect(scene.update.mock.lastCall![3]).toBeCloseTo(.025);
  key("Escape");
  flush(145);
  expect(pending.size).toBe(0);
  expect(scene.update.mock.lastCall![3]).toBe(0);
  key("Escape");
  flush(9000);
  expect(scene.update.mock.lastCall![3]).toBe(0);
  scene.cameraMoving = false;
  flush(9025);
  expect(pending.size).toBe(0);
  expect(sim.state.elapsed).toBe(0);
  host.dispose();
});

test("减少动态效果和逐帧模式下，缩放在同帧对准目标", () => {
  const { mount, key, flush, win } = page();
  const preference = { matches: true };
  Object.assign(win, { matchMedia: () => preference });
  const { scene, host, debug } = mount();
  key("Equal");
  flush(100);
  expect(scene.update.mock.lastCall![3]).toBe(Infinity);
  preference.matches = false;
  debug.setManual(true);
  key("Minus");
  expect(scene.update.mock.lastCall![3]).toBe(Infinity);
  host.dispose();
});

test("双视角滚轮使用画布坐标，滚动反向互逆，零增量和系统缩放不重画", () => {
  const { mount, flush, pending, wheel, key } = page();
  const { sim, scene, host, game } = mount();
  game.session.record();
  const before = sim.snapshot();
  flush(0);
  expect(wheel(0)).toBe(true);
  expect(wheel(100, { ctrlKey: true })).toBe(true);
  expect(wheel(-100, { metaKey: true })).toBe(true);
  expect(pending.size).toBe(0);
  expect(wheel(-100)).toBe(false);
  expect(scene.zoomBy).toHaveBeenCalledWith(expect.any(Number), 360, 111);
  const inward = scene.zoomBy.mock.calls[0]![0];
  expect(inward).toBeGreaterThan(1);
  flush(100);
  key("KeyM");
  expect(wheel(100, { offsetX: 0, offsetY: 0 })).toBe(false);
  expect(scene.zoomBy).toHaveBeenLastCalledWith(expect.any(Number), 0, 0);
  expect(inward * scene.zoomBy.mock.calls[1]![0]).toBeCloseTo(1, 8);
  expect(wheel(-3, { deltaMode: 1 })).toBe(false);
  expect(scene.zoomBy.mock.calls[2]![0]).toBeGreaterThan(1);
  expect(pending.size).toBe(1);
  flush(60_000);
  expect(sim.snapshot()).toEqual(before);
  expect(game.session.stop().actions).toEqual([]);
  expect(pending.size).toBe(0);
  host.dispose();
});

test("镜头按钮与主键盘、小键盘等价，双击复位，不截获浏览器快捷键", () => {
  const { mount, click, key, pointer, flush, pending } = page();
  const { scene, sim, host } = mount();
  flush(0);
  for (const code of ["Equal", "Minus", "NumpadAdd", "NumpadSubtract", "KeyF"]) {
    for (const options of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { isComposing: true }]) {
      expect(key(code, options)).toBe(true);
    }
  }
  expect(pending.size).toBe(0);
  click("zoom-in");
  click("zoom-out");
  const [plus, minus] = scene.zoomBy.mock.calls;
  expect(plus![0]).toBeGreaterThan(1);
  expect(plus![0] * minus![0]).toBeCloseTo(1, 8);
  expect(key("Equal", { shiftKey: true })).toBe(false);
  key("Minus");
  key("NumpadAdd");
  key("NumpadSubtract");
  expect(scene.zoomBy.mock.calls).toEqual([plus, minus, plus, minus, plus, minus]);
  click("fit-view");
  key("KeyF");
  pointer("dblclick");
  expect(scene.resetCamera).toHaveBeenCalledTimes(3);
  flush(1000);
  expect(sim.state.elapsed).toBe(0);
  host.dispose();
});

test("逐帧驾驶时调整镜头只做零步重绘，保持飞行时钟、回放与自动驾驶不变", () => {
  const { mount, key, pointer, wheel, pending } = page();
  const { sim, scene, game, debug, host } = mount();
  debug.setManual(true);
  key("KeyA");
  key("KeyM");
  debug.step(6);
  const before = sim.snapshot();
  const visualTime = scene.update.mock.lastCall![1];
  scene.update.mockClear();
  game.session.record();
  wheel(-60);
  key("Minus");
  pointer("pointerdown");
  pointer("pointermove", { clientY: 210 });
  key("KeyF");
  pointer("pointermove", { clientY: 232 });
  expect(scene.update).toHaveBeenCalledTimes(4);
  expect(scene.update.mock.calls.every(call => call[1] === visualTime)).toBe(true);
  expect(debug.stats.frames).toBe(6);
  expect(sim.snapshot()).toEqual(before);
  expect(game.session.stop().actions).toEqual([]);
  expect(pending.size).toBe(0);
  host.dispose();
});

test("只在地图用鼠标左键捕获并按相邻位移拖动，其他指针不抢占，抬起后停止", () => {
  const { mount, key, pointer, captured, classes, flush, pending } = page();
  const { scene, host } = mount();
  pointer("pointerdown");
  pointer("pointermove", { clientX: 500 });
  expect(scene.panBy).not.toHaveBeenCalled();
  expect(captured.size).toBe(0);
  key("KeyM");
  flush(0);
  pointer("pointerdown", { button: 2 });
  pointer("pointerdown", { pointerType: "touch" });
  expect(captured.size).toBe(0);
  pointer("pointerdown");
  expect(captured.has(4)).toBe(true);
  expect(classes.has("dragging")).toBe(true);
  pointer("pointermove");
  pointer("pointerdown", { pointerId: 5 });
  pointer("pointermove", { pointerId: 5, clientX: 562 });
  pointer("pointerup", { pointerId: 5 });
  expect(pending.size).toBe(0);
  pointer("pointermove", { clientX: 412, clientY: 197 });
  pointer("pointermove", { clientX: 410, clientY: 203 });
  pointer("pointerup");
  pointer("pointermove", { clientX: 580 });
  expect(scene.panBy.mock.calls).toEqual([[2, 4], [-2, 6]]);
  expect(captured.size).toBe(0);
  expect(classes.has("dragging")).toBe(false);
  flush(100);
  host.dispose();
});

test("首页、手册、暂停与挂起期间镜头锁定，恢复后旧拖拽不复活", () => {
  const { mount, key, click, pointer, wheel, canvas, captured, doc, hide, win } = page();
  const { scene, host } = mount(false);
  function locked() {
    expect(wheel(-100)).toBe(true);
    expect(key("Equal")).toBe(true);
    click("zoom-in");
    key("KeyF");
    pointer("dblclick");
    pointer("pointerdown");
    pointer("pointermove", { clientX: 600 });
    expect(captured.size).toBe(0);
    expect(scene.panBy).not.toHaveBeenCalled();
    expect(scene.zoomBy).not.toHaveBeenCalled();
    expect(scene.resetCamera).not.toHaveBeenCalled();
  }
  locked();
  click("enter-button");
  locked();
  click("close-help-button");
  key("KeyM");
  pointer("pointerdown");
  key("Escape");
  locked();
  key("Escape");
  pointer("pointerdown");
  click("help-button");
  locked();
  click("close-help-button");
  pointer("pointerdown");
  canvas.dispatchEvent(new Event("webglcontextlost"));
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  hide(true);
  locked();
  canvas.dispatchEvent(new Event("webglcontextrestored"));
  win.dispatchEvent(new Event("pageshow"));
  locked();
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  pointer("pointermove", { clientX: 630 });
  expect(scene.panBy).not.toHaveBeenCalled();
  key("Equal");
  expect(scene.zoomBy).toHaveBeenCalledTimes(1);
  host.dispose();
});

test("失焦、切图、指针取消、恢复和销毁都释放拖拽，重新挂载没有重复监听", () => {
  const { mount, key, click, win, pointer, wheel, captured, classes } = page();
  const first = mount();
  key("KeyM");
  for (const end of [
    () => win.dispatchEvent(new Event("blur")),
    () => { click("map-button"); key("KeyM"); },
    () => pointer("pointercancel"),
    () => { captured.clear(); pointer("lostpointercapture"); },
    () => pointer("pointermove", { buttons: 0, clientX: 500 }),
    () => key("KeyR"),
    () => first.host.dispose()
  ]) {
    pointer("pointerdown");
    expect(captured.has(4)).toBe(true);
    end();
    expect(captured.size).toBe(0);
    expect(classes.has("dragging")).toBe(false);
    pointer("pointermove", { clientX: 550 });
  }
  const second = mount();
  key("KeyM");
  wheel(-100);
  click("zoom-out");
  pointer("pointerdown");
  pointer("pointermove", { clientX: 510 });
  expect(first.scene.panBy).not.toHaveBeenCalled();
  expect(first.scene.zoomBy).not.toHaveBeenCalled();
  expect(second.scene.panBy).toHaveBeenCalledTimes(1);
  expect(second.scene.zoomBy).toHaveBeenCalledTimes(2);
  second.host.dispose();
});

test("画布首次提交首页场景后才展示入口，后台打开时不会提前就绪", () => {
  const { canvas, doc, mount, flush, pending } = page();
  doc.hidden = true;
  const { host, scene } = mount(false);
  expect(pending.size).toBe(0);
  expect(canvas.ariaBusy).toBe("true");
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  scene.update.mockImplementationOnce(() => expect(canvas.ariaBusy).toBe("true"));
  flush(0);
  expect(scene.update).toHaveBeenCalledWith(expect.anything(), 0, true);
  expect(canvas.ariaBusy).toBe("false");
  expect(pending.size).toBe(0);
  host.dispose();
});

test("持键时显卡中断、页面隐藏和缓存重叠，恢复前阻断命令，首帧不追赶", () => {
  const { win, doc, canvas, pending, key, click, hide, flush, mount } = page();
  const { sim, scene, host } = mount();
  click("stage-button");
  key("ArrowRight");
  flush(100);
  flush(120);
  expect(sim.state.altitude).toBeGreaterThan(0);
  expect(sim.controls.turnRight).toBe(true);
  expect(canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }))).toBe(false);
  expect(sim.controls.turnRight).toBe(false);
  const snapshot = sim.snapshot();
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  hide(true);
  canvas.dispatchEvent(new Event("webglcontextrestored"));
  win.dispatchEvent(new Event("pageshow"));
  key("Space");
  click("autopilot-button");
  expect(pending.size).toBe(0);
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  flush(60000);
  expect(sim.snapshot()).toEqual(snapshot);
  flush(60020);
  expect(sim.state.elapsed).toBeGreaterThan(snapshot.state.elapsed);
  expect(scene.dispose).not.toHaveBeenCalled();
  host.dispose();
});

test("退出后重新挂载只响应一次按键和点击，旧实例、诊断对象与帧回调彻底释放", () => {
  const { win, mount, key, click, pending, hide } = page();
  const first = mount();
  expect(win).toHaveProperty("starLaunchDebug");
  hide(false);
  first.host.dispose();
  expect(first.scene.dispose).toHaveBeenCalledTimes(1);
  expect(pending.size).toBe(0);
  expect(win).not.toHaveProperty("starLaunchDebug");
  const second = mount();
  key("Space", { ctrlKey: true });
  key("Space", { isComposing: true });
  expect(second.sim.state.ignited).toBe(false);
  key("Space");
  key("Space", { repeat: true });
  click("map-button");
  expect(first.sim.state.ignited || first.scene.mapMode).toBe(false);
  expect(second.sim.state).toMatchObject({ ignited: true, currentStage: 0 });
  expect(second.scene.mapMode).toBe(true);
  second.host.dispose();
  expect(pending.size).toBe(0);
});

test("同画布直接重新挂载时旧宿主放开鼠标，只有新宿主能调镜头或点火", () => {
  const { mount, key, wheel, pointer, captured, pending } = page();
  const first = mount();
  key("KeyM");
  pointer("pointerdown");
  expect(captured.has(4)).toBe(true);
  const second = mount();
  expect(captured.size).toBe(0);
  expect(pending.size).toBe(1);
  pointer("pointermove", { clientX: 422 });
  wheel(100);
  key("Space");
  expect(first.sim.state.ignited).toBe(false);
  expect(first.scene.panBy).not.toHaveBeenCalled();
  expect(first.scene.zoomBy).not.toHaveBeenCalled();
  expect(first.scene.dispose).toHaveBeenCalledTimes(1);
  expect(second.sim.state.ignited).toBe(true);
  expect(second.scene.zoomBy).toHaveBeenCalledTimes(1);
  first.host.dispose();
  key("KeyF");
  expect(second.scene.resetCamera).toHaveBeenCalledTimes(1);
  second.host.dispose();
  expect(pending.size).toBe(0);
});

test("同一渲染器移交给新宿主时只解绑旧输入，最终退出才释放显卡资源", () => {
  const { canvas, mount, key, click, pending } = page();
  const first = mount();
  const second = mountBrowser(canvas as HTMLCanvasElement, new FlightGame(config, false), first.scene as unknown as FlightScene, vi.fn());
  first.host.dispose();
  expect(first.scene.dispose).not.toHaveBeenCalled();
  click("enter-button");
  click("close-help-button");
  key("Equal");
  expect(first.scene.zoomBy).toHaveBeenCalledTimes(1);
  second.dispose();
  expect(first.scene.dispose).toHaveBeenCalledTimes(1);
  expect(pending.size).toBe(0);
});

test("非本机地址正常挂载游戏且不发布飞行调试接口", () => {
  const { win, mount, key } = page("example.org");
  const { sim, host } = mount();
  key("Space");
  expect(sim.state.ignited).toBe(true);
  expect(win).not.toHaveProperty("starLaunchDebug");
  host.dispose();
});


test("撞地自动恢复时控制面板立即清空方向键，待机期间不再请求帧", () => {
  const { key, flush, mount, pending } = page();
  const { sim, scene, host } = mount();
  key("ArrowDown");
  sim.state = { ...sim.state, altitude: 1, position: { x: 0, y: 6371001 }, velocity: { x: 0, y: -500 } };
  flush(0);
  flush(20);
  expect(scene.resetFlightVisuals).toHaveBeenCalledTimes(1);
  expect(sim.state.elapsed).toBe(0);
  expect(shellUpdate).toHaveBeenLastCalledWith("flight", false, expect.objectContaining({ throttleDown: false }));
  expect(pending.size).toBe(0);
  host.dispose();
});


test("长帧分别保留上一帧工作量、回调空档和本次绘制时间，重测与暂停都切断计时", () => {
  let now = 100;
  vi.stubGlobal("performance", { now: () => now });
  const { mount, key, flush } = page();
  const { debug, scene, host } = mount();
  key("Space");
  flush(100);
  debug.measure(true);
  scene.update.mockImplementationOnce(() => { now += 24; });
  now = 116;
  flush(116);
  now = 174;
  scene.update.mockImplementationOnce(() => { now += 3; });
  flush(174);
  const time = debug.stats.realTime!;
  expect(time.work).toMatchObject({ max: 24, overBudget: 1 });
  expect(time.stalls).toMatchObject([{ gap: 58, priorWork: 24, between: 34, render: 3, phase: "ASCENT" }]);
  key("Escape");
  flush(200);
  key("Escape");
  now = 5000;
  flush(5000);
  now = 5060;
  flush(5060);
  expect(debug.stats.realTime!.stalls[1]?.between).toBeUndefined();
  debug.measure(true);
  for (let i=1; i<=50; i++) flush(now += i === 1 ? 300 : 40);
  expect(debug.stats.realTime!.longFrames).toBe(50);
  expect(debug.stats.realTime!.stalls.length).toBeLessThanOrEqual(16);
  expect(debug.stats.realTime!.stalls[0]?.gap).toBeCloseTo(300);
  expect(debug.stats.realTime!.stalls[0]?.priorWork).toBeUndefined();
  host.dispose();
});

test("实时验收只测有效飞行帧，长帧记录未截断的间隔，暂停与人工步进不混入统计", () => {
  const { mount, key, flush } = page();
  const { debug, scene, host, sim } = mount();
  key("Space");
  flush(100);
  flush(120);
  expect(scene.inspectFrame).not.toHaveBeenCalled();
  debug.measure(true);
  for (let n = 1; n <= 99; n++) flush(120 + n * 10);
  const before = sim.state.elapsed;
  flush(1260);
  expect(sim.state.elapsed - before).toBeCloseTo(0.3, 8);
  key("Escape");
  flush(1300);
  key("Escape");
  flush(90000);
  expect(debug.stats.frames).toBe(100);
  expect(debug.stats.maxPathError).toBe(0.003);
  const stats = debug.stats.realTime!;
  expect(stats.seconds).toBeCloseTo(1.14, 6);
  expect(stats.fps).toBeCloseTo(100 / 1.14, 4);
  expect(stats.p95).toBe(10);
  expect(stats.max).toBeCloseTo(150, 6);
  expect(stats.longFrames).toBe(1);
  debug.measure(false);
  flush(90020);
  expect(debug.stats.frames).toBe(100);
  debug.setManual(true);
  debug.step(5);
  expect(debug.stats.frames).toBe(5);
  expect(debug.stats.realTime).toBeUndefined();
  host.dispose();
});
