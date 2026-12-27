import { expect, test } from "vitest";
import { CameraMotion, type CameraViewport } from "../src/render/cameraMotion";

const map: CameraViewport = { center: { x: 125, y: -32 }, range: 90, width: 1280, height: 720 };

function under(camera: CameraMotion, x: number, y: number) {
  const view = camera.manualMap ?? { ...map.center, range: map.range };
  return {
    x: view.x + (x - map.width / 2) * view.range / map.height,
    y: view.y - (y - map.height / 2) * view.range / map.height
  };
}

test("火箭缩放以真实时间平滑收敛，连续滚动延续速度，停下后不再请求帧", () => {
  const camera = new CameraMotion();
  camera.zoomBy(1.25, 53, 17);
  expect(camera.moving).toBe(true);
  expect(camera.rocketZoom).toBe(1);
  camera.advance(.064);
  const previous = Math.log(camera.rocketZoom);
  camera.advance(.00001);
  const atInput = Math.log(camera.rocketZoom);
  expect(atInput).toBeGreaterThan(previous);
  camera.zoomBy(1.25, 233, 95);
  camera.advance(.00001);
  expect((Math.log(camera.rocketZoom) - atInput) / (atInput - previous)).toBeCloseTo(1, 2);
  for (let i = 0; i < 15; i++) {
    const before = camera.rocketZoom;
    camera.advance(.01);
    expect(camera.rocketZoom).toBeGreaterThan(before);
    expect(camera.rocketZoom).toBeLessThan(1.25 ** 2);
  }
  camera.advance(.07);
  expect(camera.rocketZoom).toBe(1.25 ** 2);
  expect(camera.moving).toBe(false);
  expect(camera.manualMap).toBeUndefined();
});

test("模拟视角更换滚轮位置时，新指针下的空间点在每一帧都固定", () => {
  const camera = new CameraMotion();
  for (const [x, y, factor] of [[120, 61, 2], [890, 532, 1.25], [700, 234, .25]] as const) {
    const point = under(camera, x, y);
    camera.zoomBy(factor, x, y, map);
    for (let i = 0; i < 5; i++) {
      camera.advance(1 / 60);
      const now = under(camera, x, y);
      expect(now.x).toBeCloseTo(point.x, 11);
      expect(now.y).toBeCloseTo(point.y, 11);
    }
  }
  camera.advance(Infinity);
  expect(camera.manualMap!.range).toBeCloseTo(144, 11);
  expect(camera.rocketZoom).toBe(1);
});

test("拖动即时响应，仍在进行的定点缩放跟随拖动后的像素位置", () => {
  const camera = new CameraMotion();
  const point = under(camera, 900, 265);
  camera.zoomBy(3, 900, 265, map);
  camera.advance(.05);
  const range = camera.manualMap!.range;
  camera.panBy(-125, 47, map);
  expect(camera.manualMap!.range).toBe(range);
  for (const dt of [0, 1 / 60, .05, Infinity]) {
    camera.advance(dt);
    const now = under(camera, 775, 312);
    expect(now.x).toBeCloseTo(point.x, 11);
    expect(now.y).toBeCloseTo(point.y, 11);
  }
  expect(camera.manualMap!.range).toBe(30);
  expect(camera.moving).toBe(false);
});

test("反向输入立即消除旧方向余量，同帧反向滚动不会产生漂移", () => {
  const camera = new CameraMotion();
  camera.zoomBy(2);
  camera.zoomBy(.5);
  expect(camera.moving).toBe(false);
  camera.zoomBy(2);
  camera.advance(.05);
  const zoom = camera.rocketZoom;
  camera.zoomBy(.9);
  camera.advance(.01);
  expect(camera.rocketZoom).toBeLessThanOrEqual(zoom);
  camera.zoomBy(.5);
  const before = camera.rocketZoom;
  camera.advance(.02);
  expect(camera.rocketZoom).toBeLessThan(before);
  camera.advance(Infinity);
  const settled = camera.rocketZoom;
  camera.advance(30);
  expect(camera.rocketZoom).toBe(settled);
  expect(camera.moving).toBe(false);
});

