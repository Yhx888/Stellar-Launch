import type { FlightPhase, FlightState } from "../simulation/types";
import { autopilotThrottle, LOW_ORBIT_LIMIT, type MoonMissionPhase } from "../game/autopilot";
import { ascentCue, localPitch, type FlightCue, type LunarBrake } from "../game/flightCoach";
import { MOON, MOON_SOI_RADIUS } from "../simulation/physics";
import { relativeMotion } from "../simulation/world";
import type { PathEnd } from "../simulation/transfer";
import { lunarAltitude, lunarSpeed } from "./format";

interface Instruction {
  title: string;
  detail: string;
  cutoff?: boolean;
}
export type FlightGuidance = Instruction & FlightCue;
export const THIRD_STAGE_IGNITION_KEYS = "Space 或 X";

const AUTOPILOT_PHASE_GUIDANCE: Record<MoonMissionPhase, Instruction> = {
  ASCENT: { title: "自动驾驶 · 轨道注入", detail: "正在转向顺行方向，将近地点抬升到 100 km 以上。" },
  SHUTDOWN: { title: "自动驾驶 · 发动机关机", detail: "稳定入轨完成，正在收回油门准备奔月。" },
  WAIT: { title: "自动驾驶 · 等待奔月窗口", detail: "沿轨道滑行，等待合适的奔月时机。" },
  ALIGN: { title: "自动驾驶 · 对准奔月窗口", detail: "保持顺行姿态精确对准，即将执行奔月点火。" },
  TLI: { title: "自动驾驶 · 奔月点火", detail: "沿飞行方向加速，把远地点抬到月球轨道附近。" },
  CRUISE: { title: "自动驾驶 · 地月转移巡航", detail: "滑行飞向月球引力范围，时间倍率自动管理。" },
  DESCENT: { title: "自动驾驶 · 动力下降", detail: "正在减速，准备月面软着陆。" },
  LANDED: { title: "月面着陆成功", detail: "按 R 返回检查点，或点「重新发射」。" }
};

export function autopilotPhaseTitle(missionPhase: MoonMissionPhase): string {
  return AUTOPILOT_PHASE_GUIDANCE[missionPhase].title;
}

function brakingInstruction(pitch: number, gap: number, throttle: number, brake: Extract<LunarBrake, { kind: "brake" }>): Instruction {
  const alignment = Math.cos((brake.targetPitch - pitch) * Math.PI / 180);
  const tight = gap <= brake.drop;
  const title = tight ? "制动高度紧张" : `满推制动约需 ${lunarAltitude(brake.drop)}`;
  if (throttle > 0 && alignment <= 0) {
    return { title: "推力方向相反", detail: "按 X 关机，先转向目标角。按 A 可接管。", cutoff: true };
  }
  if (throttle > 0 && alignment < .97) return { title, detail: "先对准目标角，再按实际速度调整推力。" };
  if (tight) return { title, detail: "抓紧制动，尽量减小下降和横移。" };
  const seconds = brake.seconds.toFixed(brake.seconds < 1 ? 2 : 1);
  if (!throttle) return { title, detail: `先对准目标角，预留约 ${seconds} 秒满推。` };
  if (throttle < .995) return { title, detail: "当前油门未满，实际制动需要更多高度。" };
  // 末段满推时安全关机窗口可能短于按键反应时间。预告不点亮按键，亮键仍要等实际弹道达标。
  if (brake.seconds <= .45) return { title, detail: "准备按 X，留意预计接地速度。" };
  return { title, detail: `保持对准，满推约 ${seconds} 秒刹停。` };
}

