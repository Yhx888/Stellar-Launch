import { afterEach, expect, test, vi } from "vitest";
import * as THREE from "three";
import config from "../src/data/rocket.json";
import { FlightGame } from "../src/game/application";
import { EARTH, MOON, moonPosition } from "../src/simulation/physics";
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
    setRenderTarget() {}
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

test("入轨与奔月点火时的两处拱点和大气再入预报都避开飞行曲线", { timeout: 15000 }, () => {
  vi.stubGlobal("devicePixelRatio",1);
  const game = new FlightGame(config, false,"continuous");
  for (const c of ["EnterLaunch","CloseHelp","KeyA"]) game.command(c);
  game.advance(1/60);
  game.command("Burn");
  let frameIndex = 1;
  for (const [index, w, h, key] of [[1751,1024,768,"earth"],[3288,1280,720,"pe"],
    [8763,1440,900,"ap"],[8800,1440,900,"ap"],[9400,1024,768,"arrival"]] as const) {
    width = w;
    height = h;
    while (frameIndex < index) {
      game.advance(1/60);
      frameIndex++;
    }
    const view = new FlightScene({} as HTMLCanvasElement,config);
    view.toggleMapMode();
    const frame = game.frame();
    view.update(frame,index/60);
    const info = view.cameraInfo, ap = view.mapMarker("ap"), pe = view.mapMarker("pe");
    const markers = { ap, pe };
    if (key === "ap" || key === "pe") {
      const mark = markers[key]!;
      expect(mark).toBeDefined();
      const x = mark.x + mark.labelOffset, y = mark.y + mark.labelDy;
      expect.soft(info.overlapsPath(x,y,50,11), index+" 拱点文字被穿过").toBe(false);
      expect.soft(Math.abs(x-width/2) > 300 || y < height-112).toBe(true);
    } else {
      const readings = mapReadings(frame.state,frame.primary,info.follow);
      const tag = mapLayout(info,frame.state,readings,ap,pe).labels[key];
      expect(tag).toBeDefined();
      expect.soft(info.overlapsPath(tag!.x,tag!.y,key==="arrival" ? 66 : 41,9), index+" 标注被穿过").toBe(false);
    }
    view.dispose();
  }
});

test.each([4,5,6,7])("第 %i 课的模拟视角在最小屏幕下也不会把标注塞进选课区", lesson => {
  vi.stubGlobal("devicePixelRatio",1);
  width = 1024;
  height = 768;
  const game = new FlightGame(config,false,"continuous");
  game.command("Lessons");
  game.command("Lesson"+lesson);
  const view = new FlightScene({} as HTMLCanvasElement,config);
  view.lessonMode = true;
  view.toggleMapMode();
  let tested = 0, covered = 0, onPath = 0;
  while (game.running) {
    game.advance(.1);
    if (!game.mapMode) continue;
    const frame = game.frame();
    view.update(frame,game.lessons!.seconds);
    const info = view.cameraInfo, ap = view.mapMarker("ap"), pe = view.mapMarker("pe");
    const layout = mapLayout(info,frame.state,mapReadings(frame.state,frame.primary,info.follow),ap,pe);
    for (const tag of [ap,pe]) if (tag && tag.x + tag.labelOffset > 680 && tag.y + tag.labelDy < 620) covered++;
    for (const tag of Object.values(layout.labels)) {
      const half = tag.text.length > 20 ? 91 : tag.text.length > 11 ? 66 : 45;
      if (tag.x + half > 752 && tag.y < 616) covered++;
      if (info.overlapsPath(tag.x,tag.y,tag.text.startsWith("掠月") ? 80 : half,14)) onPath++;
      tested++;
    }
  }
  expect(tested).toBeGreaterThan(100);
  expect(covered).toBe(0);
  expect(onPath).toBe(0);
  view.dispose();
});