test("视角复位互不影响，重发时同时清空两套镜头和未完成的动作", () => {
  const camera = new CameraMotion();
  camera.zoomBy(1.6);
  camera.panBy(16, -24, map);
  const panned = { ...camera.manualMap };
  expect(panned).toEqual({ x: 123, y: -35, range: 90 });
  camera.advance(Infinity);
  camera.reset(false);
  camera.advance(Infinity);
  expect(camera.manualMap).toEqual(panned);
  expect(camera.rocketZoom).toBe(1);
  camera.zoomBy(1.6);
  camera.zoomBy(1.7, 0, 0, map);
  camera.advance(.06);
  camera.reset(true);
  camera.advance(Infinity);
  expect(camera.manualMap).toBeUndefined();
  expect(camera.rocketZoom).toBe(1.6);
  camera.zoomBy(.8);
  camera.zoomBy(2, 200, 200, map);
  camera.reset();
  expect(camera.moving).toBe(false);
  expect(camera.manualMap).toBeUndefined();
  expect(camera.rocketZoom).toBe(1);
});

test("缩放上下限和无效输入不会让镜头失去可恢复的合法取景", () => {
  const camera = new CameraMotion();
  for (const invalid of [0, -2, NaN, Infinity]) {
    camera.zoomBy(invalid);
    camera.zoomBy(invalid, 30, 90, map);
    camera.panBy(4, 5, { ...map, height: invalid });
  }
  camera.zoomBy(2, Infinity, 90);
  camera.zoomBy(2, 320, 70, { ...map, range: NaN });
  camera.panBy(3, NaN, map);
  camera.panBy(0, 0, map);
  camera.panBy(16, -4);
  expect(camera.manualMap).toBeUndefined();
  expect(camera.moving).toBe(false);
  camera.zoomBy(1e100);
  camera.zoomBy(1e100, 320, 70, map);
  for (const dt of [-Infinity, -1, 0, NaN]) camera.advance(dt);
  expect(camera.rocketZoom).toBe(1);
  expect(camera.manualMap!.range).toBe(90);
  camera.advance(Infinity);
  expect(camera.rocketZoom).toBe(3);
  expect(camera.manualMap!.range).toBe(.004);
  camera.zoomBy(1e-100);
  camera.zoomBy(1e-100, 320, 70, map);
  camera.advance(Infinity);
  expect(camera.rocketZoom).toBeCloseTo(320/120_000_000, 12);
  expect(camera.manualMap!.range).toBe(26_000);
});

test("无效的视口或指针即使在缩放末段也不能引入无穷坐标", () => {
  const camera = new CameraMotion();
  camera.zoomBy(.001, Number.MAX_VALUE, 0, map);
  camera.zoomBy(.5, 600, 400, { ...map, range: Number.MIN_VALUE });
  camera.advance(.05);
  expect(camera.manualMap).toBeUndefined();
  camera.zoomBy(.001, 640, 360, { ...map, range: .004 });
  camera.panBy(Number.MAX_VALUE, 0, map);
  camera.advance(Infinity);
  expect(camera.manualMap).toEqual({ ...map.center, range: 4 });
});

test("连续滚动时按同一时长分帧，火箭倍率、地图范围及中心一致", () => {
  function atRate(hz: number) {
    const camera = new CameraMotion();
    for (let i = 0; i < 5; i++) {
      camera.zoomBy(1.12);
      camera.zoomBy(1.12, 250 + i * 45, 301 - i * 6, map);
      for (let frame = 0; frame < hz / 30; frame++) camera.advance(1 / hz);
    }
    return { ...camera.manualMap!, zoom: camera.rocketZoom };
  }
  const a = atRate(30), b = atRate(120);
  for (const key of ["x", "y", "range", "zoom"] as const) expect(a[key]).toBeCloseTo(b[key], 11);
});

