import type { FlightLessons } from "../game/lessons";
import { ascentCue, localPitch, type FlightCue } from "../game/flightCoach";
import { byId } from "./hud";

// 讲解按演示时间换段。点火、收油和接地等结果跟随实飞状态，避免提前报喜。
type Start = number | ((lesson: FlightLessons, guide?: FlightCue) => boolean);
type Cue = readonly [start: Start, key: string, title: string, detail: string];
const captions: readonly (readonly Cue[])[] = [
  [
    [0, "Space", "第一次点火", "先看演示。实飞时按一次空格，或点下方「点火」，火箭就会满推力升空。"],
    [l => l.session.sim.state.ignited, "100%", "垂直升空", "看左侧高度和速度。油门已经全开，松开空格也会继续加速。"],
    [6.3, "2 km", "等转向提示", "先保持竖直。升到 2 公里，驾驶台上的右转键会亮起。"]
  ],
  [
    [0, "90°", "从竖直到倾斜", "要绕地球飞，需要积累横向速度。留意下方的俯仰角和转向提示。"],
    [3.5, "2 km", "亮起时按住右键", "右箭头熄灭就松手。火箭会继续转动，无需等俯仰角对准目标数值。"],
    [(l, guide) => l.session.sim.state.altitude >= 2_000 && !guide?.turn,
      "松手", "给转动留点余量", "松手后，俯仰角还在减小。等火箭稳下来，左箭头亮起时再向左修正。"],
    [11, "俯仰", "角度从地平线量起", "90° 是竖直向上，0° 是沿着地平线飞。现在先让俯仰角保持在 70° 左右。"],
    [16.5, "满油门", "让速度继续增加", "看左侧的垂直速度。火箭已经倾斜，仍在快速上升，暂时不用收油。"],
    [22, "18 km", "准备第二次转向", "留意高度。升到 18 公里，右转键会再次亮起。"],
    [26, "18 km", "再向右转一次", "按住右键，提示消失就松开。这次转得更久，让火箭获得更多横向速度。"],
    [(l, guide) => l.session.sim.state.altitude >= 18_000 && !guide?.turn,
      "35 km", "保持姿态，等待分级", "松开右键，等高度达到 35 公里再按空格分离一级。提前按会直接抛掉助推级。"]
  ],
  [
    [0, "35 km", "先分离，再点火", "升到 35 公里，「分级」亮起后按一次空格。按钮变成「点火」后再按一次，启动二级。"],
    [l => l.session.sim.state.currentStage === 1 && l.session.sim.state.ignited,
      "二级", "二级已点火", "看左侧的级段标记。二级正在加速，先别再按空格。"],
    [8.2, "180 km", "留意远地点", "远地点是轨迹的最高处。它超过 180 公里时，留意驾驶台的收油提示。"],
    [(_, guide) => guide?.power === "ArrowDown", "油门", "按住下键收油", "看下方的油门读数。按住下键，降到 0% 再松开。火箭会靠惯性继续上升。"],
    [l => l.session.sim.state.throttle === 0, "滑行", "滑行中调整方向", "松开下键，跟着亮起的右转键调整姿态，提示消失就松手。"],
    [(l, guide) => l.session.sim.state.throttle === 0 && !guide?.turn, "105 km", "松手，继续滑行", "保持零油门。升到 105 公里，再分离二级。"]
  ],
  [
    [0, "105 km", "分离二级", "升到 105 公里再按一次空格。先让三级滑行，等下一次点火提示。"],
    [l => l.session.sim.state.currentStage === 2, "M", "拉远，看整条轨迹", "二级已经分离，三级继续滑行。按 M 切到模拟视角。"],
    [l => l.mapMode, "轨迹", "看懂模拟视角", "小箭头是火箭，青白线是保持关机时预计会走的路线。"],
    [11.8, "落点", "找到落点", "轨迹还会落回地面。实飞时可以滚轮缩放、拖动画面，按 F 复位，按 M 回到火箭。"],
    [18, "70 km", "接近最高点再加速", "当高度与远地点相差不到 70 公里，等「点火」亮起再按空格。"],
    [l => l.session.sim.state.currentStage === 2 && l.session.sim.state.ignited,
      "三级", "轨道级已点火", "火箭开始横向加速。看青白线的末端怎样向前伸展。"],
    [l => l.burnPreview, "橙线", "多推几秒会怎样", "点「推力预估」出现橙线。它显示继续加速一小段时间再关机的路线。"]
  ],
  [
    [0, "近地点", "让轨道绕过地球", "近地点是轨迹最低处。继续横向加速，让它抬到地面以上 100 公里。"],
    [4, "0.12", "看轨道有多圆", "「详细遥测」里的偏心率越小，轨道越圆。稳定入轨还需要它小于 0.12。"],
    [7, "微调", "微调后提前收油", "左箭头亮时轻点左键修正。看到收油提示就按住下键，稳定入轨后松手。"],
    [l => l.session.sim.state.orbit.stable, "松手", "松开下键，看按钮", "按钮显示「关机」时按 X 停机。若油门已经归零，松手即可。"],
    [l => l.session.sim.state.orbit.stable && l.session.sim.state.throttle === 0,
      "0%", "轨道检查点已保存", "看到「点火」或「重启」就别再按 X，否则发动机会以满推力启动。"]
  ],
  [
    [0, "T", "手飞时调整时间", "稳定入轨后，每按一次 T 换一档。看时间倍率从 1 倍升到 64 倍，再回到 1 倍。"],
    [6.5, "A", "交给自动驾驶", "看左上角的驾驶模式。自动驾驶会加速等待奔月窗口。也可以在发射台直接按 A。"],
    [10.5, "↓", "随时拿回控制权", "轻按任意方向键就会回到手动和一倍速。只切镜头不会打断自动驾驶。"],
    [14.5, "R", "回到安全的地方", "按 R 回到最近的检查点。想暂停或重新发射，按 Esc 打开飞行控制。"]
  ],
  [
    [0, "自动", "等待月球到位", "月球也在运动。自动驾驶会提前对准交会窗口，朝飞行方向点火。"],
    [6.5, "远地点", "把远地点送向月球", "观察模拟视角中的轨迹。火箭沿速度方向加速，轨道会越来越长。"],
    [12.7, "橙线", "比较两条路线", "青白线表示现在关机，橙线表示再推几秒。看远端的差距怎样变化。"],
    [l => l.session.sim.moonAutopilot.phase === "CRUISE", "1×", "收油", "自动驾驶正在减小推力，油门归零后才会加快时间。"],
    [l => l.session.sim.moonAutopilot.phase === "CRUISE" && l.session.sim.state.throttle === 0
      && l.session.sim.effectiveTimeScale === 64, "64×", "滑向月球", "巡航阶段靠引力滑行。临近月球，自动驾驶会降速、掉头，再开始制动。"]
  ],
  [
    [0, "3.2 km", "自动展开着陆腿", "看火箭底部。离月面不足 3.2 公里会自动放腿。手动收起后，需要再按 G 放下。"],
    [5.9, "横移", "让横移保持在零附近", "看左侧月面读数。手飞时若出现横移，朝反方向轻推修正，再让喷口朝下。"],
    [11, "制动", "留出制动高度", "手飞时先对准目标角。制动高度按满推估算，关机前要看预计接地速度。"],
    [15.8, "18 m/s", "最后几十米", "接地时，下降与横移合成的速度不能超过 18 米每秒。尽量把它降到更低。"],
    [l => l.session.sim.state.landed, "R", "触月成功", "左侧保留了接地前的读数。正式飞行中按 R 能回到轨道，再试一次。"]
  ]
];

