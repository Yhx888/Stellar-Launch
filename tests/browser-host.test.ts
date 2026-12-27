import { afterEach, expect, test, vi } from "vitest";
import config from "../src/data/rocket.json";
import { FlightGame } from "../src/game/application";
import { mountBrowser } from "../src/platform/browser";
import type { FlightScene } from "../src/render/scene";
import { byId } from "../src/ui/hud";

// 挂载正式宿主和事件监听器，只替换界面和显卡。复用相同事件源才能发现旧实例残留。
const shellUpdate = vi.hoisted(() => vi.fn());
const report = vi.hoisted(() => vi.fn());
const buttons = vi.hoisted(() => new Map<string, EventTarget>());
const buttonCapture = vi.hoisted(() => new Map<number, string>());
vi.mock("../src/ui/hud", () => ({
  createHud: () => vi.fn(),
  byId(id: string) {
    if (!buttons.has(id)) buttons.set(id, Object.assign(new EventTarget(), {
      setPointerCapture(pointer: number) { buttonCapture.set(pointer, id); },
      hasPointerCapture(pointer: number) { return buttonCapture.get(pointer) === id; },
      releasePointerCapture(pointer: number) { buttonCapture.delete(pointer); }
    }));
    return buttons.get(id);
  }
}));
vi.mock("../src/ui/shell", () => ({
  createShell: () => ({ update: shellUpdate, notify: vi.fn(), dismiss: vi.fn(), report, showLesson: vi.fn() })
}));