test("奔月阶段未来月球完整越过驾驶台，橙线终点按各自时刻标示接触，关预估即隐藏", () => {
  vi.stubGlobal("devicePixelRatio",1);
  const game = new FlightGame(config,false,"continuous");
  game.command("Lessons");
  game.command("Lesson7");
  for (let i = 0; i < 1092; i++) game.advance(1/60);
  const frame = game.frame();
  expect(frame.primary?.approach?.kind).toBe("flyby");
  expect(frame.burn?.end).toBe("moon-impact");
  const arrival = frame.burn!.samples.at(-1)!;
  for ([width,height] of [[1024,768],[1280,720],[1440,900]] as const) {
    const view = new FlightScene({} as HTMLCanvasElement,config);
    view.toggleMapMode();
    view.update(frame,0);
    const info = view.cameraInfo;
    const scale = info.pixels / info.metres;
    expect(info.burnContact?.x).toBeCloseTo(info.offsetX + scale*arrival.position.x,6);
    expect(info.burnContact?.y).toBeCloseTo(info.offsetY - scale*arrival.position.y,6);
    view.update({ ...frame, burn:undefined },1);
    expect(view.cameraInfo.burnContact).toBeUndefined();
    view.dispose();
  }
  for (let i = 0; i < 200; i++) game.advance(1/60);
  const cruise = game.frame();
  expect(cruise.primary?.approach?.kind).toBe("impact");
  const center = moonPosition(cruise.primary!.approach!.sample.elapsed,"continuous");
  for ([width,height] of [[1024,768],[1280,720],[1440,900]] as const) {
    const view = new FlightScene({} as HTMLCanvasElement,config);
    view.toggleMapMode();
    view.update(cruise,0);
    const info = view.cameraInfo;
    const bottom = info.offsetY - (center.y - MOON.radius)*info.pixels/info.metres;
    expect(bottom).toBeLessThan(height - 138);
    view.dispose();
  }
});

test.each([[5,124,144],[5,226,247],[5,397,414],[5,640,687],[7,986,997],[7,1067,1120]] as const)(
  "第 %i 课第 %i 帧起标注避开未来月球和独立接触点，不在相邻帧来回跳动", (lesson,first,last) => {
    vi.stubGlobal("devicePixelRatio",1);
    const game = new FlightGame(config,false,"continuous");
    game.command("Lessons");
    game.command("Lesson"+lesson);
    for (let i=1; i<first; i++) game.advance(1/60);
    const frames = Array.from({length:last-first+1},() => {
      game.advance(1/60);
      return game.frame();
    });
    const distance = (a: THREE.Vector2Like,b: THREE.Vector2Like) => Math.hypot(a.x-b.x,a.y-b.y);
    for ([width,height] of [[1024,768],[1280,720],[1440,900]] as const) {
      const view = new FlightScene({} as HTMLCanvasElement,config);
      view.lessonMode = true;
      view.toggleMapMode();
      const history: ReturnType<typeof mapLayout>["labels"][] = [];
      const collisions: number[] = [], jumps: string[] = [];
      for (const [i,frame] of frames.entries()) {
        view.update(frame,(first+i)/60);
        const info = view.cameraInfo, disc = info.encounterDisc, contact = info.burnContact;
        const data = mapReadings(frame.state,frame.primary,info.follow);
        const { labels } = mapLayout(info,frame.state,data,view.mapMarker("ap"),view.mapMarker("pe"));
        expect(labels.earth).toBeDefined();
        expect(labels.ship?.text).toContain(data.speedLabel);
        if (data.event) {
          expect(labels.arrival?.text).toBe(data.event.label);
          expect(labels.arrival?.anchor?.x).toBeCloseTo(info.offsetX+data.event.point.x*info.pixels/info.metres,6);
          expect(labels.arrival?.anchor?.y).toBeCloseTo(info.offsetY-data.event.point.y*info.pixels/info.metres,6);
        }
        if (data.impact && data.event !== data.impact) expect(labels.impact?.text).toBe(data.impact.label);
        for (const [key,tag] of Object.entries(labels)) {
          const half = key === "ship" ? 68 : key === "moon" || key === "earth" ?
            tag.text === data[key].label ? 105 : 71 : tag.text.startsWith("掠月") ? 80 : 65;
          if (info.overlapsPath(tag.x,tag.y,half,14)) collisions.push(first+i);
          if (disc && Math.hypot(Math.max(0,Math.abs(tag.x-disc.x)-half),
            Math.max(0,Math.abs(tag.y-disc.y)-12)) < disc.radius+1) collisions.push(first+i);
          if (contact && Math.abs(tag.x-contact.x) < half+6 && Math.abs(tag.y-contact.y) < 18) collisions.push(first+i);
        }
        // 真实落点可跨越整颗地球，读数仍应稳定。
        for (const key of ["earth","arrival"] as const) {
          const a = history.at(-1)?.[key], b = labels[key];
          if (!a || !b || distance(a,b) < 54) continue;
          for (let n=2; n<=4; n++) {
            const before = history.at(-n)?.[key];
            if (before && distance(before,b) < 18) jumps.push(key + (first+i));
          }
        }
        history.push(labels);
      }
      expect.soft(collisions,width+"px 标注遮挡").toEqual([]);
      expect.soft(jumps,width+"px 标注往返").toEqual([]);
      view.dispose();
    }
  }
);

