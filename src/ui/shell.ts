import type { GameEvent, Screen } from "../game/application";
import type { ControlInput, FlightState } from "../simulation/types";
import { MOON_LANDING_SPEED_LIMIT } from "../simulation/flight";
import { byId } from "./hud";
import { createLessonPanel } from "./lessons";

const notices: Record<Exclude<GameEvent, "ignited" | "restarted" | "guide">, [string, number?]> = {
  enteredOrbit: ["稳定轨道 · 自由飞行"],
  orbit: ["稳定轨道达成 · 环绕飞行已解锁", 5000],
  landed: ["月面软着陆成功 · 任务完成", 6000],
  recovered: ["航迹已恢复至最近检查点", 3200],
  restored: ["已返回最近检查点"],
  lastStage: ["已是末级，按 X 控制发动机"],
  separated: ["级段分离完成"],
  gearOpened: ["正在展开起落架", 1500],
  gearClosed: ["正在收起起落架", 1500],
  cutoff: ["末级发动机已关机", 1700],
  automatic: ["自动驾驶已接管"],
  takeoverUnavailable: ["当前航迹无法接管，保持手动。按 R 恢复检查点", 4500],
  manual: ["已切换手动驾驶"],
  automaticSpeed: ["自动驾驶正在调速，按 A 切回手动"],
  speedLocked: ["稳定入轨后可调整时间倍率"]
};

const shouts: Partial<Record<GameEvent, string>> = { ignited: "轰", separated: "咔", landed: "稳" };

export function createShell(unlocked: boolean) {
  const notice = byId("notice");
  const gate = byId("launch-gate");
  const menus = { title: gate, pause: byId("pause-menu"), help: byId("help-menu"), lessons: byId("lessons-menu") };
  let previousScreen: Screen | undefined;
  let returnFocus: HTMLElement | null = null;
  const map = byId("map-button");
  const pause = byId("pause-button");
  byId("orbit-button").hidden = !unlocked;
  let timer: number | undefined;

  const burst = byId("shout");
  function shout(word: string): void {
    burst.classList.toggle("show", false);
    // 读一次布局，连续两次事件也能从头播放。
    void burst.offsetWidth;
    burst.textContent = word;
    burst.classList.toggle("show", true);
  }

  function dismiss(): void {
    window.clearTimeout(timer);
    notice.style.opacity = "0";
    notice.setAttribute("aria-hidden", "true");
  }

  function notify(text: string, duration = 2400): void {
    window.clearTimeout(timer);
    notice.setAttribute("aria-hidden", "false");
    notice.textContent = text;
    notice.style.opacity = "1";
    timer = window.setTimeout(dismiss, duration);
  }

  function report(event: GameEvent, stageName: string, atPad = false, impact?: FlightState["contact"]): void {
    const word = event === "recovered" && impact ? "砰" : shouts[event];
    if (word) shout(word);
    if (event === "orbit") byId("orbit-button").hidden = false;
    if (event === "restarted" || event === "guide") {
      if (event === "restarted") returnFocus = null;
      dismiss();
      notice.textContent = "";
    } else if (event === "recovered" && impact) {
      const speed = Math.hypot(impact.descent, impact.drift);
      const limit = MOON_LANDING_SPEED_LIMIT;
      const reading = speed.toFixed(Number(speed.toFixed(2)) === limit ? 3 : 2);
      const reason = Number(reading) > limit ? `触月 ${reading} m/s，超过` : "触月速度略高于";
      notify(`${reason} ${limit} m/s。已恢复检查点。`, 6000);
    } else if (event === "recovered" && atPad) notify("已返回发射台，按 Space 重新点火", 4500);
    else if (event === "ignited") notify(stageName + "点火");
    else notify(...notices[event]);
  }

  function update(screen: Screen, mapMode: boolean, controls: ControlInput): void {
    if (previousScreen !== screen) {
      if (previousScreen === "flight") returnFocus = document.activeElement as HTMLElement | null;
      gate.classList.toggle("hidden", screen !== "title");
      menus.pause.hidden = screen !== "pause";
      menus.help.hidden = screen !== "help";
      menus.lessons.hidden = screen !== "lessons";
      // aria-modal 本身不会阻止 Tab 进入弹窗下方的驾驶按钮。
      for (const child of byId("game-shell").children) {
        (child as HTMLElement).inert = screen !== "flight" && child !== menus[screen];
      }
      if (previousScreen === "lessons") byId<HTMLDetailsElement>("flight-details").open = false;
      if (screen === "help") {
        byId("close-help-label").textContent = previousScreen === "title" ? "开始驾驶" : "返回驾驶";
        byId("close-help-button").focus();
      }
      if (screen === "lessons") byId("lesson-play").focus();
      if (screen === "title" && previousScreen) {
        returnFocus = null;
        byId<HTMLDetailsElement>("flight-details").open = false;
        byId(previousScreen === "lessons" ? "lessons-button" : "enter-button").focus();
      }
      if (screen === "pause") byId("resume-button").focus();
      if (screen === "flight") (returnFocus ?? byId("space-canvas")).focus();
      previousScreen = screen;
    }
    pause.title = screen === "pause" ? "继续" : "暂停";
    pause.setAttribute("aria-label", pause.title);
    map.hidden = screen === "title";
    map.title = mapMode ? "返回火箭视角（M）" : "模拟视角 · 查看全局航线（M）";
    map.setAttribute("aria-pressed", String(mapMode));
    map.setAttribute("aria-label", map.title);
    byId("map-mode-label").textContent = mapMode ? "火箭" : "模拟";
    const flying = screen === "flight";
    byId("key-up").classList.toggle("active", flying && controls.throttleUp);
    byId("key-down").classList.toggle("active", flying && controls.throttleDown);
    byId("key-left").classList.toggle("active", flying && controls.turnLeft);
    byId("key-right").classList.toggle("active", flying && controls.turnRight);
  }

  return { update, report, dismiss, notify, showLesson: createLessonPanel() };
}
