import { afterEach, expect, test, vi } from "vitest";
import * as THREE from "three";
import config from "../src/data/rocket.json";
import { FlightGame } from "../src/game/application";
import { mapReadings } from "../src/ui/mapReadings";
import { mapLayout } from "../src/ui/mapLayout";
import { FlightScene, MAP_SCALE, mapApsides } from "../src/render/scene";

let camera: THREE.OrthographicCamera;
let width = 1024, height = 768, reads = 0;
vi.mock("three", async original => ({
  ...await original<typeof import("three")>(),
  WebGLRenderer: class {
    domElement = { get clientWidth() { reads++; return width; }, get clientHeight() { reads++; return height; } };
    setClearColor() {}
    setPixelRatio() {}
    setSize() {}
    compile() {}
    render(world: THREE.Scene, view: THREE.OrthographicCamera) {
      camera = view;
      world.updateMatrixWorld();
      view.updateMatrixWorld();
    }
    dispose() {}
  }
}));

afterEach(() => { vi.unstubAllGlobals(); });

// 实际操作：沿轨道等到指定相位，退出自动驾驶后顺行点火并收油，得到不同的月球交会。
function transfer(wait: number, burn: number) {
  const game = new FlightGame(config, true);
  const advance = (n: number) => { for (let i = 0; i < n; i++) game.advance(.1); };
  game.command("Orbit");
  game.command("KeyA");
  advance(wait);
  game.command("KeyA");
  game.command("Space");
  advance(burn);
  game.command("ArrowDown");
  advance(12);
  game.command("ArrowDown", false);
  game.command("KeyM");
  return game;
}

test("低空转弯双弧展开时，速度读数不会覆盖关机弹道和继续推进的弧段", () => {
  vi.stubGlobal("devicePixelRatio",1);
  width = 1024;
  height = 768;
  const game = new FlightGame(config, false);
  game.command("EnterLaunch");
  game.command("CloseHelp");
  game.command("Space");
  const rise = (h: number) => {
    for (let i=0; i<800 && game.session.sim.state.altitude<h; i++) game.advance(1/60);
  };
  rise(2_000);
  game.command("ArrowRight");
  for (let i=0; i<50; i++) game.advance(1/60);
  game.command("ArrowRight",false);
  rise(16_000);
  game.command("KeyM");
  game.command("Burn");
  const view = new FlightScene({} as HTMLCanvasElement,config);
  view.toggleMapMode();
  const frame = game.frame();
  view.update(frame,1);
  const info = view.cameraInfo;
  const layout = mapLayout(info,frame.state,mapReadings(frame.state,frame.primary,info.follow),
    view.mapMarker("ap"),view.mapMarker("pe"));
  const speed = layout.labels.ship!;
  expect(speed).toBeDefined();
  expect(info.overlapsPath(speed.x,speed.y,60,12)).toBe(false);
  view.dispose();
});

test.each([[231, 133, "flyby"], [231, 134, "impact"], [211, 159, "impact"]] as const)(
  "等候 %i 帧、点火 %i 帧后，拱点文字和交会文字分开，锚点仍在预报曲线上（%s）", (wait, burn, kind) => {
    vi.stubGlobal("devicePixelRatio", 1);
    const game = transfer(wait, burn);
    const view = new FlightScene({} as HTMLCanvasElement, config);
    const frame = game.frame();
    const forecast = frame.primary!;
    expect(forecast.approach?.kind).toBe(kind);
    const apsides = mapApsides(forecast.points.concat(forecast.behind), frame.state.orbit);
    view.toggleMapMode();
    for ([width, height] of [[1024, 768], [1280, 720], [1440, 900]] as const) {
      view.resize();
      reads = 0;
      view.update(frame, 0);
      const encounter = view.encounterMarker!;
      expect(encounter).toBeDefined();
      const labels = [{ x: encounter.x, y: encounter.y + 20, half: kind === "impact" ? 32 : 55 }];
      for (const key of ["ap", "pe"] as const) {
        const point = apsides[key];
        if (!point) continue;
        const marker = view.mapMarker(key)!;
        expect(marker).toBeDefined();
        const projected = new THREE.Vector3(point.x * MAP_SCALE, point.y * MAP_SCALE).project(camera);
        expect(marker.x).toBeCloseTo((1 + projected.x) * width / 2, 4);
        expect(marker.y).toBeCloseTo((1 - projected.y) * height / 2, 4);
        const x = marker.x + marker.labelOffset;
        const y = marker.y + (marker.above ? -28 : 28);
        for (const other of labels) {
          const separate = Math.abs(x - other.x) >= 64 + other.half || Math.abs(y - other.y) >= 26;
          expect(separate, JSON.stringify({ width, key, x, y, other })).toBe(true);
        }
        labels.push({ x, y, half: 64 });
      }
      expect(view.forecast).toBe(forecast);
      expect(reads).toBe(0);
      view.resetFlightVisuals();
    }
    view.dispose();
  });

test("奔月点火时近地点仍在箭体中心，避让边缘的舍入不能让标签闪烁", () => {
  vi.stubGlobal("devicePixelRatio", 1);
  width = 1280;
  height = 720;
  const game = new FlightGame(config, false);
  game.command("EnterLaunch");
  game.command("CloseHelp");
  game.command("KeyA");
  const view = new FlightScene({} as HTMLCanvasElement, config);
  for (let i = 0; i < 1449; i++) game.advance(.1);
  for (let i = 0; i < 30; i++) {
    game.advance(.1);
    const frame = game.frame();
    expect(frame.pilotPhase).toBe("TLI");
    view.update(frame, i / 10);
    const marker = view.mapMarker("pe");
    expect(marker).toBeDefined();
    expect(Math.abs(marker!.labelOffset)).toBeGreaterThan(100);
  }
  view.dispose();
});
