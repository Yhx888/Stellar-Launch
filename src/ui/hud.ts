import type { FlightSession } from "../game/session";
import type { FlightScene } from "../render/scene";
import { daylightOpacity, rocketLength, ROCKET_VIEW_METRES } from "../render/framing";
import { FLIGHT_PHASES } from "../simulation/types";
import { airData, distanceToMoonSurface, MOON, MOON_SOI_RADIUS } from "../simulation/physics";
import { landingGearTarget, moonInstruments } from "../simulation/flight";
import {
  approachLabel, approachSpeed, formatAcceleration, formatAltitude, formatApsis, formatSignedSpeed, formatSpeed,
  formatThrottle, lunarAltitude, lunarSpeed, missionTime, phaseName, trajectoryLabel
} from "./format";
import { flightGuidance, THIRD_STAGE_IGNITION_KEYS } from "./guidance";
import { mapReadings } from "./mapReadings";
import { mapLayout } from "./mapLayout";

type Frame = ReturnType<FlightSession["frame"]>;
type Overlay = Pick<FlightScene, "mapMode" | "cameraInfo" | "mapMarker" | "extensionMarker" | "burnExtensionMarker" | "encounterMarker">;

export const byId = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`缺少界面元素：${id}`);
  return element as T;
};

function write(element: HTMLElement, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}

function hide(element: HTMLElement, hidden: boolean): void {
  if (element.hidden !== hidden) element.hidden = hidden;
}

