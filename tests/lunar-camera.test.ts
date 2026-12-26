import { expect, test } from "vitest";
import { LunarCameraRoll } from "../src/render/framing";
import { MOON } from "../src/simulation/physics";

test.each([-1, 1])("近月镜头沿 %i 方向横越月心正下方时，旋转量只随真实角位移变化", direction => {
  const roll = new LunarCameraRoll();
  const h = 60_500;
  const radius = MOON.radius + h;
  const before = roll.update(Math.atan2(direction, -radius), h);
  const after = roll.update(Math.atan2(-direction, -radius), h);
  // 过渡区的中点恰好取当地倾角的一半，原来的跳变量接近半圈。
  expect(after - before).toBeCloseTo(direction * Math.atan(1 / radius), 12);
});

test("按月面距离对齐当地水平，切换视角期间持续跟踪，重绘同一帧不漂移", () => {
  const roll = new LunarCameraRoll();
  expect(roll.update(3, 116_000)).toBe(0);
  expect(roll.update(3, 60_500)).toBeCloseTo(1.5, 12);
  roll.update(-3, 60_500);
  const resumed = roll.update(-2.9, 60_500);
  expect(resumed).toBeCloseTo(Math.PI - 1.45, 12);
  expect(roll.update(-2.9, 60_500)).toBe(resumed);
  const aligned = roll.update(-2.9, 6_000);
  expect(Math.cos(aligned + 2.9)).toBeCloseTo(1, 12);
});

test("离开近月区或恢复检查点后，下一次进近独立选择旋转方向", () => {
  const roll = new LunarCameraRoll();
  roll.update(3, 60_500);
  expect(roll.update(-3, 115_000)).toBe(0);
  expect(roll.update(-3, 60_500)).toBeCloseTo(-1.5, 12);
  roll.reset();
  expect(roll.update(3, 60_500)).toBeCloseTo(1.5, 12);
});
