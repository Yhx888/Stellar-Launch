import type { FlightGame, GameEvent } from "../game/application";
import type { FlightScene } from "../render/scene";
import { byId, createHud } from "../ui/hud";
import { createShell } from "../ui/shell";
import { attachDiagnostics } from "./diagnostics";
import { FrameLoop } from "./frameLoop";

const buttons = {
  "enter-button": "EnterLaunch", "orbit-button": "Orbit", "stage-button": "StageAction", "gear-button": "KeyG",
  "autopilot-button": "KeyA", "time-button": "KeyT", "pause-button": "Escape",
  "map-button": "KeyM", "burn-legend": "Burn", "help-button": "Help",
  "close-help-button": "CloseHelp", "resume-button": "Resume",
  "recover-button": "Recover", "restart-button": "Restart",
  "home-button": "Home", "land-home": "Home", "land-recover": "KeyR", "land-restart": "Restart",
  "lessons-button": "Lessons", "lesson-play": "PlayLesson", "lesson-replay": "ReplayLesson",
  "lesson-next": "NextLesson", "lesson-home": "Escape", "lesson-practice": "Practice"
};
const directionButtons = {
  "key-left": "ArrowLeft", "key-right": "ArrowRight", "key-up": "ArrowUp", "key-down": "ArrowDown"
};
type Direction = { button: HTMLButtonElement; keyboard: boolean; pointer?: number };
const ZOOM_STEP = 1.25;
const canvasHosts = new WeakMap<HTMLCanvasElement, (replacement: FlightScene) => void>();

