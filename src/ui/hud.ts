import type { FlightSession } from "../game/session";
import type { FlightScene } from "../render/scene";
import { FLIGHT_PHASES } from "../simulation/types";
import { airData, distanceToMoonSurface, MOON, MOON_SOI_RADIUS } from "../simulation/physics";
import { moonInstruments } from "../simulation/flight";
import {
  approachLabel, approachSpeed, formatAcceleration, formatAltitude, formatApsis, formatSignedSpeed, formatSpeed,
  formatThrottle, missionTime, phaseName, trajectoryLabel
} from "./format";
import { flightGuidance } from "./guidance";
import { mapReadings } from "./mapReadings";
import { mapLayout } from "./mapLayout";

type Frame = ReturnType<FlightSession["frame"]>;
type Overlay = Pick<FlightScene, "mapMode" | "cameraInfo" | "mapMarker" | "extensionMarker" | "encounterMarker">;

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

function pressed(element: HTMLElement, active: boolean): void {
  if (element.getAttribute("aria-pressed") !== String(active)) element.setAttribute("aria-pressed", String(active));
}


function updateLunarData(state: Frame["state"]): void {
  const panel = byId("lunar-data");
  const height = distanceToMoonSurface(state.position, state.elapsed);
  if (!state.landed && height >= MOON_SOI_RADIUS - MOON.radius) {
    if (!panel.hidden) {
      hide(panel, true);
      for (const id of ["lunar-height", "lunar-descent", "lunar-drift"]) write(byId(id), "");
    }
    return;
  }
  hide(panel, false);
  // 接地后的地心速度仍包含月球公转。到达报告使用接触瞬间保存的读数。
  const impact = state.landed && state.contact;
  const { descent, drift, tilt } = impact || moonInstruments(state);
  write(byId("lunar-title"), impact ? "触月前一刻" : "月面参考系");
  write(byId("height-label"), impact ? "倾角" : "离地");
  const gap = height < 100 ? Math.max(0, height).toFixed(2) + " m" : formatAltitude(height);
  write(byId("lunar-height"), impact ? (Math.abs(tilt) * 180 / Math.PI).toFixed(1) + "°" : gap);
  write(byId("lunar-descent"), approachSpeed(descent));
  write(byId("lunar-drift"), approachSpeed(drift));
}

const labelKeys = ["ship", "earth", "moon", "arrival", "impact"] as const;