function attribute(element: HTMLElement, name: string, value: string): void {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

function pressed(element: HTMLElement, active: boolean): void {
  attribute(element, "aria-pressed", String(active));
}

function describe(button: HTMLButtonElement, label: string, shortcut: string, hint = shortcut): void {
  attribute(button, "aria-label", label);
  attribute(button, "aria-keyshortcuts", shortcut);
  attribute(button, "title", label + "（" + hint + "）");
}

function updateLunarData(state: Frame["state"], height: number): void {
  const panel = byId("lunar-data");
  const warning = byId("gear-warning");
  const warn = !state.landed && state.currentStage === 2 && state.gear === "closed" && height < 3200;
  hide(warning, !warn);
  write(warning, warn ? "请按 G 展开起落架" : "");
  if (!state.landed && height >= MOON_SOI_RADIUS - MOON.radius) {
    if (!panel.hidden) {
      hide(panel, true);
      for (const id of ["lunar-height", "lunar-speed", "lunar-descent", "lunar-drift"]) write(byId(id), "");
    }
    return;
  }
  hide(panel, false);
  // 接地后的地心速度仍包含月球公转。到达报告使用接触瞬间保存的读数。
  const impact = state.landed && state.contact;
  const { descent, drift, tilt } = impact || moonInstruments(state);
  write(byId("lunar-title"), impact ? "触月前一刻" : "月面参考系");
  write(byId("height-label"), impact ? "倾角" : "离地");
  const gap = lunarAltitude(height, true);
  write(byId("lunar-height"), impact ? (Math.abs(tilt) * 180 / Math.PI).toFixed(1) + "°" : gap);
  // 能否软着陆只看合速，进近时先给合速。接地后标题已写明合速，这里改列分量。
  write(byId("lunar-speed"), lunarSpeed(Math.hypot(descent, drift)));
  attribute(byId("lunar-speed-row"), "data-spare", String(!!impact));
  attribute(byId("descent-row"), "data-spare", String(!impact));
  write(byId("lunar-descent"), approachSpeed(descent));
  write(byId("lunar-drift"), approachSpeed(drift));
}

/** 只留下玩家此刻会据此操作的读数，其余收进详细遥测。 */
function neededReadings({ state, phase, verticalSpeed }: Frame): string[] {
  // 近月只看月面读数。地心高度和速度还含着月球公转，容易误读。
  if (!byId("lunar-data").hidden) return [];
  const rows = ["altitude-row", "speed-row"];
  const orbiting = phase === "INSERTION" || phase === "ORBIT" || phase === "FREE_FLIGHT";
  if (state.altitude < 100_000 && verticalSpeed < -1) rows.push("vertical-row");
  if (orbiting || state.currentStage > 0) rows.push("apoapsis-row");
  if (orbiting) rows.push("periapsis-row");
  if (phase === "INSERTION") rows.push("orbit-row");
  return rows;
}

const optionalRows = ["altitude-row", "speed-row", "vertical-row", "apoapsis-row", "periapsis-row", "orbit-row"];
const labelKeys = ["ship", "earth", "moon", "arrival", "impact"] as const;

function updateCamera(shell: HTMLElement, frame: Frame, overlay: Overlay, ap: ReturnType<Overlay["mapMarker"]>, pe: ReturnType<Overlay["mapMarker"]>) {
  const { mapMode, cameraInfo: view } = overlay;
  const mode = mapMode ? "map" : "rocket";
  const changed = shell.getAttribute("data-view") !== mode;
  if (changed) {
    shell.setAttribute("data-view", mode);
    hide(byId("survey"), !mapMode);
    hide(byId("map-grid"), !mapMode);
    hide(byId("body-view"), mapMode);
    hide(byId("map-scale"), !mapMode);
    write(byId("view-name"), mapMode ? "模拟视角" : "火箭视角");
  }
  const span = ROCKET_VIEW_METRES / view.zoom;
  const tiny = !mapMode && rocketLength(frame.state, view.height) * view.zoom < 7;
  hide(byId("ship-reticle"), !tiny);
  write(byId("fit-label"), mapMode ? "全轨迹" : tiny ? "近景" : "复位");
  describe(byId("fit-view"), mapMode ? "显示全轨迹" : tiny ? "回到火箭近景" : "复位取景", "F");
  const ruler = span < 1000 ? Math.round(span) + " m"
    : Number((span / 1000).toFixed(span < 10_000 ? 2 : span < 100_000 ? 1 : 0)) + " km";
  write(byId("view-status"), mapMode ? (view.free ? "自由 · F 复位" : "全轨迹 · 可拖动")
    : "视野 " + ruler);
  if (!mapMode && !changed) return;

  const contact = mapMode && view.burnContact;
  hide(byId("burn-contact"), !contact);
  if (contact) byId("burn-contact").style.transform = `translate(${contact.x}px, ${contact.y}px) rotate(45deg)`;
  const arrow = byId("velocity-vector"), bearing = byId("ship-bearing");
  const layout = mapMode && mapLayout(view, frame.state, mapReadings(frame.state, frame.primary, view.follow), ap, pe);
  hide(arrow, !layout || !layout.vector);
  hide(bearing, !layout || !layout.bearing);
  for (const key of labelKeys) {
    const element = byId(key + "-label");
    const tag = layout && layout.labels[key];
    hide(element, !tag);
    write(element, tag ? tag.text : "");
    if (tag) {
      element.style.transform = `translate(${tag.x}px, ${tag.y}px)`;
      if (key === "impact" || key === "arrival") element.classList.toggle("pinned", !!tag.anchor);
      if (tag.anchor) {
        element.style.setProperty("--point-x", `${tag.anchor.x-tag.x}px`);
        element.style.setProperty("--point-y", `${tag.anchor.y-tag.y}px`);
      }
    }
  }
  if (!layout) return;
  if (layout.vector) {
    const { x, y, angle } = layout.vector;
    arrow.style.transform = `translate(${x}px, ${y}px) rotate(${angle}rad)`;
  }
  if (layout.bearing) {
    const { x, y, angle } = layout.bearing;
    bearing.style.transform = `translate(${x}px, ${y}px)`;
    bearing.style.setProperty("--bearing", angle+"rad");
  }
  const { pixels, metres, offsetX, offsetY } = view;
  write(byId("scale-text"), metres >= 1000 ? metres / 1000 + " km" : metres + " m");
  byId("map-scale").style.setProperty("--ruler", pixels + "px");
  const grid = byId("map-grid").style;
  const gap = pixels < 65 ? 2*pixels : pixels;
  grid.backgroundSize = `${gap}px ${gap}px`;
  grid.backgroundPosition = `${offsetX%gap}px ${offsetY%gap}px`;
}

export function createHud() {
  const shell = byId("game-shell");
  const stages = document.querySelectorAll<HTMLElement>(".stage-stack li");
  const stage = byId<HTMLButtonElement>("stage-button"), gear = byId<HTMLButtonElement>("gear-button");
  const burn = byId<HTMLButtonElement>("burn-legend");
  const buttons = [stage, burn, ...["time-button", "autopilot-button", "key-left", "key-right", "key-up", "key-down"]
    .map(id => byId<HTMLButtonElement>(id))];
  const status = byId("path-status");
  const arrow = byId("path-extension"), burnArrow = byId("burn-extension");
  function pointTo(element: HTMLElement, marker: Overlay["extensionMarker"]) {
    hide(element, !marker);
    if (marker) element.style.transform = `translate(${marker.x}px, ${marker.y}px) rotate(${marker.direction}rad)`;
  }
  const encounterLabel = byId("encounter");
  let pressurePassed = false;
  let lastTime = 0;

  return (frame: Frame, overlay: Overlay) => {
    const { state, phase, autopilot, pilotPhase, wait, primary: forecast } = frame;
    const span = ROCKET_VIEW_METRES / overlay.cameraInfo.zoom;
    const dial = overlay.mapMode || daylightOpacity(state.altitude, span) < .63 ? "night"
      : state.altitude < 560 && span < 3500 ? "coast" : "sky";
    if (shell.getAttribute("data-dial") !== dial) shell.setAttribute("data-dial", dial);
    const landed = String(state.landed);
    if (shell.getAttribute("data-landed") !== landed) shell.setAttribute("data-landed", landed);
    if (state.landed) write(byId("land-recover-label"), phase === "FREE_FLIGHT" ? "返回轨道" : "检查点");
    // 离开高动压区后物理阶段会短暂回到上升。阶段名称跟随实况，已通过的进度保留至分级。
    pressurePassed = phase === "MAX_Q"
      || (pressurePassed && phase === "ASCENT" && state.elapsed >= lastTime && frame.verticalSpeed > 0);
    lastTime = state.elapsed;
    const phaseIndex = FLIGHT_PHASES.indexOf(pressurePassed ? "MAX_Q" : phase) + 1;
    const ap = state.altitude > 0 ? formatApsis(state.orbit.apoapsis) : "--";
    const pe = state.altitude > 0 ? formatApsis(state.orbit.periapsis) : "--";
    write(byId("altitude"), formatAltitude(state.altitude));
    write(byId("speed"), formatSpeed(frame.speed));
    write(byId("vertical-speed"), formatSignedSpeed(frame.verticalSpeed));
    write(byId("acceleration"), formatAcceleration(state.acceleration));
    write(byId("dynamic-pressure"), `${(state.dynamicPressure / 1_000).toFixed(1)} kPa`);
    const space = state.altitude >= 100_000;
    hide(byId("air-row"), space);
    write(byId("eccentricity"), space ? state.orbit.eccentricity.toFixed(3) : "--");
    if (!space) write(byId("mach"), airData(state).mach.toFixed(2));
    write(byId("mission-clock"), missionTime(state.elapsed));
    write(byId("vehicle-mass"), `${state.mass / 1000} t`);
    const lunarHeight = distanceToMoonSurface(state.position, state.elapsed, state.gravityModel);
    updateLunarData(state, lunarHeight);
    const needed = neededReadings(frame);
    for (const row of optionalRows) attribute(byId(row), "data-spare", String(!needed.includes(row)));
    const transfer = overlay.mapMode && frame.transfer;
    hide(byId("transfer-data"), !transfer);
    write(byId("transfer-clock"), transfer
      ? transfer.ready ? "窗口内" : "约 " + missionTime(Math.ceil(transfer.seconds)) : "");
    write(byId("transfer-speed"), transfer ? "约 " + Math.round(transfer.deltaV) + " m/s" : "");
    write(byId("apoapsis"), ap);
    write(byId("periapsis"), pe);
    write(byId("phase-name"), state.landed ? "月面着陆" : phaseName(phase, state.orbit.apoapsis, state.currentStage));
    write(byId("flight-mode"), state.landed ? "任务完成" : autopilot ? "自动驾驶" : "手动驾驶");
    write(byId("phase-index"), String(phaseIndex).padStart(2, "0"));
    byId("throttle-fill").style.transform = `scaleX(${state.throttle})`;
    write(byId("throttle-value"), formatThrottle(state.throttle));
    write(byId("time-value"), `${frame.timeScale}×`);
    for (const button of buttons) {
      if (button.disabled !== state.landed) button.disabled = state.landed;
    }
    const lastStage = state.currentStage === 2;
    const action = !state.ignited ? "点火" : !lastStage ? "分级" : state.throttle > 0 ? "关机" : "重启";
    write(byId("stage-action"), action);
    attribute(stage, "data-action", action);
    describe(stage, action, lastStage ? "X" : "Space", lastStage && !state.ignited ? THIRD_STAGE_IGNITION_KEYS : undefined);
    // 支腿在收放途中也能反向操作，按钮跟随目标状态，避免到位前重复发出同一指令。
    const open = landingGearTarget(state, lunarHeight);
    const unavailable = !lastStage || state.landed;
    if (gear.disabled !== unavailable) gear.disabled = unavailable;
    pressed(gear, open);
    write(byId("gear-action"), open ? "收腿" : "放腿");
    describe(gear, !lastStage ? "第三级可用起落架" : open ? "收起起落架" : "展开起落架", "G");
    pressed(byId("autopilot-button"), autopilot);
    const guidance = flightGuidance(state, phase, autopilot, pilotPhase, wait, forecast?.end, overlay.mapMode, frame.transfer, frame.lunarBrake);
    // 入轨演示保留少量油门，教玩家确认按钮状态再关机。实飞仍允许一直收至零。
    if (overlay.cameraInfo.lessonMode && !autopilot && state.orbit.stable && action === "关机") {
      guidance.power = undefined;
      guidance.cutoff = !frame.throttleDown;
      guidance.detail = "松开 ↓ 看按钮。显示「关机」时按 X，油门归零就别再按。";
    }
    write(byId("pitch"), Math.round(guidance.pitch) + "°");
    const reference = byId("pitch-target");
    hide(reference, guidance.targetPitch === undefined);
    if (guidance.targetPitch !== undefined) {
      const tolerance = guidance.tolerance && state.altitude >= 2_000 ? "±" + Math.round(guidance.tolerance) + "°" : "";
      write(reference, "目标 " + Math.round(guidance.targetPitch) + "°" + tolerance);
    }
    byId("key-left").classList.toggle("suggested", guidance.turn === "ArrowLeft");
    byId("key-right").classList.toggle("suggested", guidance.turn === "ArrowRight");
    byId("key-up").classList.toggle("suggested", guidance.power === "ArrowUp");
    byId("key-down").classList.toggle("suggested", guidance.power === "ArrowDown");
    stage.classList.toggle("suggested", !!(guidance.stage || guidance.cutoff));
    const cue = guidance.cutoff ? "X" : guidance.stage ? "Space" : guidance.turn === "ArrowLeft" ? "←" : guidance.turn === "ArrowRight" ? "→"
      : guidance.power === "ArrowUp" ? "↑" : guidance.power === "ArrowDown" ? "↓" : "";
    hide(byId("guide-key"), !cue);
    write(byId("guide-key"), cue);
    write(byId("guide-caption"), state.landed ? "着陆报告" : autopilot ? "飞行计划" : "下一目标");
    // 标题条已经写明自动驾驶，目标里不再重复。
    write(byId("guide-title"), guidance.title.replace(/^自动驾驶 · /, ""));
    write(byId("guide-detail"), guidance.detail);
    // 近景里只看得到航迹的一小截，拉远后才需要图例。
    const close = !overlay.mapMode && span < 3500;
    hide(burn, !state.ignited || state.throttle <= 0);
    hide(byId("map-legend"), !forecast || (close && burn.hidden));
    hide(byId("coast-legend"), close);
    hide(byId("trail-legend"), close || overlay.mapMode);
    if (!burn.hidden) {
      pressed(burn, !!frame.burn);
      const end = overlay.mapMode && frame.burn?.end;
      const result = end === "moon-impact" ? " · 触月" : end === "earth-impact" ? " · 撞地" : "";
      write(burn, frame.burn ? `− 再推 ${Math.round(frame.burnSeconds)} 秒后关机${result}` : "+ 推力预估");
    }

    const marks = { ap: overlay.mapMarker("ap"), pe: overlay.mapMarker("pe") };
    updateCamera(shell, frame, overlay, marks.ap, marks.pe);
    for (const key of ["ap", "pe"] as const) {
      const label = byId(key);
      const marker = marks[key];
      hide(label, !marker);
      if (!marker) continue;
      label.style.setProperty("--label-offset", `${marker.labelOffset}px`);
      label.style.translate = `${marker.x}px ${marker.y}px`;
      const gap = Math.abs(marker.labelDy);
      label.style.setProperty("--label-dy", marker.labelDy + "px");
      const linked = gap > 28 || Math.abs(marker.labelOffset) > 38;
      label.classList.toggle("linked", linked);
      if (linked) {
        label.style.setProperty("--link-length", Math.hypot(marker.labelOffset,gap)*(gap-12)/gap - 4 + "px");
        label.style.setProperty("--link-angle", Math.atan2(marker.labelDy, marker.labelOffset) + "rad");
      }
      write(label, key === "ap" ? `远地点 ${ap}` : `近地点 ${pe}`);
    }

    hide(status, !overlay.mapMode || !forecast);
    if (!status.hidden && forecast) write(status, trajectoryLabel(forecast.end, state.orbit.apoapsis));
    pointTo(arrow,overlay.extensionMarker);
    pointTo(burnArrow,overlay.burnExtensionMarker);
    const encounter = overlay.mapMode ? undefined : overlay.encounterMarker;
    hide(encounterLabel, !encounter || !forecast?.approach);
    if (encounter && forecast?.approach) {
      write(encounterLabel, approachLabel(forecast.approach));
      encounterLabel.style.translate = `${encounter.x}px ${encounter.y}px`;
    }

    stages.forEach(item => {
      const stage = Number(item.dataset.stage);
      item.classList.toggle("active", stage === state.currentStage);
      item.classList.toggle("spent", stage < state.currentStage);
    });
  };
}
