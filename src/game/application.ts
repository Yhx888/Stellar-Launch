import type { GravityModel, RocketConfig } from "../simulation/types";
import { isFlightKey } from "./controls";
import { FlightSession } from "./session";
import { FlightLessons } from "./lessons";
import { FixedStepSimulator } from "./simulator";

export type Screen = "title" | "help" | "flight" | "pause" | "lessons";
export type GameEvent = "guide" | "enteredOrbit" | "ignited" | "separated" | "lastStage"
  | "gearOpened" | "gearClosed" | "cutoff"
  | "automatic" | "manual" | "automaticSpeed" | "speedLocked" | "restored" | "restarted"
  | "orbit" | "landed" | "recovered" | "takeoverUnavailable";

/** 键盘和工具栏只提交指令。菜单状态不依赖 DOM 显隐，物理回放只记录实际下发的操作。 */
export class FlightGame {
  readonly session: FlightSession;
  lessons?: FlightLessons;
  private activeScreen: Screen = "title";
  private returnFromHelp: Screen = "flight";
  private map = false;
  private burn = false;

  constructor(config: RocketConfig, private unlocked: boolean, model: GravityModel = "patched") {
    this.session = new FlightSession(new FixedStepSimulator(config, model));
  }

  get orbitUnlocked() { return this.unlocked; }
  get screen() { return this.activeScreen; }
  get running() {
    if (this.lessons) return this.lessons.playing;
    const { state, controls } = this.session.sim;
    // 发射前的等候不应消耗转移窗口。分级后的无动力滑行仍需推进。
    return this.screen === "flight" && !state.landed &&
      (state.ignited || state.elapsed > 0 || state.altitude > 0 || controls.autopilot);
  }
  get mapMode() { return this.lessons?.mapMode ?? this.map; }
  get burnPreview() { return this.lessons?.burnPreview ?? this.burn; }

  private lessonCommand(code: string) {
    const lesson = this.lessons!;
    if (code === "Escape" || code === "Practice") {
      this.lessons = undefined;
      this.show(code === "Practice" ? "flight" : "title");
      return;
    }
    let index = lesson.index;
    if (/^Lesson[1-8]$/.test(code)) index = Number(code.slice(-1)) - 1;
    else if (code === "NextLesson" || code === "ArrowRight") {
      if (lesson.last) return;
      index++;
    } else if (code === "ArrowLeft") {
      if (index === 0) return;
      index--;
    } else if (code === "Space" || code === "PlayLesson") {
      if (!lesson.ended) {
        lesson.paused = !lesson.paused;
        return;
      }
    } else if (code !== "ReplayLesson") return;
    this.lessons = new FlightLessons(this.session.sim.config, index);
  }

  private show(next: Screen): void {
    const pause = next === "pause" || next === "help";
    if (pause !== this.session.sim.paused) this.session.input("Escape");
    this.activeScreen = next;
  }

  command(code: string, pressed = true, repeat = false): GameEvent | undefined {
    const { session } = this;
    const { sim } = session;
    if (this.lessons) {
      if (pressed && !repeat) this.lessonCommand(code);
      return;
    }
    if (!pressed || code === "Blur") {
      if (code === "Blur" || code.startsWith("Arrow")) session.input(code, pressed);
      return;
    }
    if (repeat) return;
    if (this.screen === "title") {
      if (code === "Lessons") {
        this.lessons = new FlightLessons(sim.config);
        this.show("lessons");
        return;
      }
      if (code === "EnterLaunch") {
        this.returnFromHelp = "flight";
        this.show("help");
        return "guide";
      }
      if (code === "Orbit" && this.orbitUnlocked) {
        session.input("Orbit");
        this.show("flight");
        return "enteredOrbit";
      }
      return;
    }
    if (this.screen === "help") {
      if (code === "CloseHelp" || code === "Escape") this.show(this.returnFromHelp);
      return;
    }
    if (code === "Help") {
      this.returnFromHelp = this.screen;
      this.show("help");
      return;
    }
    if (code === "Escape") {
      this.show(this.screen === "pause" ? "flight" : "pause");
      return;
    }
    if ((this.screen === "pause" || sim.state.landed) && (code === "Restart" || code === "Home")) {
      session.input("Restart");
      this.map = this.burn = false;
      this.show(code === "Home" ? "title" : "flight");
      return "restarted";
    }
    if (this.screen === "pause") {
      if (code === "Resume") this.show("flight");
      if (code === "Recover") {
        session.input("KeyR");
        this.show("flight");
        return "restored";
      }
      return;
    }
    if (code === "KeyM") {
      this.map = !this.map;
      return;
    }
    if (code === "KeyR") {
      session.input(code);
      return "restored";
    }
    if (sim.state.landed) return;
    if (code === "StageAction") code = sim.state.currentStage === 2 && sim.state.ignited ? "KeyX" : "Space";
    switch (code) {
      case "KeyG":
      case "KeyX": {
        if (sim.state.currentStage !== 2) return;
        session.input(code);
        if (code === "KeyG") return sim.state.gear === "open" ? "gearOpened" : "gearClosed";
        return sim.state.ignited ? "ignited" : "cutoff";
      }
      case "Burn":
        if (sim.state.ignited && sim.state.throttle > 0) this.burn = !this.burn;
        return;
      case "Space":
        if (sim.state.ignited && sim.state.currentStage === sim.config.stages.length - 1) {
          if (sim.state.gravityModel === "continuous") session.input(code);
          return "lastStage";
        }
        session.input(code);
        return sim.state.ignited ? "ignited" : "separated";
      case "KeyA": {
        const wasAutomatic = sim.controls.autopilot;
        session.input(code);
        if (wasAutomatic) return "manual";
        return sim.controls.autopilot ? "automatic" : "takeoverUnavailable";
      }
      case "KeyT":
        if (sim.controls.autopilot) return "automaticSpeed";
        if (!sim.mission.freeFlight) return "speedLocked";
        session.input(code);
        return;
      default:
        if (isFlightKey(code) && code.startsWith("Arrow")) {
          const wasAutomatic = sim.controls.autopilot;
          session.input(code);
          if (wasAutomatic && !sim.controls.autopilot) return "manual";
        }
    }
  }

  advance(delta: number) {
    if (this.lessons) this.lessons.advance(delta);
    else if (this.running) {
      const event = this.session.advance(delta);
      if (event === "orbit") this.unlocked = true;
      return event;
    }
  }

  frame() {
    return (this.lessons?.session ?? this.session).frame(this.burnPreview);
  }
}