// 圆化时短弧展开为整圈，标注只要有一帧无处安放，读数就会闪烁。
test.each([[5,661],[5,674],[5,762],[6,408],[7,1020],[7,1050],[7,1080]] as const)(
  "第 %i 课第 %i 帧的地月读数紧邻各自天体，给航线、速度和交会事件让位", (lesson,index) => {
    vi.stubGlobal("devicePixelRatio",1);
    const game = new FlightGame(config,false,"continuous");
    game.command("Lessons");
    game.command("Lesson"+lesson);
    for (let i = 0; i < index; i++) game.advance(1/60);
    const frame = game.frame();
    const moon = moonPosition(frame.state.elapsed,frame.state.gravityModel);
    for ([width,height] of [[1024,768],[1280,720],[1440,900]] as const) {
      const view = new FlightScene({} as HTMLCanvasElement, config);
      view.lessonMode = true;
      view.toggleMapMode();
      view.update(frame,index/60);
      const info = view.cameraInfo, scale = info.pixels/info.metres;
      const data = mapReadings(frame.state,frame.primary,info.follow);
      const { labels } = mapLayout(info,frame.state,data,view.mapMarker("ap"),view.mapMarker("pe"));
      expect(labels.ship?.text).toContain(data.speedLabel);
      if (data.event) expect(labels.arrival?.text).toBe(data.event.label);
      if (data.impact !== data.event) expect(labels.impact?.text).toBe(data.impact!.label);
      for (const key of ["earth","moon"] as const) {
        const tag = labels[key]!;
        const name = width + "px " + key;
        expect(tag,name).toBeDefined();
        const half = tag.text === data[key].label ? 105 : 71;
        const x = info.offsetX + (key === "moon" ? moon.x*scale : 0);
        const y = info.offsetY - (key === "moon" ? moon.y*scale : 0);
        const radius = (key === "moon" ? MOON : EARTH).radius*scale;
        expect.soft(info.overlapsPath(tag.x,tag.y,half+3,17),name).toBe(false);
        expect.soft(Math.abs(tag.x-x),name).toBeLessThanOrEqual(36);
        expect.soft(Math.hypot(tag.x-x,tag.y-y)-radius,name).toBeLessThanOrEqual(48);
        for (const other of [labels.ship,labels.arrival,labels.impact]) if (other) {
          expect(Math.abs(tag.y-other.y) >= 29 || Math.abs(tag.x-other.x) >= half+65,name).toBe(true);
        }
      }
      const crowded = mapLayout({ ...info,overlapsPath:()=>true },frame.state,data);
      expect(crowded.labels.earth).toBeUndefined();
      expect(crowded.labels.moon).toBeUndefined();
      expect(crowded.labels.ship?.text).toContain(data.speedLabel);
      if (data.event) expect(crowded.labels.arrival?.text).toBe(data.event.label);
      view.dispose();
    }
  }
);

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
          const y = marker.y + marker.labelDy;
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