test("按 F 从当前画面平滑回到移动中的轨道，再按 F 不重启动画", () => {
  const camera = new CameraMotion();
  camera.beginFit();
  expect(camera.moving).toBe(false);
  camera.panBy(-320, 80, map);
  const start = camera.manualMap!;
  camera.beginFit();
  expect(camera.fitting && camera.moving).toBe(true);
  expect(camera.manualMap).toEqual(start);
  camera.advanceFit(.075, map);
  const target = { center: { x: 143, y: -11 }, range: map.range };
  camera.advanceFit(.05, target);
  expect(camera.manualMap!.x).toBeCloseTo((start.x + target.center.x) / 2, 9);
  expect(camera.manualMap!.y).toBeCloseTo((start.y + target.center.y) / 2, 9);
  camera.beginFit();
  const final = { center: { x: 152, y: -6 }, range: 200 };
  camera.advanceFit(.124999, final);
  expect(camera.manualMap!.x).toBeCloseTo(final.center.x, 6);
  expect(camera.manualMap!.range).toBeCloseTo(final.range, 6);
  camera.advanceFit(.000001, final);
  expect(camera.manualMap).toBeUndefined();
  expect(camera.moving).toBe(false);
});

test.each([60, 120, 144])("极近视野以 %i Hz 回位时先拉远，途中始终能看到起点或终点", hz => {
  const camera = new CameraMotion();
  camera.panBy(2400, -1200, map);
  camera.zoomBy(1e6, 640, 360, map);
  camera.advance(Infinity);
  const from = camera.manualMap!;
  camera.beginFit();
  for (let frame = 1; frame < hz / 4; frame++) {
    camera.advanceFit(1 / hz, map);
    const { x, y, range } = camera.manualMap!;
    const old = Math.hypot(x - from.x, y - from.y);
    const next = Math.hypot(x - map.center.x, y - map.center.y);
    expect(Number.isFinite(range)).toBe(true);
    expect(Math.min(old, next)).toBeLessThan(range / 2);
    if (frame === 1) {
      expect(range).toBeGreaterThan(from.range);
      expect(old).toBeLessThan(from.range / 100);
    }
  }
  camera.advanceFit(1 / hz, map);
  expect(camera.manualMap).toBeUndefined();
});

test("回位接管未完成的缩放，重新拖动或滚动立即接管当前图幅", () => {
  const camera = new CameraMotion();
  camera.zoomBy(5, 800, 220, map);
  camera.advance(.09);
  const start = camera.manualMap!;
  camera.beginFit();
  camera.advance(.1);
  expect(camera.manualMap).toEqual(start);
  camera.advanceFit(.1, map);
  const partial = camera.manualMap!;
  camera.panBy(-72, 36, map);
  expect(camera.fitting).toBe(false);
  camera.advanceFit(Infinity, map);
  expect(camera.manualMap!.x).toBeCloseTo(partial.x + partial.range * .1, 10);
  expect(camera.manualMap!.y).toBeCloseTo(partial.y + partial.range * .05, 10);
  camera.beginFit();
  camera.advanceFit(.08, map);
  const point = under(camera, 400, 172), range = camera.manualMap!.range;
  camera.zoomBy(1.25, 400, 172, map);
  expect(camera.fitting).toBe(false);
  camera.advance(Infinity);
  expect(camera.manualMap!.range).toBeCloseTo(range / 1.25, 10);
  expect(under(camera, 400, 172).x).toBeCloseTo(point.x, 10);
});

test("镜头回位忽略无效数据，逐帧验收及强制复位直接退出自由模式", () => {
  const camera = new CameraMotion();
  for (const end of ["instant", "reset", "restart"]) {
    camera.panBy(50, 50, map);
    const start = camera.manualMap!;
    camera.beginFit();
    camera.advanceFit(-1, map);
    camera.advanceFit(.3, { center: map.center, range: NaN });
    camera.advanceFit(.1, { center: { x: Number.MAX_VALUE, y: 0 }, range: 1 });
    camera.zoomBy(NaN, 0, 0, map);
    expect(camera.fitting).toBe(true);
    expect(camera.manualMap).toEqual(start);
    if (end === "instant") camera.advanceFit(Infinity, map);
    else if (end === "reset") camera.reset(true);
    else camera.reset();
    expect(camera.manualMap).toBeUndefined();
    expect(camera.moving).toBe(false);
  }
});
