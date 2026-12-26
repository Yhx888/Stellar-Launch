import type { FlightGame, GameEvent } from "../game/application";
import type { FlightScene } from "../render/scene";
import { byId, createHud } from "../ui/hud";
import { createShell } from "../ui/shell";
import { attachDiagnostics } from "./diagnostics";
import { FrameLoop } from "./frameLoop";

const buttons = {
  "enter-button": "EnterLaunch", "orbit-button": "Orbit", "stage-button": "Space",
  "autopilot-button": "KeyA", "time-button": "KeyT", "pause-button": "Escape",
  "map-button": "KeyM", "burn-legend": "Burn", "help-button": "Help",
  "close-help-button": "CloseHelp", "resume-button": "Resume",
  "recover-button": "Recover", "restart-button": "Restart"
};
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
  let visualTime = 0;
  let firstFrame = true;
  let inspect: ReturnType<typeof attachDiagnostics> | undefined;
  let drag: { id: number; x: number; y: number } | undefined;

  function stopDrag(): void {
    if (!drag) return;
    const { id } = drag;
    drag = undefined;
    canvas.classList.remove("dragging");
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
  }

  function handle(event?: GameEvent): void {
    if (!event) return;
    if (event === "recovered") shell.update(game.screen, game.mapMode, sim.controls);
    if (event === "orbit") saveOrbit(sim.state.orbit.apoapsis);
    if (["restored", "recovered", "restarted", "enteredOrbit"].includes(event)) {
      stopDrag();
      scene.resetFlightVisuals();
    }
    shell.report(event, sim.config.stages[sim.state.currentStage]!.name, sim.mission.phase === "READY");
  }

  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const loop: FrameLoop = new FrameLoop(window, delta => {
    const before = sim.state.elapsed;
    const advancing = delta > 0 && game.running;
    const meter = inspect?.begin(advancing);
    handle(game.advance(delta));
    meter?.afterPhysics();
    const frame = game.frame();
    meter?.afterPrediction();
    if (game.running) visualTime += Math.min(delta, 0.1);
    const cameraActive = game.screen === "flight" && !sim.paused;
    const cameraDelta = !cameraActive ? 0 : loop.stepping || reducedMotion?.matches ? Infinity : delta;
    if (game.screen === "title") scene.update(frame, visualTime, true);
    else scene.update(frame, visualTime, false, cameraDelta);
    meter?.afterRender();
    hud(frame, scene);
    if (firstFrame) {
      canvas.ariaBusy = "false";
      firstFrame = false;
    }
    if (advancing) inspect?.finish(delta, before, frame);
    return game.running || (cameraActive && scene.cameraMoving);
  });

  function command(code: string, pressed = true): void {
    if (loop.blocked && code !== "Blur") return;
    handle(game.command(code, pressed));
    if (code === "Blur" || game.screen !== "flight" || !game.mapMode) stopDrag();
    if (scene.mapMode !== game.mapMode) scene.toggleMapMode();
    if (scene.burnPreview !== game.burnPreview) scene.toggleBurnPreview();
    shell.update(game.screen, game.mapMode, sim.controls);
    loop.invalidate();
  }

  for (const [id, code] of Object.entries(buttons)) {
    byId(id).addEventListener("click", () => command(code), { signal });
  }

  // 待发和着陆时也允许调整镜头。镜头指令不进入飞行记录，也不启动额外的帧循环。
  const cameraEnabled = () => !loop.blocked && game.screen === "flight" && !sim.paused;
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

  window.addEventListener("keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    const camera = cameraKeys.get(event.code);
    if (camera) {
      if (!cameraEnabled()) return;
      event.preventDefault();
      if (!event.repeat) camera();
      return;
    }
    if (!/^(Arrow(Up|Down|Left|Right)|Space|Escape|Key[AMRT])$/.test(event.code)) return;
    event.preventDefault();
    if (!event.repeat) command(event.code);
  }, { signal });
  window.addEventListener("keyup", event => {
    if (event.code.startsWith("Arrow")) command(event.code, false);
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