export function flightGuidance(state: FlightState, phase: FlightPhase, autopilot: boolean,
  missionPhase?: MoonMissionPhase, waitSeconds?: number, end?: PathEnd, mapMode = false,
  transfer?: { ready: boolean; deltaV: number }, brake?: LunarBrake): FlightGuidance {
  const { gap, speed, radial } = relativeMotion(state, "moon");
  const lunar = gap < MOON_SOI_RADIUS - MOON.radius;
  const pitch = localPitch(state, lunar);
  if (state.landed) {
    return {
      pitch,
      title: state.contact ? `接地速度 ${Math.hypot(state.contact.descent, state.contact.drift).toFixed(2)} m/s` : "已关闭发动机",
      detail: `当前相对月面 0 m/s。\n按 R 返回${phase === "FREE_FLIGHT" ? "轨道" : "检查点"}，或点「重新发射」。`
    };
  }
  const powered = state.ignited && state.throttle > 0;
  const switchView = mapMode ? "按 M 返回火箭视角" : "按 M 查看全局航线";
  if (lunar) {
    const telemetry = `距月面 ${lunarAltitude(gap)} · 相对速度 ${lunarSpeed(speed)}。\n`;
    if (end === "moon-impact" && !autopilot) {
      if (brake?.kind === "coast") {
        return { pitch, cutoff: powered, title: `预计接地 ${lunarSpeed(brake.speed)}`,
          detail: telemetry + (powered ? "按 X 关机，靠惯性落月。" : "保持关机，等待触月。") };
      }
      // 关机预报还会触月，但此刻可能正因制动过量而升高。
      if (radial > 0) {
        const title = brake?.kind === "overspeed" ? `回落超速 · ${lunarSpeed(brake.speed)}` : "正在上升";
        if (powered && state.currentStage === 2 && pitch > 0) {
          return { pitch, title, detail: telemetry + "按 X 关机。回落时注意再次制动。", cutoff: true };
        }
        return { pitch, title, detail: telemetry + "回落可能超速。按 A 可辅助制动。" };
      }
      if (brake?.kind === "overspeed") {
        return { pitch, title: `预计超速 · ${lunarSpeed(brake.speed)}`,
          detail: telemetry + "滑行至月面会超速。按 A 可辅助降落。" };
      }
      if (brake) {
        const cue = brakingInstruction(pitch, gap, powered ? state.throttle : 0, brake);
        return { pitch, targetPitch: brake.targetPitch, ...cue, detail: telemetry + cue.detail };
      }
    }
    if (autopilot && radial > 0 && end === "moon-impact") {
      return { pitch, title: "自动驾驶 · 等待回落", detail: telemetry + "正在上升，回落后将继续制动。" };
    }
    if (!autopilot && end === "lunar-closed") {
      return { pitch, title: "环绕月球", detail: telemetry + `${switchView}，按 A 自动降落。` };
    }
    if (!autopilot && radial > 0) {
      return { pitch, title: "正在离月", detail: telemetry + (end === "earth-impact"
        ? "继续滑行将落回地表，按 R 恢复检查点。" : `${switchView}，按 R 恢复检查点。`) };
    }
    if (!autopilot) return { pitch, title: "月面进近", detail: telemetry + "按 A 自动降落，或逆向制动至 18 m/s 以内。" };
    const cruise = missionPhase === "CRUISE";
    if (!cruise && gap > 400_000 && state.gravityModel === "continuous") {
      return { pitch, title:"自动驾驶 · 月球进近", detail:telemetry + "沿弧线接近月面，调整横向速度。" };
    }
    return { pitch, title: autopilotPhaseTitle(cruise ? "CRUISE" : "DESCENT"),
      detail: telemetry + (cruise ? "滑行接近月面，准备制动。" : "控制下降与横移，准备软着陆。") };
  }
  const manualTransfer = !autopilot && phase === "FREE_FLIGHT" && state.gravityModel === "continuous" && state.currentStage === 2;
  if (manualTransfer && transfer?.ready && end !== "moon-impact" && (powered || end !== "earth-impact")) {
    // 偏心轨道的速度方向与当地水平有夹角，按径向和顺行切向分量给出俯仰目标。
    const { position: p, velocity: v } = state;
    const targetPitch = Math.atan2(p.x*v.x + p.y*v.y, p.y*v.x - p.x*v.y) * 180 / Math.PI;
    if (!powered) return { pitch, targetPitch, title: "奔月窗口已开启",
      detail: "对准顺行目标角后按 X 点火，或按 A 自动奔月。" };
    // 主线是此刻关机后的弹道。点火尚未完成时，它可能仍然落回地球。
    const hint = end === "earth-impact" ? "现在关机会返地。" : "出现触月预报后按 X 关机。";
    return { pitch, targetPitch, title: "奔月加速",
      detail: `保持顺行，还需约 ${Math.round(transfer.deltaV)} m/s。\n${hint}` };
  }
  if (!autopilot && end === "earth-impact" && phase === "FREE_FLIGHT") {
    return { pitch, title: "返回地球", detail: "继续滑行将落回地表。按 T 调整倍率，按 R 返回轨道检查点。" };
  }
  if (!autopilot && !Number.isFinite(state.orbit.apoapsis)) {
    const brake = state.ignited ? "↑" : "Space";
    return { pitch, title: "地心逃逸轨迹", power: powered ? "ArrowDown" : undefined,
      detail: powered ? "按住 ↓ 收油。可逆向制动，或按 R 恢复检查点。"
        : `转向速度反方向，按 ${brake} 制动，或按 R 恢复检查点。` };
  }
  if (autopilot && missionPhase === "ASCENT") {
    if (state.altitude > 120_000 && !state.orbit.stable
        && (phase === "FREE_FLIGHT" || state.orbit.periapsis >= 100_000 || !Number.isFinite(state.orbit.apoapsis))) {
      return { pitch, title: "自动驾驶 · 修正轨道", detail: "正在调整速度，恢复稳定轨道。按方向键可接管。" };
    }
    if (state.currentStage === 2 && state.altitude <= 120_000 && autopilotThrottle(state) === 0 && !state.orbit.stable) {
      return { pitch, title: "自动驾驶 · 滑行", detail: "等高度与远地点相差不超过 70 km，再恢复推力。" };
    }
    if (state.currentStage === 0) return { pitch, title: "自动驾驶 · 发射升空", detail: "升至 35 km 自动分离一级。按方向键随时接管。" };
    if (state.currentStage === 1) return { pitch, title: "自动驾驶 · 重力转弯", detail: "升至 105 km 自动分离二级，随后点燃三级。" };
    if (state.altitude < 2_000) return { pitch, title: "自动驾驶 · 垂直爬升", detail: "三级正在爬升，升至 2 km 后开始转向。" };
    if (state.altitude < 100_000) return { pitch, title: "自动驾驶 · 重力转弯", detail: "三级逐渐转向顺行，准备入轨。" };
  }
  if (autopilot && missionPhase === "CRUISE" && powered) {
    return { pitch, title: "自动驾驶 · 奔月收油", detail: "正在收回剩余推力，油门归零后加速巡航。" };
  }
  if (autopilot && missionPhase === "WAIT" && waitSeconds !== undefined && Number.isFinite(waitSeconds)) {
    return { pitch, title: AUTOPILOT_PHASE_GUIDANCE.WAIT.title, detail: `约 ${Math.ceil(waitSeconds)} 秒后开始对准。${switchView}。` };
  }
  if (autopilot) {
    return missionPhase ? { pitch, ...AUTOPILOT_PHASE_GUIDANCE[missionPhase] }
      : { pitch, title: "自动驾驶运行中", detail: "按任意方向键可立即接管。" };
  }
  if (phase === "FREE_FLIGHT" || phase === "ORBIT" || state.orbit.stable) {
    if (end === "moon-impact") {
      if (manualTransfer && powered) return { pitch, cutoff: true, title: "进入奔月弹道", detail: "按 X 关机，再核对预计触月位置。" };
      return powered ? { pitch, power: "ArrowDown", title: "进入奔月弹道", detail: "按住 ↓ 收油，再核对预计触月位置。" }
        : { pitch, title: "飞向月球", detail: `${switchView}。按 A 辅助减速着陆。` };
    }
    if (powered) {
      return state.orbit.stable
        ? { pitch, power: "ArrowDown", title: "稳定入轨", detail: "按住 ↓ 收至零油门，保存关机检查点。" }
        : { pitch, power: "ArrowDown", title: "正在变轨", detail: "按住 ↓ 收油，或按 R 返回轨道检查点。" };
    }
    const action = state.orbit.stable && state.altitude <= LOW_ORBIT_LIMIT ? "自动奔月" : "尝试接管";
    return { pitch, title: phase === "ORBIT" ? "轨道已稳定" : "自由飞行",
      detail: `按 A ${action}，按 T 切换时间倍率，按 R 返回轨道检查点。` };
  }
  if (state.orbit.periapsis >= 100_000) {
    return powered
      ? { pitch, power: "ArrowDown", title: "近地点达标", detail: "按住 ↓ 收至零油门，避免继续拉长轨道。" }
      : { pitch, title: "轨道偏长", detail: "需要降低偏心率。按 A 尝试接管，或按 R 恢复。" };
  }
  if (state.altitude < 100_000 && state.prevRadialVel < 0 && pitch < 0) {
    return { pitch, title: "火箭朝下", detail: "正在下坠。按 A 尝试扶正，或按 R 恢复检查点。" };
  }
  const cue = ascentCue(state, pitch);
  return { ...cue, ...ascentInstruction(state, phase, cue) };
}