// 换字幕时按每秒八个字停住演示。读完再继续飞，原有的演示时长留给观察画面。
const READING_SPEED = 8;
const readingTime = ([, , title, detail]: Cue) => (title.length + detail.length) / READING_SPEED;

// 一句说明可跨过按键窗口。按键只在驾驶台给出同一建议时覆盖章节标记。
function lessonKey(lesson: FlightLessons, guide: FlightCue | undefined, label: string): string {
  const { state, controls } = lesson.session.sim;
  if (lesson.index === 4 && state.orbit.stable && state.ignited && state.throttle > 0 && !controls.throttleDown) return "X";
  if (guide?.stage) return "Space";
  if (guide?.turn) return guide.turn === "ArrowRight" ? "→" : "←";
  if (guide?.power) return guide.power === "ArrowDown" ? "↓" : "↑";
  return label;
}

export function createLessonPanel() {
  const panel = byId("lessons-menu");
  const key = byId("lesson-key");
  const bar = byId("lesson-progress");
  const play = byId("lesson-play");
  const time = byId("lesson-time");
  let previous: FlightLessons | undefined, cue: Cue | undefined, status = "";
  const clock = (seconds: number) => "0:" + String(Math.floor(seconds)).padStart(2,"0");
  return (lesson: FlightLessons) => {
    if (lesson !== previous) {
      previous = lesson;
      cue = undefined;
      const number = lesson.index + 1;
      captions.forEach((_, i) => byId("lesson-" + (i+1)).setAttribute("aria-current", String(i+1 === number)));
      byId("lesson-number").textContent = "第 " + number + " / " + captions.length + " 课";
      byId("lesson-next").hidden = lesson.last;
      byId<HTMLDetailsElement>("flight-details").open = number === 5;
    }
    const rows = captions[lesson.index]!;
    const { state: flight, mission } = lesson.session.sim;
    const guide = mission.freeFlight || flight.orbit.stable ? undefined : ascentCue(flight, localPitch(flight, false));
    let i = rows.length - 1;
    while (i > 0) {
      const start = rows[i]![0];
      if (typeof start === "number" ? lesson.seconds >= start : start(lesson, guide)) break;
      i--;
    }
    const next = rows[i]!;
    const label = lessonKey(lesson, guide, next[1]);
    if (key.textContent !== label) key.textContent = label;
    const speed = byId("lesson-rate");
    const rate = "时间 " + lesson.session.sim.effectiveTimeScale + "×";
    if (speed.textContent !== rate) speed.textContent = rate;
    if (cue !== next) {
      cue = next;
      byId("lesson-title").textContent = cue[2];
      byId("lesson-detail").textContent = cue[3];
      // 最后一条在演示结束后仍留在面板上，不必再停。
      if (i < rows.length - 1) lesson.holdFor(readingTime(cue));
    }
    const state = lesson.ended ? "结束" : lesson.paused ? "已暂停" : "演示中";
    if (status !== state) {
      status = state;
      panel.setAttribute("data-playback", state);
      const label = lesson.ended ? "重播" : lesson.paused ? "继续" : "暂停";
      play.setAttribute("aria-label", label + "演示");
      byId("lesson-play-label").textContent = label;
    }
    const elapsed = lesson.reading ? "先读说明" : clock(lesson.seconds) + " / " + clock(lesson.duration);
    if (time.textContent !== elapsed) time.textContent = elapsed;
    bar.style.transform = "scaleX(" + lesson.seconds / lesson.duration + ")";
    const keys = lesson.session.sim.controls;
    byId("key-up").classList.toggle("active",keys.throttleUp);
    byId("key-down").classList.toggle("active",keys.throttleDown);
    byId("key-left").classList.toggle("active",keys.turnLeft);
    byId("key-right").classList.toggle("active",keys.turnRight);
  };
}