export function mountBrowser(
  canvas: HTMLCanvasElement, game: FlightGame, scene: FlightScene,
  saveOrbit: (apoapsis: number) => void
) {
  canvasHosts.get(canvas)?.(scene);
  const listeners = new AbortController();
  const { signal } = listeners;
  const hud = createHud();
  const shell = createShell(game.orbitUnlocked);
  const sim = game.session.sim;
  let savedApoapsis = sim.mission.stableCheckpointApoapsis;
  let visualTime = 0;
  let firstFrame = true;
  let inspect: ReturnType<typeof attachDiagnostics> | undefined;
  let drag: { id: number; x: number; y: number } | undefined;
  let mouseFocus: Element | null = null;
  const directions = new Map<string, Direction>();

  function releasePointer(input: Direction): void {
    const { button, pointer } = input;
    input.pointer = undefined;
    if (pointer !== undefined && button.hasPointerCapture(pointer)) button.releasePointerCapture(pointer);
  }

  // 暂停、失焦和恢复已经释放操纵。切图只取消鼠标捕获，键盘仍由真实松键事件结束。
  function clearDirections(mode: "reset" | "release" | "pointer" = "reset"): void {
    for (const [code, input] of directions) {
      if (input.pointer === undefined && !input.keyboard) continue;
      releasePointer(input);
      if (mode === "pointer" && input.keyboard) continue;
      input.keyboard = false;
      if (mode !== "reset") game.command(code, false);
    }
  }

  function stopDrag(): void {
    if (!drag) return;
    const { id } = drag;
    drag = undefined;
    canvas.classList.remove("dragging");
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
  }

  function handle(event?: GameEvent): void {
    const checkpoint = sim.mission.stableCheckpointApoapsis;
    if (event === "orbit") saveOrbit(sim.state.orbit.apoapsis);
    else if (event !== "enteredOrbit" && checkpoint !== undefined && checkpoint !== savedApoapsis && sim.mission.freeFlight) {
      saveOrbit(checkpoint);
    }
    savedApoapsis = checkpoint;
    if (!event) return;
    // 自动接管后撤销此前的长按，另一输入来源再按同方向时才会被识别为新操纵。
    if (event === "landed" || event === "automatic") clearDirections("release");
    if (event === "recovered" || event === "landed") shell.update(game.screen, game.mapMode, sim.controls);
    if (["restored", "recovered", "restarted", "enteredOrbit"].includes(event)) {
      clearDirections();
      stopDrag();
      scene.resetFlightVisuals();
    }
    const manualLaunch = sim.mission.phase === "READY" && !sim.controls.autopilot;
    shell.report(event, sim.config.stages[sim.state.currentStage]!.name, manualLaunch, game.session.failedContact);
  }

  function syncView() {
    if (scene.mapMode !== game.mapMode) {
      clearDirections("pointer");
      scene.toggleMapMode();
    }
    if (scene.burnPreview !== game.burnPreview) scene.toggleBurnPreview();
  }

  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const loop: FrameLoop = new FrameLoop(window, delta => {
    const before = sim.state.elapsed;
    const advancing = delta > 0 && game.running && !game.lessons;
    const meter = inspect?.begin(advancing);
    handle(game.advance(delta));
    meter?.afterPhysics();
    if (game.lessons) syncView();
    const frame = game.frame();
    meter?.afterPrediction();
    if (game.running) visualTime += Math.min(delta, 0.1);
    const cameraActive = game.screen === "flight" && !sim.paused;
    const cameraDelta = !cameraActive ? 0 : loop.stepping || reducedMotion?.matches ? Infinity : delta;
    if (game.screen === "title") scene.update(frame, visualTime, true);
    else scene.update(frame, visualTime, false, cameraDelta);
    meter?.afterRender();
    hud(frame, scene);
    if (game.lessons) shell.showLesson(game.lessons);
    if (firstFrame) {
      canvas.ariaBusy = "false";
      firstFrame = false;
    }
    if (advancing) inspect?.finish(delta, before, frame);
    return game.running || (cameraActive && scene.cameraMoving);
  });

  const cameraEnabled = () => !loop.blocked && game.screen === "flight" && !sim.paused;
  const flightEnabled = () => cameraEnabled() && !sim.state.landed;

  function command(code: string, pressed = true): void {
    if (loop.blocked && code !== "Blur") return;
    if ((code === "StageAction" || code === "KeyG" || code === "KeyX") && !flightEnabled()) return;
    const previousLesson = game.lessons;
    handle(game.command(code, pressed));
    if (previousLesson !== game.lessons) {
      scene.lessonMode = !!game.lessons;
      scene.resetFlightVisuals();
      visualTime = 0;
    }
    if (code === "Blur") mouseFocus = null;
    if (sim.paused || game.lessons?.paused) loop.resetTime();
    if (code === "Blur" || game.screen !== "flight") clearDirections();
    if (code === "Blur" || game.screen !== "flight" || !game.mapMode) stopDrag();
    syncView();
    shell.update(game.screen, game.mapMode, sim.controls);
    loop.invalidate();
  }

  for (const [id, code] of Object.entries(buttons)) {
    byId(id).addEventListener("click", () => command(code), { signal });
  }

  for (let i = 1; i <= 8; i++) {
    byId("lesson-" + i).addEventListener("click", () => command("Lesson" + i), { signal });
  }

  for (const [id, code] of Object.entries(directionButtons)) {
    const button = byId<HTMLButtonElement>(id);
    const input: Direction = { button, keyboard: false };
    directions.set(code, input);
    button.addEventListener("pointerdown", event => {
      if (!flightEnabled() || button.disabled || input.pointer !== undefined || event.button !== 0
        || event.pointerType !== "mouse" || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      button.setPointerCapture(event.pointerId);
      input.pointer = event.pointerId;
      if (!input.keyboard) command(code);
    }, { signal });
    const end = (event: PointerEvent) => {
      if (event.pointerId !== input.pointer) return;
      releasePointer(input);
      if (!input.keyboard) command(code, false);
    };
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
      button.addEventListener(type, end, { signal });
    }
    button.addEventListener("pointermove", event => {
      if (!(event.buttons & 1)) end(event);
    }, { signal });
    // 鼠标在按下时已经微调；键盘或读屏直接激活按钮时才需要合成一次短拨。
    button.addEventListener("click", event => {
      if (event.detail > 0 || !flightEnabled() || button.disabled || input.keyboard || input.pointer !== undefined) return;
      command(code);
      command(code, false);
    }, { signal });
  }

  // 待发和着陆时也允许调整镜头。镜头指令不进入飞行记录，也不启动额外的帧循环。
  const cameraKeys = new Map<string, () => void>();
  function cameraButton(id: string, keys: string[], action: () => void) {
    const apply = () => {
      if (!cameraEnabled()) return;
      action();
      loop.invalidate();
    };
    byId(id).addEventListener("click", apply, { signal });
    for (const key of keys) cameraKeys.set(key, apply);
    return apply;
  }
  cameraButton("zoom-in", ["Equal", "NumpadAdd"], () => scene.zoomBy(ZOOM_STEP));
  cameraButton("zoom-out", ["Minus", "NumpadSubtract"], () => scene.zoomBy(1 / ZOOM_STEP));
  cameraButton("body-view", ["KeyB"], () => {
    if (!game.mapMode) scene.frameBody();
  });
  const fit = cameraButton("fit-view", ["KeyF"], () => {
    stopDrag();
    scene.resetCamera();
  });
  canvas.addEventListener("dblclick", event => {
    if (event.button === 0 && !event.ctrlKey && !event.metaKey) fit();
  }, { signal });
  canvas.addEventListener("wheel", event => {
    if (!cameraEnabled() || event.ctrlKey || event.metaKey || !Number.isFinite(event.deltaY) || !event.deltaY) return;
    event.preventDefault();
    // 不同设备按像素、行或页发送滚动量，保留触控板小步并限制单次大跳。
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 300 : 1;
    const steps = Math.max(-3, Math.min(3, -event.deltaY * unit / 100));
    scene.zoomBy(ZOOM_STEP ** steps, event.offsetX, event.offsetY);
    loop.invalidate();
  }, { signal, passive: false });
  canvas.addEventListener("pointerdown", event => {
    if (!cameraEnabled() || !game.mapMode || drag || event.pointerType !== "mouse" || event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    canvas.classList.add("dragging");
  }, { signal });
  canvas.addEventListener("pointermove", event => {
    if (!drag || drag.id !== event.pointerId) return;
    if (!cameraEnabled() || !game.mapMode || !(event.buttons & 1)) return stopDrag();
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (dx === 0 && dy === 0) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    scene.panBy(dx, dy);
    loop.invalidate();
  }, { signal });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
    canvas.addEventListener(type, event => {
      if (event.pointerId === drag?.id) stopDrag();
    }, { signal });
  }

  // 鼠标点击后按钮可能留着焦点，空格仍作飞行或课堂快捷键。Tab 或程序移焦后交回原生按钮。
  window.addEventListener("focusin", () => { mouseFocus = null; }, { signal });
  window.addEventListener("click", event => {
    const focus = document.activeElement;
    // 「继续」在冒泡前恢复焦点，方向键则保留原焦点。只认本次真正点中的控件及其图标。
    if (event.detail > 0 && focus && !event.composedPath().includes(focus)) return;
    mouseFocus = event.detail > 0 && (game.screen === "flight" || game.lessons) ? focus : null;
  }, { signal });
  window.addEventListener("keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    const focus = document.activeElement;
    if (event.code === "Space" && focus && focus === event.target && focus !== mouseFocus &&
      (focus.tagName === "BUTTON" || focus.tagName === "SUMMARY")) return;
    if (game.lessons) {
      if (["Escape","Space","ArrowLeft","ArrowRight"].includes(event.code)) {
        event.preventDefault();
        if (!event.repeat) command(event.code);
      }
      return;
    }
    const camera = cameraKeys.get(event.code);
    if (camera) {
      if (!cameraEnabled()) return;
      event.preventDefault();
      if (!event.repeat) camera();
      return;
    }
    const input = directions.get(event.code);
    if (input) {
      if (!flightEnabled()) return;
      event.preventDefault();
      if (event.repeat || input.keyboard) return;
      input.keyboard = true;
      if (input.pointer === undefined) command(event.code);
      return;
    }
    if (!/^(Space|Escape|Key[AGMRTX])$/.test(event.code)) return;
    event.preventDefault();
    if (!event.repeat) command(event.code);
  }, { signal });
  window.addEventListener("keyup", event => {
    const input = directions.get(event.code);
    if (!input?.keyboard) return;
    input.keyboard = false;
    if (input.pointer === undefined) command(event.code, false);
  }, { signal });
  window.addEventListener("blur", () => command("Blur"), { signal });

  function resize(): void {
    if (loop.blocked) return;
    scene.resize();
    loop.invalidate();
  }

  function dispose(replacement?: FlightScene): void {
    if (signal.aborted) return;
    canvasHosts.delete(canvas);
    clearDirections("release");
    stopDrag();
    listeners.abort();
    loop.dispose();
    shell.dismiss();
    // 同一画布可把现有渲染器交给新宿主。只在它确实退出时释放显卡资源。
    if (scene !== replacement) scene.dispose();
  }

  window.addEventListener("resize", resize, { signal });
  window.addEventListener("pagehide", event => {
    if (!event.persisted) return dispose();
    loop.suspend("cache", true);
    command("Blur");
  }, { signal });
  window.addEventListener("pageshow", () => {
    loop.suspend("cache", false);
    resize();
  }, { signal });
  document.addEventListener("visibilitychange", () => {
    loop.suspend("hidden", document.hidden);
    if (document.hidden) command("Blur");
    else resize();
  }, { signal });
  canvas.addEventListener("webglcontextlost", event => {
    event.preventDefault();
    loop.suspend("graphics", true);
    command("Blur");
    shell.notify("图形设备中断 · 飞行已挂起");
  }, { signal });
  canvas.addEventListener("webglcontextrestored", () => {
    // Three.js 已先恢复 GPU 对象，保留当前飞行和轨道检查点。
    loop.suspend("graphics", false);
    resize();
    shell.notify("图形设备已恢复");
  }, { signal });

  shell.update(game.screen, game.mapMode, sim.controls);
  loop.suspend("hidden", document.hidden);
  loop.invalidate();
  if (["localhost", "127.0.0.1"].includes(location.hostname)) inspect = attachDiagnostics(game, scene, loop, signal);
  canvasHosts.set(canvas, dispose);
  return { dispose: () => dispose() };
}