afterEach(() => {
  shellUpdate.mockClear();
  report.mockClear();
  buttons.clear();
  buttonCapture.clear();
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
  const doc = Object.assign(new EventTarget(), { hidden: false, activeElement: null as HTMLElement | null });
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
  const key = (code: string, options = {}) => {
    const event = Object.assign(new Event("keydown", { cancelable: true }), { code, ...options });
    if (doc.activeElement) Object.defineProperty(event, "target", { value: doc.activeElement });
    return win.dispatchEvent(event);
  };
  function mouseClick(id: string, icon = false) {
    const button = byId(id);
    // 内存 EventTarget 没有冒泡。传播路径在点击时确定，按钮回调移焦后仍指向原按钮或图标。
    const path = [...(icon ? [new EventTarget()] : []),button,doc,win];
    const event = Object.assign(new Event("click", { bubbles: true, cancelable: true, composed: true }),
      { detail: 1, composedPath: () => path });
    Object.defineProperty(event, "target", { value: path[0] });
    for (const node of path) node.dispatchEvent(event);
  }
  function focus(id: string, mouse = false) {
    doc.activeElement = Object.assign(byId(id), { tagName: id === "summary" ? "SUMMARY" : "BUTTON" });
    win.dispatchEvent(new Event("focusin"));
    if (mouse) mouseClick(id);
  }
  const release = (code: string) => win.dispatchEvent(Object.assign(new Event("keyup"), { code }));
  const control = (id: string, type: string, options = {}) => byId(id).dispatchEvent(Object.assign(
    new Event(type, { cancelable: true }), { pointerType: "mouse", pointerId: 7, button: 0, buttons: 1, ...options }));
  const pointer = (type: string, options = {}) => canvas.dispatchEvent(Object.assign(new Event(type, { cancelable: true }),
    { pointerId: 4, pointerType: "mouse", button: 0, buttons: 1, clientX: 410, clientY: 193, ...options }));
  const wheel = (deltaY: number, options = {}) => pointer("wheel", { deltaY, deltaMode: 0, offsetX: 360, offsetY: 111, ...options });
  const click = (id: string) => byId(id).dispatchEvent(new Event("click"));
  const hide = (persisted: boolean) => win.dispatchEvent(Object.assign(new Event("pagehide"), { persisted }));
  function flush(now: number) {
    expect(pending.size).toBe(1);
    const [frame] = pending.values();
    pending.clear();
    frame!(now);
  }
  function mount(enter = true, game = new FlightGame(config, false)) {
    let submitted = 0;
    const scene = {
      mapMode: false, burnPreview: false, update: vi.fn(), resize: vi.fn(), dispose: vi.fn(), resetFlightVisuals: vi.fn(),
      zoomBy: vi.fn(), panBy: vi.fn(), resetCamera: vi.fn(), frameBody: vi.fn(), cameraMoving: false,
      toggleMapMode() { this.mapMode = !this.mapMode; },
      toggleBurnPreview() { this.burnPreview = !this.burnPreview; },
      inspectFrame: vi.fn(() => ({
        frame: ++submitted, loss: false, stale: false, missing: false, centerError: 0, lengthError: 0, pathError: 0.003, mapExtent: 0, geometries: 7
      }))
    };
    const saveOrbit = vi.fn();
    const host = mountBrowser(canvas as HTMLCanvasElement, game, scene as unknown as FlightScene, saveOrbit);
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
    return { sim: game.session.sim, game, scene, host, debug, saveOrbit };
  }
  return { win, doc, canvas, pending, key, release, click, mouseClick, control, hide, flush, mount, captured, classes, pointer, wheel, focus };
}

test("低空救援太迟时自动驾驶会自行点火，恢复通知不能再要求玩家按空格", () => {
  const { mount, key, release } = page();
  const { sim, debug, host } = mount(true, new FlightGame(config, false, "continuous"));
  debug.setManual(true);
  key("Space");
  key("ArrowRight");
  debug.step(1260);
  release("ArrowRight");
  key("KeyA");
  debug.step(125);
  expect(sim.controls.autopilot).toBe(true);
  expect(sim.state.ignited).toBe(true);
  expect(sim.state.elapsed).toBeLessThan(2);
  const recovery = report.mock.calls.find(([event]) => event === "recovered");
  expect(recovery).toBeDefined();
  expect(recovery![2], "自动点火时不能提示手动点火").toBe(false);
  host.dispose();
});

test("空格优先激活键盘聚焦的入口、手册、暂停与课堂按钮", () => {
  const { mount, key, focus, click } = page();
  const { game, sim, host } = mount(false, new FlightGame(config, false, "continuous"));
  const activate = (id: string) => {
    focus(id);
    expect(key("Space"), id).toBe(true);
    click(id);
  };
  activate("lessons-button");
  activate("lesson-5");
  expect(game.lessons?.index).toBe(4);
  activate("lesson-home");
  activate("enter-button");
  expect(game.screen).toBe("help");
  activate("close-help-button");
  expect(game.screen).toBe("flight");
  activate("pause-button");
  expect(game.screen).toBe("pause");
  activate("resume-button");
  expect(game.screen).toBe("flight");
  expect(sim.state.ignited).toBe(false);
  host.dispose();
});

test.each([true, false])("切换视角不切断键盘转向或插入松键记录，鼠标同时按住 %s", withMouse => {
  const { mount, key, release, control } = page();
  const { game, sim, host } = mount();
  game.session.record();
  key("ArrowRight");
  if (withMouse) control("key-right", "pointerdown");
  key("KeyM");
  expect(buttonCapture.size).toBe(0);
  control("key-right", "lostpointercapture");
  key("ArrowRight", { repeat: true });
  expect(sim.controls.turnRight).toBe(true);
  key("KeyM");
  release("ArrowRight");
  expect(sim.controls.turnRight).toBe(false);
  expect(game.session.stop().actions).toEqual([
    { code: "ArrowRight", pressed: true }, { code: "ArrowRight", pressed: false }
  ]);
  host.dispose();
});

test.each(["pause", "help", "lessons"])("两次绘制间已暂停并恢复时不补算经过的时间，%s", screen => {
  const { mount, key, click, flush } = page();
  const { game, host } = mount(false, new FlightGame(config, true, "continuous"));
  const lesson = screen === "lessons";
  click(lesson ? "lessons-button" : "orbit-button");
  if (!lesson) for (let i = 0; i < 4; i++) key("KeyT");
  flush(0);
  flush(20);
  const clock = () => game.lessons?.seconds ?? game.session.sim.state.elapsed;
  const before = clock();
  if (screen === "help") { click("help-button"); click("close-help-button"); }
  else { key(lesson ? "Space" : "Escape"); key(lesson ? "Space" : "Escape"); }
  flush(25_000);
  expect(clock()).toBe(before);
  flush(25_050);
  expect(clock()).toBeCloseTo(before + (lesson ? .05 : 3.2), 8);
  host.dispose();
});

test.each(["KeyX", "hold", "tap"])("只在稳定轨道关机检查点更新存档，滑行扰动、镜头和恢复不重复写入，%s", method => {
  const { mount, key, release, click, flush } = page();
  const { sim, host, saveOrbit } = mount(false, new FlightGame(config, true, "continuous"));
  click("orbit-button");
  flush(0);
  key("KeyX");
  for (let i = 1; i <= 10; i++) flush(i * 100);
  expect(saveOrbit).not.toHaveBeenCalled();
  if (method === "KeyX") key("KeyX");
  else if (method === "hold") {
    key("ArrowDown");
    for (let i = 11; i <= 23; i++) flush(i * 100);
    release("ArrowDown");
  } else {
    for (let i = 0; i < 50; i++) { key("ArrowDown"); release("ArrowDown"); }
  }
  const saved = sim.mission.snapshot().checkpoint;
  expect(saved.orbit.stable).toBe(true);
  expect(saved.orbit.apoapsis).toBeGreaterThan(700_000);
  expect(saveOrbit).toHaveBeenCalledWith(saved.orbit.apoapsis);
  for (let i = 24; i < 34; i++) flush(i * 100);
  expect(sim.state.orbit.apoapsis).not.toBe(saved.orbit.apoapsis);
  key("KeyM");
  key("KeyR");
  expect(saveOrbit).toHaveBeenCalledTimes(1);
  host.dispose();
});

test("鼠标点击后空格继续操纵，键盘重新聚焦的按钮和详细遥测不触发点火或分级", () => {
  const { mount, key, focus, click, win } = page();
  const { sim, scene, host } = mount();
  focus("summary");
  expect(key("Space")).toBe(true);
  expect(sim.state.ignited).toBe(false);
  focus("zoom-in", true);
  expect(scene.zoomBy).toHaveBeenCalledTimes(1);
  expect(key("Space")).toBe(false);
  expect(sim.state.ignited).toBe(true);
  focus("key-up");
  expect(key("Space")).toBe(true);
  click("key-up");
  expect(sim.state.currentStage).toBe(0);
  focus("zoom-in");
  expect(key("Space")).toBe(true);
  expect(sim.state.currentStage).toBe(0);
  focus("zoom-out", true);
  win.dispatchEvent(new Event("blur"));
  expect(key("Space")).toBe(true);
  expect(sim.state.currentStage).toBe(0);
  host.dispose();
});

test.each(["zoom-in","summary"])("鼠标点继续时恢复的键盘焦点 %s 仍能接收空格，不误点火", id => {
  const { mount, key, focus, mouseClick, doc } = page();
  const { game, sim, host } = mount();
  focus(id);
  key("Escape");
  focus("resume-button");
  shellUpdate.mockImplementationOnce(() => focus(id));
  mouseClick("resume-button",true);
  expect(game.screen).toBe("flight");
  expect(doc.activeElement).toBe(byId(id));
  expect(key("Space")).toBe(true);
  expect(sim.state.ignited).toBe(false);
  host.dispose();
});

test.each(["键盘","鼠标","鼠标点图标"])("倒 T 按钮按下阻止移焦后保留原来的空格用途，先用%s聚焦放大", source => {
  const { mount, key, focus, mouseClick, control, doc } = page();
  const { sim, scene, host } = mount();
  key("Space");
  focus("zoom-in");
  const mouse = source !== "键盘";
  if (mouse) mouseClick("zoom-in",source === "鼠标点图标");
  expect(scene.zoomBy).toHaveBeenCalledTimes(mouse ? 1 : 0);
  expect(control("key-right","pointerdown")).toBe(false);
  control("key-right","pointerup",{ buttons:0 });
  mouseClick("key-right");
  expect(doc.activeElement).toBe(byId("zoom-in"));
  expect(key("Space")).toBe(!mouse);
  expect(sim.state.currentStage).toBe(mouse ? 1 : 0);
  host.dispose();
});

test.each([true,false])("按住转向后切到自动，另一来源的同向按键仍立即接管，先用键盘 %s", keyboard => {
  const { mount, key, control, release, click, flush } = page();
  const { sim, host } = mount(false, new FlightGame(config, true, "continuous"));
  click("orbit-button");
  const mouse = () => control("key-right", "pointerdown");
  if (keyboard) key("ArrowRight"); else mouse();
  key("KeyA");
  flush(0);
  flush(20);
  expect(sim.controls).toMatchObject({ autopilot: true, turnRight: false });
  expect(buttonCapture.size).toBe(0);
  expect(sim.effectiveTimeScale).toBe(64);
  if (keyboard) key("ArrowRight", { repeat: true });
  expect(sim.controls.autopilot).toBe(true);
  const angle = sim.state.angle;
  if (keyboard) mouse(); else key("ArrowRight");
  expect(sim.controls).toMatchObject({ autopilot: false, turnRight: true });
  expect(sim.effectiveTimeScale).toBe(1);
  expect(sim.state.angle).toBeCloseTo(angle - .018);
  if (keyboard) release("ArrowRight"); else control("key-right", "pointerup");
  expect(sim.controls.turnRight).toBe(true);
  key("Escape");
  expect(sim.controls.turnRight).toBe(false);
  expect(buttonCapture.size).toBe(0);
  host.dispose();
});

test("从首页选择课堂，左右键换课、空格暂停、重播和离开都不影响真正驾驶", () => {
  const { mount, click, key, control, flush, pending } = page();
  const { game, scene, sim, host } = mount(false, new FlightGame(config,false,"continuous"));
  click("lessons-button");
  expect(game.screen).toBe("lessons");
  flush(0);
  click("lesson-4");
  expect(game.lessons?.index).toBe(3);
  key("ArrowRight");
  expect(game.lessons?.index).toBe(4);
  expect(scene.mapMode && scene.burnPreview).toBe(true);
  flush(100);
  key("Space");
  flush(200);
  expect(pending.size).toBe(0);
  const elapsed = game.frame().state.elapsed;
  control("key-up", "pointerdown");
  key("KeyA");
  expect(sim.state.elapsed).toBe(0);
  expect(game.frame().state.elapsed).toBe(elapsed);
  click("lesson-replay");
  flush(300);
  expect(game.frame().state.elapsed).toBeLessThan(elapsed);
  key("ArrowLeft");
  expect(scene.mapMode || scene.burnPreview).toBe(false);
  key("Escape");
  expect(game.screen).toBe("title");
  expect(game.running).toBe(false);
  click("lessons-button");
  click("lesson-next");
  expect(game.lessons?.index).toBe(1);
  click("lesson-practice");
  expect(game.screen).toBe("flight");
  expect(sim.state.currentStage).toBe(0);
  expect(scene.resetFlightVisuals).toHaveBeenCalled();
  key("Space");
  expect(sim.state.ignited).toBe(true);
  host.dispose();
});

test("鼠标按下立即接管并微调，长按持续收油，松开后的原生点击不重复拨动", () => {
  const { mount, key, control, flush } = page();
  const { sim, game, host } = mount();
  key("Space");
  key("KeyA");
  game.session.record();
  control("key-down", "pointerdown");
  expect(buttonCapture.get(7)).toBe("key-down");
  expect(sim.state.throttle).toBeCloseTo(.98);
  expect(sim.controls).toMatchObject({ autopilot: false, throttleDown: true });
  flush(0);
  flush(100);
  const held = sim.state.throttle;
  expect(held).toBeLessThan(.98);
  control("key-down", "pointerup", { pointerId: 9 });
  expect(sim.controls.throttleDown).toBe(true);
  control("key-down", "pointerup");
  control("key-down", "click", { detail: 1 });
  expect(buttonCapture.size).toBe(0);
  expect(sim.controls.throttleDown).toBe(false);
  flush(200);
  expect(sim.state.throttle).toBeCloseTo(held);
  expect(game.session.stop().actions.filter(a => "code" in a)).toEqual([
    { code: "ArrowDown", pressed: true }, { code: "ArrowDown", pressed: false }
  ]);
  host.dispose();
});

test("四向按钮的键盘或读屏点击只短拨一次，忽略右键与修饰键拖动", () => {
  const { mount, click, control } = page();
  const { sim, host } = mount();
  const angle = sim.state.angle;
  for (const options of [{ button: 2 }, { ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
    control("key-left", "pointerdown", options);
  }
  expect(buttonCapture.size).toBe(0);
  expect(sim.state.angle).toBe(angle);
  click("key-left");
  expect(sim.state.angle).toBeCloseTo(angle + .018);
  control("key-right", "click", { detail: 0 });
  expect(sim.state.angle).toBeCloseTo(angle);
  click("key-up");
  expect(sim.state.throttle).toBeCloseTo(.02);
  click("key-down");
  expect(sim.state.throttle).toBe(0);
  expect(Object.values(sim.controls).some(Boolean)).toBe(false);
  host.dispose();
});

test.each([true, false])("同向键盘和鼠标的重叠操作只按下一次，最后松开的来源才结束操纵，键盘先按 %s", firstKey => {
  const { mount, control, key, release, click } = page();
  const { game, sim, host } = mount();
  game.session.record();
  const pressMouse = () => control("key-right", "pointerdown");
  const liftMouse = () => control("key-right", "pointerup");
  if (firstKey) { key("ArrowRight"); pressMouse(); }
  else { pressMouse(); key("ArrowRight"); }
  key("ArrowRight", { repeat: true });
  click("key-right");
  if (firstKey) release("ArrowRight");
  else liftMouse();
  expect(sim.controls.turnRight).toBe(true);
  if (firstKey) liftMouse();
  else release("ArrowRight");
  expect(sim.controls.turnRight).toBe(false);
  expect(game.session.stop().actions).toEqual([
    { code: "ArrowRight", pressed: true }, { code: "ArrowRight", pressed: false }
  ]);
  host.dispose();
});

test("指针取消、失焦、切换视角、暂停、查看手册、恢复与销毁后不残留按住状态", () => {
  const { mount, win, key, click, control, release, pending } = page();
  const { sim, host } = mount();
  for (const cancel of [
    () => control("key-left", "pointercancel"),
    () => { buttonCapture.clear(); control("key-left", "lostpointercapture"); },
    () => control("key-left", "pointermove", { buttons: 0 }),
    () => win.dispatchEvent(new Event("blur")),
    () => key("KeyM"),
    () => { key("Escape"); key("Escape"); },
    () => { click("help-button"); click("close-help-button"); },
    () => key("KeyR"),
    () => host.dispose()
  ]) {
    control("key-left", "pointerdown");
    expect(sim.controls.turnLeft).toBe(true);
    cancel();
    expect(sim.controls.turnLeft).toBe(false);
    expect(buttonCapture.size).toBe(0);
    release("ArrowLeft");
  }
  expect(pending.size).toBe(0);
});

test("控制台按键在菜单、页面隐藏和显卡挂起期间都不能触发，恢复后允许重新操作", () => {
  const { mount, doc, canvas, key, control, click } = page();
  const { game, sim, host } = mount(false);
  const blocked = () => {
    const before = sim.snapshot();
    control("key-right", "pointerdown");
    click("key-up");
    click("gear-button");
    click("stage-button");
    key("KeyG");
    key("KeyX");
    expect(buttonCapture.size).toBe(0);
    expect(sim.snapshot()).toEqual(before);
  };
  blocked();
  click("enter-button");
  blocked();
  click("close-help-button");
  key("Escape");
  blocked();
  key("Escape");
  control("key-right", "pointerdown");
  canvas.dispatchEvent(new Event("webglcontextlost"));
  expect(sim.controls.turnRight).toBe(false);
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  blocked();
  canvas.dispatchEvent(new Event("webglcontextrestored"));
  blocked();
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  game.session.record();
  control("key-right", "pointerup");
  control("key-right", "click", { detail: 1 });
  expect(game.session.stop().actions).toHaveLength(0);
  control("key-right", "pointerdown");
  expect(sim.controls.turnRight).toBe(true);
  host.dispose();
  expect(buttonCapture.size).toBe(0);
});

test("点火按钮提交级段操作，空格保留原指令，G 与支腿按钮一致，X 单独控制末级发动机", () => {
  const { mount, key, click } = page();
  const { game, host } = mount();
  const calls = vi.spyOn(game, "command");
  click("stage-button");
  key("Space");
  click("gear-button");
  for (const code of ["KeyG", "KeyX"]) {
    expect(key(code, { ctrlKey: true })).toBe(true);
    key(code, { repeat: true });
    expect(key(code)).toBe(false);
  }
  expect(calls.mock.calls.map(([code]) => code)).toEqual(["StageAction", "Space", "KeyG", "KeyG", "KeyX"]);
  host.dispose();
});

test("连续引力模式下鼠标接管恢复一倍，末级按钮与 G、X 都能双向切换", () => {
  const { mount, key, click, control } = page();
  const { host, sim } = mount(false, new FlightGame(config, true, "continuous"));
  click("orbit-button");
  for (let i = 0; i < 4; i++) key("KeyT");
  expect(sim.effectiveTimeScale).toBe(64);
  control("key-up", "pointerdown");
  expect(sim.effectiveTimeScale).toBe(1);
  control("key-up", "pointerup");
  click("gear-button");
  expect(sim.state.gear).toBe("open");
  key("KeyG");
  expect(sim.state.gear).toBe("closed");
  click("stage-button");
  expect(sim.state.ignited).toBe(true);
  key("Space");
  expect(sim.state.ignited).toBe(true);
  key("KeyX");
  expect(sim.state).toMatchObject({ ignited: false, throttle: 0 });
  click("stage-button");
  expect(sim.state).toMatchObject({ ignited: true, throttle: 1 });
  click("stage-button");
  expect(sim.state).toMatchObject({ ignited: false, throttle: 0 });
  key("KeyX");
  expect(sim.state).toMatchObject({ ignited: true, currentStage: 2 });
  host.dispose();
});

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

test("B 或天体按钮只在火箭视角拉远，不打断驾驶或改变真实倍率", () => {
  const { mount,key,click } = page();
  const { scene,sim,host } = mount(true,new FlightGame(config,false,"continuous"));
  key("KeyA");
  key("KeyB");
  click("body-view");
  expect(scene.frameBody).toHaveBeenCalledTimes(2);
  expect(sim.controls.autopilot).toBe(true);
  expect(sim.effectiveTimeScale).toBe(3);
  key("KeyM");
  key("KeyB");
  key("KeyM");
  key("Escape");
  click("body-view");
  expect(scene.frameBody).toHaveBeenCalledTimes(2);
  host.dispose();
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
