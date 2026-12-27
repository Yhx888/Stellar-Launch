import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
const deck = html.match(/<section class="control-deck"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? "";
const manual = html.slice(html.indexOf('id="help-menu"'));

test("背景、仪表、控制台和菜单都没有颗粒纹理遮罩", () => {
  expect(html.match(/class="[^"]*grain[^"]*"/g)).toBeNull();
  expect(css.match(/(?:grain\.(?:png|svg)|\.paper-grain|feTurbulence)/g)).toBeNull();
});

test("日夜切换时仪表、工具栏和课堂的字色与底色同帧切换，避免过渡中相互抵消", () => {
  const styles = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const blocks = [...styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  for (const selector of [".flight-panel", ".tool-rail button", "#lessons-menu", "#lessons-menu button"]) {
    const rules = blocks.filter(([, names]) => names!.split(",").some(s => s.trim() === selector));
    expect(rules.length, selector).toBeGreaterThan(0);
    for (const [, , body] of rules) {
      expect(body, selector).not.toMatch(/transition(?:-property)?:[^;}]*\b(?:all|color|background)\b/);
    }
  }
});

test("驾驶台按住时回应对应读数，支腿展开状态和四种级段操作均有图形反馈", () => {
  expect(css).toMatch(/\.pitch-gauge:has\([^)]*\.active/);
  expect(css).toMatch(/\.throttle-gauge:has\([^)]*\.active/);
  expect(css).toContain('#gear-button[aria-pressed="true"] .gear-legs');
  expect(deck).toContain('class="gear-legs"');
  for (const [action, icon] of [["点火", "rocket"], ["分级", "chevrons-up-down"], ["关机", "power"], ["重启", "rotate-cw"]]) {
    expect(css).toContain(`#stage-button[data-action="${action}"] [data-lucide="${icon}"]`);
    expect(deck).toContain(`data-lucide="${icon}"`);
  }
});

test("俯仰、油门、点火和支腿都是驾驶台内具有名称和快捷键的独立按钮", () => {
  const keys = {
    "key-left": "ArrowLeft", "key-right": "ArrowRight", "key-up": "ArrowUp", "key-down": "ArrowDown",
    "stage-button": "Space", "gear-button": "G"
  };
  for (const [id, key] of Object.entries(keys)) {
    const button = deck.match(new RegExp('<button id="' + id + '"[^>]*>'))?.[0] ?? "";
    expect(button, id).toContain('aria-keyshortcuts="' + key + '"');
    expect(button, id).toMatch(/aria-label="[^"]+"/);
    expect(button, id).toMatch(/title="[^"]+"/);
  }
  for (const id of ["pitch", "pitch-target", "throttle-value", "throttle-fill", "stage-action", "gear-action"]) {
    expect(deck).toContain('id="' + id + '"');
  }
  expect(deck.match(/<button id="gear-button"[\s\S]*?<\/button>/)?.[0]).toContain("<svg");
  expect(deck).not.toMatch(/<div[^>]*aria-hidden="true"/);
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);
  expect(new Set(ids).size).toBe(ids.length);
});

test("任务、遥测、级段、进近警告、目标和取景共用左侧栏，展开读数可自动排布", () => {
  const left = html.slice(html.indexOf('class="flight-panel"'), html.indexOf('class="tool-rail"'));
  for (const id of ["phase-name", "flight-mode", "mission-clock", "vehicle-mass", "altitude", "lunar-data",
    "gear-warning", "guide-title", "map-legend", "zoom-in", "map-scale", "notice"]) {
    expect(left, id).toContain('id="' + id + '"');
  }
  expect(left.match(/<li data-stage=/g)).toHaveLength(3);
  expect(left).toMatch(/<aside id="lunar-data"[\s\S]*?id="gear-warning"[^>]*hidden/);
  expect(css).toMatch(/\.flight-panel\s*\{[^}]*left:\s*\d+px[^}]*display:\s*(grid|flex)/);
  expect(css).toContain("details[open]");
  expect(css).toContain("#lunar-data:not([hidden])");
});

test("驾驶台上方单独显示俯仰、目标与油门，下方是独立的操作键", () => {
  const split = deck.indexOf('class="deck-keys"');
  expect(split).toBeGreaterThan(0);
  const readings = deck.slice(0,split);
  const keys = deck.slice(split);
  for (const id of ["pitch","pitch-target","throttle-value","throttle-fill"]) {
    expect(readings).toContain('id="'+id+'"');
    expect(keys).not.toContain('id="'+id+'"');
  }
  expect(readings).not.toContain("<button");
  expect(keys.match(/<button /g)).toHaveLength(6);
  expect(css).toMatch(/\.flight-trim\s*\{[^}]*bottom:\s*(?:calc\()?100%/);
  expect(css).toMatch(/\.deck-keys\s*\{[^}]*display:\s*grid/);
});

test("方向区按倒 T 布局，上排加油，下排左转收油右转，腿和发动机分居两侧", () => {
  expect(css).toMatch(/\.deck-keys\s*\{[^}]*grid-template-areas:\s*"legs \. up \. engine"\s*"legs left down right engine"/);
  for (const [id,area] of [["key-left","left"],["key-right","right"],["key-up","up"],["key-down","down"],["gear-button","legs"],["stage-button","engine"]]) {
    expect(css).toContain("#" + id + " { grid-area: " + area + ";");
  }
});

test("底部控制台在三个支持尺寸下居中，左侧留出仪表空间", () => {
  const style = css.match(/\n\.control-deck\s*\{([^}]*)\}/)?.[1] ?? "";
  expect(style).toMatch(/left:\s*50%/);
  expect(style).toMatch(/translate:\s*-50%\s+0/);
  const dimension = (key: string) => Number(style.match(new RegExp(key + ":\\s*(\\d+)px"))?.[1]);
  const width = dimension("width"), height = dimension("height"), inset = dimension("bottom");
  expect(width).toBeGreaterThanOrEqual(400);
  expect(width).toBeLessThanOrEqual(480);
  expect(height).toBeLessThanOrEqual(80);
  expect(inset).toBeGreaterThanOrEqual(14);
  expect(inset).toBeLessThanOrEqual(22);
  for (const w of [1024, 1280, 1440]) expect((w - width) / 2).toBeGreaterThan(254);
});

test("接地后驾驶台让位给返轨、重新发射与首页，课堂结尾不能触发实飞操作", () => {
  const actions = html.match(/<nav class="landing-actions"[\s\S]*?<\/nav>/)?.[0] ?? "";
  for (const id of ["land-recover", "land-restart", "land-home"]) expect(actions).toContain('id="' + id + '"');
  expect(html).toMatch(/<section id="pause-menu"[\s\S]*?id="home-button"/);
  expect(css).toContain('[data-landed="true"] .control-deck');
  expect(css).toContain('[data-landed="true"] .landing-actions');
  expect(css).toContain(':has(#lessons-menu:not([hidden])) .landing-actions');
});

test("飞行手册标明鼠标长按方式、起落架快捷键和末级再次点火操作", () => {
  expect(manual).toContain("<kbd>G</kbd>");
  expect(manual).toMatch(/鼠标.{0,20}按住/);
  expect(manual).toContain("起落架");
  expect(manual).toContain("关机");
  expect(manual).toContain("重启");
});