function ascentInstruction(state: FlightState, phase: FlightPhase, cue: FlightCue): Instruction {
  if (cue.stage && !state.ignited) {
    if (state.currentStage === 0) return { title: "点火升空", detail: "按 Space 以满推力点火，升至 2 km 再转向。" };
    if (state.currentStage === 1) return { title: "点燃二级", detail: "再按一次 Space 点火，继续加速。" };
    return { title: "点燃三级", detail: `按 ${THIRD_STAGE_IGNITION_KEYS} 点火，继续加速。` };
  }
  if (cue.stage && state.currentStage === 0) {
    return {
      title: "执行一级分离",
      detail: cue.coast ? "按 Space 分离一级，先滑行，等点火提示。"
        : "按 Space 分离一级。等「点火」亮起，再按一次启动二级。"
    };
  }
  if (cue.stage) {
    return {
      title: "执行二级分离",
      detail: cue.coast ? "按 Space 分离二级，先滑行，等提示再点燃三级。" : "按 Space 分离二级，再按一次点燃三级。"
    };
  }
  if (cue.power === "ArrowUp") return { title: "恢复推力", detail: "按住 ↑ 提高油门，提示消失就松开。" };
  if (cue.power === "ArrowDown") {
    return cue.coast ? { title: "转入滑行", detail: "按住 ↓ 收至零油门，靠惯性继续上升。" }
      : { title: "提前收油", detail: "按住 ↓ 收至零油门。减推期间仍会加速。" };
  }
  if (cue.turn) {
    const direction = cue.turn === "ArrowRight" ? "→ 右转" : "← 左转";
    return { title: cue.coast || phase === "INSERTION" ? "调整注入姿态" : "重力转弯",
      detail: cue.coast ? `滑行时按住 ${direction}，提示消失就松开。` : `按住 ${direction}，提示消失就松开。松键后仍会转动。` };
  }
  if (cue.coast) {
    if (state.currentStage === 1 && state.ignited) return { title: "无动力滑行", detail: "松开方向键。滑行至 105 km 后分离二级。" };
    const next = state.ignited ? "提高油门" : "点火";
    return { title: "无动力滑行", detail: `滑行至与远地点高度相差 70 km，等提示再${next}。` };
  }
  if (state.altitude < 2_000) return { title: "垂直爬升", detail: "保持满推力，升至 2 km 开始转向。" };
  if (state.altitude < 18_000 || state.currentStage === 0) return { title: phase === "MAX_Q" ? "穿越最大动压" : "保持上升",
    detail: state.altitude < 18_000 ? "松开方向键，升至 18 km 再转向。" : "松开方向键，升至 35 km 分离一级。" };
  if (state.currentStage === 1 || state.altitude < 100_000) return { title: "抬升远地点", detail: "松开方向键，远地点超过 180 km 后收油。" };
  if (state.throttle === 0) return { title: "等待推进", detail: "保持零油门，等待修正提示。" };
  return { title: "抬升近地点", detail: "松开方向键，等待收油提示。近地点目标为 100 km。" };
}