function updateCamera(shell: HTMLElement, frame: Frame, overlay: Overlay, ap: ReturnType<Overlay["mapMarker"]>, pe: ReturnType<Overlay["mapMarker"]>) {
  const { mapMode, cameraInfo: view } = overlay;
  const mode = mapMode ? "map" : "rocket";
  const changed = shell.getAttribute("data-view") !== mode;
  if (changed) {
    shell.setAttribute("data-view", mode);
    hide(byId("survey"), !mapMode);
    hide(byId("map-grid"), !mapMode);
    hide(byId("map-scale"), !mapMode);
    write(byId("view-name"), mapMode ? "模拟视角" : "火箭视角");
    write(byId("fit-label"), mapMode ? "全轨迹" : "复位");
  }
  write(byId("view-status"), mapMode ? (view.free ? "自由 · F 复位" : "全轨迹 · 可拖动")
    : `锁定 · ${Math.round(view.zoom*100)}%`);
  if (!mapMode && !changed) return;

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
  const progress = document.querySelectorAll(".mission-progress i");
  const stages = document.querySelectorAll<HTMLElement>(".stage-stack li");
  const buttons = ["stage-button", "time-button", "autopilot-button"].map(id => byId<HTMLButtonElement>(id));
  const burn = byId("burn-legend");
  const status = byId("path-status");
  const arrow = byId("path-extension");
  const encounterLabel = byId("encounter");

  return (frame: Frame, overlay: Overlay) => {
    const { state, phase, autopilot, pilotPhase, wait, primary: forecast } = frame;
    const dial = overlay.mapMode || state.altitude >= 24_000 ? "night" : state.altitude < 560 ? "coast" : "sky";
    if (shell.getAttribute("data-dial") !== dial) shell.setAttribute("data-dial", dial);
    const landed = String(state.landed);
    if (shell.getAttribute("data-landed") !== landed) shell.setAttribute("data-landed", landed);
    const phaseIndex = FLIGHT_PHASES.indexOf(phase) + 1;
    const ap = state.altitude > 0 ? formatApsis(state.orbit.apoapsis) : "--";
    const pe = state.altitude > 0 ? formatApsis(state.orbit.periapsis) : "--";
    write(byId("altitude"), formatAltitude(state.altitude));
    write(byId("speed"), formatSpeed(frame.speed));
    write(byId("vertical-speed"), formatSignedSpeed(frame.verticalSpeed));
    write(byId("acceleration"), formatAcceleration(state.acceleration));
    write(byId("dynamic-pressure"), `${(state.dynamicPressure / 1_000).toFixed(1)} kPa`);
    const space = state.altitude >= 100_000;
    hide(byId("air-row"), space);
    hide(byId("orbit-row"), !space);
    if (space) write(byId("eccentricity"), state.orbit.eccentricity.toFixed(3));
    else write(byId("mach"), airData(state).mach.toFixed(2));
    write(byId("mission-clock"), missionTime(state.elapsed));
    write(byId("vehicle-mass"), `${state.mass / 1000} t`);
    updateLunarData(state);
    write(byId("apoapsis"), ap);
    write(byId("periapsis"), pe);
    write(byId("phase-name"), state.landed ? "月面着陆" : phaseName(phase, state.orbit.apoapsis));
    write(byId("flight-mode"), state.landed ? "任务完成" : autopilot ? "自动驾驶" : "手动驾驶");
    write(byId("phase-index"), String(phaseIndex).padStart(2, "0"));
    byId("throttle-fill").style.transform = `scaleX(${state.throttle})`;
    write(byId("throttle-value"), formatThrottle(state.throttle));
    write(byId("time-value"), `${frame.timeScale}×`);
    for (const button of buttons) {
      if (button.disabled !== state.landed) button.disabled = state.landed;
    }
    pressed(byId("autopilot-button"), autopilot);
    const guidance = flightGuidance(state, phase, autopilot, pilotPhase, wait, forecast?.end, overlay.mapMode);
    write(byId("pitch"), Math.round(guidance.pitch) + "°");
    const reference = byId("pitch-target");
    hide(reference, guidance.targetPitch === undefined);
    if (guidance.targetPitch !== undefined) write(reference, "目标 " + Math.round(guidance.targetPitch) + "°");
    byId("key-left").classList.toggle("suggested", guidance.turn === "ArrowLeft");
    byId("key-right").classList.toggle("suggested", guidance.turn === "ArrowRight");
    byId("key-up").classList.toggle("suggested", guidance.power === "ArrowUp");
    byId("key-down").classList.toggle("suggested", guidance.power === "ArrowDown");
    byId("stage-button").classList.toggle("suggested", !!guidance.stage);
    const cue = guidance.stage ? "Space" : guidance.turn === "ArrowLeft" ? "←" : guidance.turn === "ArrowRight" ? "→"
      : guidance.power === "ArrowUp" ? "↑" : guidance.power === "ArrowDown" ? "↓" : "";
    hide(byId("guide-key"), !cue);
    write(byId("guide-key"), cue);
    write(byId("guide-caption"), state.landed ? "着陆报告" : autopilot ? "飞行计划" : "下一目标");
    write(byId("guide-title"), guidance.title);
    write(byId("guide-detail"), guidance.detail);
    hide(byId("map-legend"), !forecast);
    hide(burn, !state.ignited || state.throttle <= 0);
    if (!burn.hidden) {
      pressed(burn, !!frame.burn);
      write(burn, frame.burn ? `− 继续推进 ${Math.round(frame.burnSeconds)} 秒` : "+ 推力预估");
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
      label.classList.toggle("above", marker.above);
      const linked = Math.abs(marker.labelOffset) > 38;
      label.classList.toggle("linked", linked);
      if (linked) {
        label.style.setProperty("--link-length", Math.hypot(marker.labelOffset,28)*16/28 - 4 + "px");
        label.style.setProperty("--link-angle", Math.atan2(marker.above ? -28 : 28, marker.labelOffset) + "rad");
      }
      write(label, key === "ap" ? `远地点 ${ap}` : `近地点 ${pe}`);
    }

    hide(status, !overlay.mapMode || !forecast);
    if (!status.hidden && forecast) write(status, trajectoryLabel(forecast.end, state.orbit.apoapsis));
    const extension = overlay.extensionMarker;
    hide(arrow, !extension);
    if (extension) {
      arrow.style.transform = `translate(${extension.x}px, ${extension.y}px) rotate(${extension.direction}rad)`;
    }
    const encounter = overlay.mapMode ? undefined : overlay.encounterMarker;
    hide(encounterLabel, !encounter || !forecast?.approach);
    if (encounter && forecast?.approach) {
      write(encounterLabel, approachLabel(forecast.approach));
      encounterLabel.style.translate = `${encounter.x}px ${encounter.y}px`;
    }

    progress.forEach((item, index) => item.classList.toggle("active", index < phaseIndex));
    stages.forEach(item => {
      const stage = Number(item.dataset.stage);
      item.classList.toggle("active", stage === state.currentStage);
      item.classList.toggle("spent", stage < state.currentStage);
    });
  };
}
