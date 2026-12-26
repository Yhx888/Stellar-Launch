import * as THREE from "three";
import { buildLaunchSite, PIER_HEIGHT } from "./launchSite";
import { planet } from "./planet";
import { buildTide } from "./tide";
import { CameraMotion } from "./cameraMotion";
import { engineFlame, landingGear, lunarOutlines, mapPointer, nozzle, rocketSection } from "./rocket";
import { SEPARATION_SECONDS } from "../simulation/flight";
import type { DetachedStage, FlightState, RocketConfig, Vector2 } from "../simulation/types";
import { MOON, moonPosition } from "../simulation/physics";
import type { SceneFrame } from "../game/prediction";
import { trajectoryFrame } from "./trajectory";
import type { Trajectory } from "../simulation/transfer";
import {
  EARTH_RADIUS, MAP_SCALE, PRINT_UNIT, STAGE_HEIGHTS, STAGE_GAP, flameMountY, launchSiteOpacity, mapApsides,
  LunarCameraRoll, mapArrowScale, mapHeight, rocketLength, rocketPose, rocketVisualCenterY, scaleBar, stageBottomY, separationScale, stageFraming
} from "./framing";
import { launchCameraCenterY, projectScenePoint } from "./projection";
import { OrbitLine, TrailGeometry } from "./lines";

export { predictionTiming } from "../game/prediction";
export * from "./projection";
export * from "./framing";
export * from "./lines";

export function generateStarPositions(): number[] {
  const positions: number[] = [];
  let seed = 1399;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 2300; i++) {
    const radius = i < 700 ? 70 + random() * 170 : 240 + random() * 2760;
    const angle = random() * Math.PI * 2;
    positions.push(Math.cos(angle) * radius, Math.sin(angle) * radius, -18 - random() * 12);
  }
  return positions;
}

export function stageVisibility(stageCount: number, currentStage: number): boolean[] {
  return Array.from({ length: stageCount }, (_, index) => index >= currentStage);
}

const daylightPath = new THREE.Color(0x064863);
const daylightBurn = new THREE.Color(0xcf532c);

export class FlightScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly updateTide = buildTide(this.scene);
  private readonly camera: THREE.OrthographicCamera;
  private readonly lunarRoll = new LunarCameraRoll();
  private follow = 0;
  private readonly rocket = new THREE.Group();
  private readonly flame = engineFlame();
  private readonly nozzle = nozzle();
  private readonly gear = landingGear();
  private readonly mapArrow = mapPointer();
  private readonly launchSite = new THREE.Group();
  private readonly launchMaterials: THREE.Material[] = [];
  private readonly updateSite = buildLaunchSite(this.launchSite, this.launchMaterials);
  private readonly sections: ReturnType<typeof rocketSection>[];
  private readonly outlines: Vector2[][];
  private readonly spent: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly earlier: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly trailGeometry = new TrailGeometry();
  private readonly trail: THREE.Line;
  private readonly incoming = new OrbitLine(0xb9cedc, 0.8);
  private readonly prediction = new OrbitLine(0x91f6ed, 0.96);
  private readonly burnLine = new OrbitLine(0xffb65c, 0.95);
  private readonly referenceArcs = new THREE.Group();
  private moonOrbit!: THREE.Line;
  private readonly encounter = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints(Array.from({ length: 96 }, (_, i) => {
      const angle = Math.PI * 2 * i / 96;
      return new THREE.Vector3(Math.cos(angle), Math.sin(angle), 0);
    })),
    new THREE.LineBasicMaterial({ color: 0xd3eeff, transparent: true, opacity: 0.8, depthTest: false })
  );
  private apsides: ReturnType<typeof mapApsides> = { ap: undefined, pe: undefined };
  private readonly stageMeshes: THREE.Object3D[] = [];
  private lastTrailSample = -1;
  private stars!: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private readonly earthDisc = planet(EARTH_RADIUS, false, () => this.mapMode);
  private readonly moonDisc = planet(MOON.radius * MAP_SCALE, true, () => this.mapMode, () => this.rocketZoom);
  private readonly air = new THREE.Mesh(
    // 辉光按像素到球心的距离计算，径向不需要再切十六圈。
    new THREE.RingGeometry(EARTH_RADIUS, EARTH_RADIUS + 3, 4096, 1),
    new THREE.ShaderMaterial({
      uniforms: { width: { value: 1 }, opacity: { value: 1 } }, depthWrite: false, transparent: true, side: THREE.DoubleSide,
      vertexShader: `varying vec2 p;
        void main(){p=position.xy;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
      fragmentShader: `varying vec2 p;uniform float width, opacity;
        void main(){
          float h=max(0.,length(p)-${EARTH_RADIUS});
          float haze=1.-smoothstep(0.,width,h);
          gl_FragColor=vec4(.66,.94,1.,haze*.32*opacity);
        }`
    })
  );
  private disposed = false;
  private lastStage = 0;
  private viewHeight = 18;
  private readonly motion = new CameraMotion();
  private get rocketZoom() { return this.motion.rocketZoom; }
  private get manualMap() { return this.motion.manualMap; }
  get cameraMoving() { return this.motion.moving; }
  private width = 1;
  private height = 1;
  private pixelRatio = 1;
  private cameraCenter = new THREE.Vector2(0, launchCameraCenterY());
  private renderedFrame?: SceneFrame;
  get forecast() { return this.renderedFrame?.primary; }
  private extension?: { tip: THREE.Vector3; direction: number };
  private lastRenderTime = 0;
  private legendTone = -1;
  private readonly displayedPrediction: THREE.Vector3[] = [];
  mapMode = false;
  burnPreview = false;

  constructor(canvas: HTMLCanvasElement, config: RocketConfig) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
    this.renderer.setClearColor(0x101c32, 0);
    this.camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 500);
    this.camera.position.set(0, 0, 150);
    this.camera.lookAt(0, 0, 0);

    this.createStars();
    this.createEarth();
    this.createMoon();
    this.earthDisc.position.z = -7;
    this.air.position.z = -6;
    this.air.renderOrder = -4;
    this.air.material.forceSinglePass = true;
    this.scene.add(this.earthDisc, this.moonDisc, this.air);
    this.encounter.visible = false;
    this.scene.add(this.encounter);
    this.launchSite.position.y = EARTH_RADIUS;
    this.scene.add(this.launchSite);
    this.sections = config.stages.map(rocketSection);
    this.outlines = lunarOutlines(this.sections, this.gear);
    this.sections.forEach((piece, i) => {
      const stage = new THREE.Group();
      stage.position.y = stageBottomY(i);
      stage.add(piece);
      this.stageMeshes.push(stage);
      this.rocket.add(stage);
    });
    this.gear.position.y = stageBottomY(2);
    this.rocket.add(this.flame, this.gear, this.nozzle);
    const spent = this.sections[0]!;
    this.spent = new THREE.Mesh(spent.geometry, spent.material.clone());
    this.spent.name = "分离级段";
    this.spent.material.transparent = true;
    this.spent.material.depthWrite = false;
    this.spent.renderOrder = 1;
    this.spent.visible = this.mapArrow.visible = false;
    this.earlier = this.spent.clone();
    this.earlier.material = this.spent.material.clone();
    this.earlier.name = "先前分离级段";
    this.scene.add(this.rocket, this.spent, this.earlier, this.mapArrow);
    this.trail = new THREE.Line(this.trailGeometry, new THREE.LineBasicMaterial({ color: 0xf2c66d, transparent: true, opacity: 0.45 }));
    this.trail.position.z = -1;
    this.scene.add(this.trail);
    this.prediction.position.z = 0.2;
    this.burnLine.position.z = 0.1;
    this.scene.add(this.incoming, this.prediction, this.burnLine);
    // 场景完整后一次提交，首次点火和切图时无需再为隐藏的材质创建着色程序。
    this.renderer.compile(this.scene, this.camera);
    this.resize();
  }

  private createStars(): void {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(generateStarPositions(), 3));
    // 正交相机下用固定像素尺寸，避免深空大视野时星星小到不可见
    this.stars = new THREE.Points(geometry, new THREE.PointsMaterial({
      color: 0xe6efff, size: 1.45, sizeAttenuation: false, transparent: true, opacity: 0.42
    }));
    this.stars.renderOrder = -6;
    this.scene.add(this.stars);
  }

  private createMoon(): void {
    const orbitRadius = MOON.orbitRadius * MAP_SCALE;
    const points = Array.from({ length: 193 }, (_, index) => {
      const angle = index / 192 * Math.PI * 2;
      return new THREE.Vector3(Math.cos(angle) * orbitRadius, Math.sin(angle) * orbitRadius, -2.6);
    });
    const geometry = new THREE.BufferGeometry().setFromPoints(points);
    const material = new THREE.LineBasicMaterial({ color: 0xa9c9c7, transparent: true, opacity: 0.09 });
    this.moonOrbit = new THREE.Line(geometry, material);
    this.scene.add(this.moonOrbit);
  }

  private createEarth(): void {
    this.scene.add(this.referenceArcs);

    [8_000, 35_000, 80_000, 150_000].forEach((altitude) => {
      const radius = EARTH_RADIUS + altitude * MAP_SCALE;
      const points = Array.from({ length: 1025 }, (_, index) => {
        const angle = index / 1024 * Math.PI * 2;
        return new THREE.Vector3(Math.cos(angle) * radius, Math.sin(angle) * radius, -1.5);
      });
      const geometry = new THREE.BufferGeometry().setFromPoints(points);
      const material = new THREE.LineBasicMaterial({ color: 0xa9c9c7, transparent: true, opacity: 0.09 });
      this.referenceArcs.add(new THREE.Line(geometry, material));
    });

  }

  private showSeparation(state: FlightState) {
    this.spent.visible = this.earlier.visible = false;
    if (this.mapMode || !(state.detached || state.earlierStage)) return;
    const half = rocketLength(state) * .5 * this.viewHeight * this.rocketZoom / this.height;
    const full = half / stageFraming(state);
    // 快速连按时，二级从当时还未完全放大的宽度开始分离。保留先前一级自己的运动与退场时间。
    const draw = (mesh: typeof this.spent, part: DetachedStage, start: number, size: number) => {
      const scale = size / (rocketVisualCenterY(part.index) - stageBottomY(part.index));
      const base = start + scale * (STAGE_HEIGHTS[part.index]! + STAGE_GAP);
      const dx = (state.position.x - part.position.x) * scale / 10;
      const dy = (state.position.y - part.position.y) * scale / 10;
      const age = state.elapsed - part.releasedAt;
      mesh.visible = age >= 0 && age < SEPARATION_SECONDS;
      mesh.geometry = this.sections[part.index]!.geometry;
      mesh.material.opacity = 1 - THREE.MathUtils.smoothstep(age, 2.4, SEPARATION_SECONDS);
      mesh.rotation.z = part.angle - Math.PI / 2;
      mesh.scale.set(scale, scale, 1);
      mesh.position.set(
        this.cameraCenter.x - dx - base * Math.cos(part.angle),
        this.cameraCenter.y - dy - base * Math.sin(part.angle), 1.6
      );
      // 连续点火的前几帧，喷流止于分离面的上沿。横向错开后恢复完整尾焰。
      const ax = Math.cos(state.angle), ay = Math.sin(state.angle);
      const turn = state.angle - part.angle;
      if (Math.abs(dx*ay - dy*ax + start*Math.sin(turn)) < 1.02 * this.rocket.scale.x) {
        const gap = dx*ax + dy*ay + start*Math.cos(turn) - half - 19*PRINT_UNIT*scale*Math.abs(Math.sin(turn));
        this.flame.scale.y = Math.min(this.flame.scale.y, Math.max(0, gap) / (2.4*this.rocket.scale.y));
      }
      return base;
    };
    let end = half;
    if (state.detached) end = draw(this.spent, state.detached, half, full * separationScale(state.elapsed,state.earlierStage));
    if (state.earlierStage) draw(this.earlier, state.earlierStage, end, full);
  }

  update(input: SceneFrame, elapsed: number, preview = false, cameraDelta = Infinity): void {
    this.motion.advance(cameraDelta);
    const { state, primary, burn } = input;
    const anchor = projectScenePoint(state.position, state.elapsed, true);
    const { x, y } = anchor;
    const moonVisual = projectScenePoint(moonPosition(state.elapsed), state.elapsed, true);
    this.moonDisc.position.set(moonVisual.x, moonVisual.y, 0.45);
    this.flame.visible = state.ignited && state.throttle > 0 && !state.crashed;
    const ignition = Math.min(1, Math.sqrt(state.throttle / .06));
    this.flame.scale.y = .35 * ignition + state.throttle * (.75 + Math.sin(elapsed * 36) * .08);
    this.flame.scale.x = (1 - state.currentStage * .15) * (.4 + .6 * ignition);
    const sky = this.mapMode ? 0 : 1 - THREE.MathUtils.smoothstep(state.altitude, 0, 58_000);
    // 港口只在出发海域。异地再入时保留实际经度处的球面，不能让发射点水线遮住天空。
    const coast = this.mapMode || y <= 0 ? 0 : 1 - THREE.MathUtils.smoothstep(Math.abs(x)/MAP_SCALE, 750, 2400);
    const bay = coast * (1 - THREE.MathUtils.smoothstep(state.altitude, 210, 1_450));
    const siteOpacity = coast * launchSiteOpacity(state.altitude) * (1 - THREE.MathUtils.smoothstep(state.altitude, 270, 980));
    const shell = this.renderer.domElement.parentElement;
    shell?.style.setProperty("--sky", sky.toFixed(3));
    shell?.style.setProperty("--bay", bay.toFixed(3));
    this.earthDisc.visible = bay < 1;
    this.earthDisc.material.uniforms.opacity!.value = 1 - bay;
    this.air.material.uniforms.opacity!.value = 1 - bay;
    this.stars.material.opacity = (1 - sky) * (this.mapMode ? 0.29 : 0.48);
    this.launchSite.visible = siteOpacity > 0;
    const lifting = this.launchSite.visible && state.currentStage === 0 && this.flame.visible && state.prevRadialVel > 0;
    for (const material of this.launchMaterials) material.opacity = siteOpacity;
    this.updateSite(state.altitude, lifting);
    this.nozzle.visible = state.currentStage > 0;
    this.nozzle.position.y = stageBottomY(state.currentStage);
    if (state.currentStage !== this.lastStage) {
      if (state.currentStage < this.lastStage) this.resetFlightVisuals();
      stageVisibility(this.stageMeshes.length, state.currentStage).forEach((visible, index) => {
        const stage = this.stageMeshes[index];
        if (stage) stage.visible = visible;
      });
      this.lastStage = state.currentStage;
    }

    if (!primary) {
      this.prediction.visible = this.incoming.visible = this.encounter.visible = this.burnLine.visible = false;
      this.apsides = { ap: undefined, pe: undefined };
      this.displayedPrediction.length = 0;
      this.extension = undefined;
    } else if (state !== this.renderedFrame?.state || this.forecast !== primary || this.renderedFrame.burn !== burn) {
      const frame = trajectoryFrame(state, primary);
      this.follow = frame.follow;
      const origin = this.mapMode ? this.manualMap : undefined;
      const arrival = primary.approach && frame.epoch(primary.approach.sample.elapsed);
      const forward = frame.forward;
      const behind = frame.backward(primary.behind);
      this.apsides = mapApsides(forward.concat(behind), state.orbit);
      const bright = THREE.MathUtils.smoothstep(sky, .45, .75);
      const tone = this.mapMode ? 2 : bright;
      if (tone !== this.legendTone) {
        this.legendTone = tone;
        const path = this.prediction.material.color.setHex(this.mapMode ? 0xe4f9ed : 0xa9fff4).lerp(daylightPath, bright);
        const thrust = this.burnLine.material.color.setHex(0xffb65c).lerp(daylightBurn, bright);
        shell?.style.setProperty("--path-ink", "#" + path.getHexString());
        shell?.style.setProperty("--burn-ink", "#" + thrust.getHexString());
        shell?.style.setProperty("--swatch", bright > .74 ? "#e0eee7" : "#132639");
      }
      this.prediction.material.opacity = this.mapMode ? .93 : .91;
      this.prediction.material.linewidth = this.mapMode ? 1.65 : 1.34;
      this.incoming.material.color.copy(this.prediction.material.color);
      this.incoming.material.linewidth = this.mapMode ? 1.38 : 1.15;
      this.incoming.material.opacity = this.mapMode ? .76 : .55;
      this.displayedPrediction.length = 0;
      this.displayedPrediction.push(...this.prediction.project(forward, origin));
      this.extension = undefined;
      if (["range", "time", "budget"].includes(primary.end) && this.displayedPrediction.length > 1) {
        const tip = this.displayedPrediction.at(-1)!, previous = this.displayedPrediction.at(-2)!;
        this.extension = { tip, direction: Math.atan2(previous.y - tip.y, tip.x - previous.x) };
      }
      this.displayedPrediction.push(...this.incoming.project(behind, origin));
      const powered = burn && frame.follow ? trajectoryFrame(state, burn, frame.follow).forward : burn?.points;
      // 接近径向飞行时两条线重合，加宽后层露出橙边，中心线仍精确通过预测点。
      if (powered) {
        const { position: p, velocity: v } = state;
        const lateral = Math.abs(p.x * v.y - p.y * v.x) / Math.hypot(p.x, p.y);
        const radial = 1 - THREE.MathUtils.smoothstep(lateral, 1, 20);
        this.burnLine.material.linewidth = this.prediction.material.linewidth + 2.2 * radial;
      }
      this.displayedPrediction.push(...this.burnLine.project(powered ?? [], origin));

      this.encounter.visible = arrival !== undefined && arrival - state.elapsed > 1;
      if (arrival !== undefined) {
        const future = projectScenePoint(moonPosition(arrival), arrival, true);
        const radius = MOON.radius * MAP_SCALE;
        this.encounter.position.copy(future);
        this.encounter.scale.setScalar(radius);
      }
    }
    const previous = this.renderedFrame?.state;
    const delta = THREE.MathUtils.clamp(elapsed - this.lastRenderTime, 0, 0.1);
    this.lastRenderTime = elapsed;
    this.renderedFrame = input;

    const { width, height } = this;
    const aspect = width / height;
    let coastLine = 0;
    if (this.mapMode) {
      const fitting = this.motion.fitting;
      const range = !fitting && this.manualMap ? this.manualMap.range : mapHeight(state, anchor, this.displayedPrediction,
        width, height, fitting ? undefined : previous, this.viewHeight, delta);
      if (fitting) this.motion.advanceFit(cameraDelta, { center: anchor, range });
      const fixed = this.manualMap;
      this.viewHeight = fixed?.range ?? range;
      this.cameraCenter.set(fixed?.x ?? anchor.x, fixed?.y ?? anchor.y);
      if (fixed || fitting) {
        this.prediction.rebase(this.cameraCenter);
        this.incoming.rebase(this.cameraCenter);
        this.burnLine.rebase(this.cameraCenter);
      }
      this.rocket.visible = false;
      const arrowScale = mapArrowScale(this.viewHeight);
      this.mapArrow.scale.setScalar(arrowScale);
      this.mapArrow.position.set(anchor.x, anchor.y, 2.5);
      this.mapArrow.rotation.z = state.angle - Math.PI / 2;
      this.mapArrow.visible = true;
    } else {
      const pose = rocketPose(state, anchor, moonVisual, height, this.outlines[state.currentStage]!);
      const { padUnit, scale } = pose;
      this.viewHeight = pose.viewHeight / this.rocketZoom;
      this.launchSite.scale.set(padUnit, padUnit, 1);
      this.flame.scale.y = Math.min(this.flame.scale.y, pose.maxFlame);
      this.cameraCenter.set(pose.x, pose.y);
      this.rocket.position.set(pose.originX, pose.originY, 2.1);
      this.rocket.rotation.z = state.angle - Math.PI / 2;
      this.rocket.scale.set(scale, scale, THREE.MathUtils.clamp(scale, 0.02, 12));
      if (preview) {
        // 首页把台基放在水面上方。实际驾驶始终使用 rocketPose 的几何中心。
        this.viewHeight = padUnit * PRINT_UNIT * Math.max(900, 1390 / aspect);
        const level = EARTH_RADIUS - PIER_HEIGHT * padUnit;
        this.cameraCenter.set((.5 - 974/1440) * this.viewHeight * aspect, level + (575/900 - .5) * this.viewHeight);
      }
      if (bay > 0) {
        // 水线和日轮取自与单拱一致的侧视投影。驾驶时日轮退向远方，让箭体始终清楚可见。
        const horizon = .5 + (this.cameraCenter.y - EARTH_RADIUS) / this.viewHeight;
        const pier = PIER_HEIGHT * padUnit / this.viewHeight;
        coastLine = horizon + pier;
        shell?.style.setProperty("--coast-scale", (horizon / .59).toFixed(5));
        shell?.style.setProperty("--pier-depth", pier.toFixed(5));
        const drop = -Math.expm1(-state.altitude / 640);
        const radius = preview ? 269 * padUnit * PRINT_UNIT * height / this.viewHeight : .304 * height * this.rocketZoom;
        const px = preview ? 974/1440 * width : width/2;
        const py = preview ? coastLine * height - 217/269 * radius : (.5 + (-.083 + .31*drop)*this.rocketZoom) * height;
        shell?.style.setProperty("--sun-x", px.toFixed(3) + "px");
        shell?.style.setProperty("--sun-y", py.toFixed(3) + "px");
        shell?.style.setProperty("--sun-radius", radius.toFixed(3) + "px");
        shell?.style.setProperty("--shore-drop", drop.toFixed(4));
      }
      if (sky > 0) {
        // 云层视差只取决于高度与实际水平位移，暂停和恢复不会改变同一位置的构图。
        const rise = Math.log1p(Math.max(0, state.altitude) / 1250);
        const shift = -.23 * Math.tanh(x * 2 / pose.viewHeight);
        shell?.style.setProperty("--cloud-rise", rise.toFixed(4));
        shell?.style.setProperty("--cloud-shift", shift.toFixed(4));
      }
      this.rocket.visible = true;
      this.mapArrow.visible = false;
    }
    this.trail.visible = !state.landed && !this.mapMode;
    if (this.trail.visible && state.altitude > 50) {
      const sample = Math.floor(elapsed * 30);
      this.trailGeometry.track(state, moonVisual, primary ? this.follow : 0, this.viewHeight,
        sample !== this.lastTrailSample, this.trail.position);
      this.lastTrailSample = sample;
    }
    this.showSeparation(state);
    this.flame.position.y = flameMountY(STAGE_HEIGHTS, state.currentStage, this.flame.scale.y);
    this.earthDisc.material.uniforms.extent!.value = this.viewHeight / EARTH_RADIUS;
    const lunarRadius = MOON.radius * MAP_SCALE;
    const clearance = (Math.hypot(x - moonVisual.x, y - moonVisual.y) - lunarRadius) / MAP_SCALE;
    // 末段在同一个二维平面里逐渐转到当地水平。地图保持地心惯性方向。
    const tilt = Math.atan2(moonVisual.x - x, y - moonVisual.y);
    const roll = this.lunarRoll.update(tilt,clearance);
    this.camera.rotation.z = this.mapMode ? 0 : roll;
    const horizon = clearance < state.altitude
      ? .5 + (Math.hypot(this.cameraCenter.x-moonVisual.x,this.cameraCenter.y-moonVisual.y)-lunarRadius) / this.viewHeight
      : coastLine;
    const arch = this.mapMode ? 0 : 1 - THREE.MathUtils.smoothstep(clearance, 230, 550);
    shell?.style.setProperty("--lunar-arch", String(arch));
    if (arch > 0) {
      // 月岩图中脚下地平线在 416 / 720 处，低矮的屏幕也要让两侧峡谷延伸至底边。
      const artHeight = Math.max(height / 2 - 56, height * (1 - horizon)) * 720 / 304;
      shell?.style.setProperty("--arch-height", artHeight.toFixed(2) + "px");
      shell?.style.setProperty("--arch-top", (height * horizon - artHeight * 416 / 720).toFixed(2) + "px");
    }
    const unit = PRINT_UNIT * this.launchSite.scale.x * height / this.viewHeight;
    this.updateTide(width, height, this.pixelRatio, horizon, state.altitude, clearance, this.mapMode, preview, unit, coast);
    this.gear.visible = !this.mapMode && state.currentStage === 2 && clearance < 3200;
    if (this.gear.visible) this.gear.scale.x = 1 - THREE.MathUtils.smoothstep(clearance, 450, 3200);
    this.moonDisc.material.uniforms.extent!.value = this.viewHeight / lunarRadius;
    const lander = this.moonDisc.material.uniforms.lander!.value as THREE.Vector2;
    if (this.mapMode) lander.set(2, 2);
    else lander.set((x - moonVisual.x) / lunarRadius, (y - moonVisual.y) / lunarRadius);
    this.air.visible = bay < 1 && state.altitude * MAP_SCALE < 2 * this.viewHeight;
    this.air.material.uniforms.width!.value = Math.min(.66, this.viewHeight * .034);
    this.referenceArcs.visible = !this.mapMode && this.viewHeight < 60 && bay === 0;
    this.updateCameraBounds();
    this.renderer.render(this.scene, this.camera);
  }

  resize = (): void => {
    const canvas = this.renderer.domElement;
    this.width = Math.max(1, canvas.clientWidth);
    this.height = Math.max(1, canvas.clientHeight);
    this.pixelRatio = Math.min(devicePixelRatio, 2);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(this.width, this.height, false);
    this.updateCameraBounds();
  };

  private readonly overlapsPath = (x: number, y: number, w: number, h: number): boolean => {
    if (!this.mapMode) return false;
    const scale = this.viewHeight / this.height;
    const u = (x - this.width/2)*scale + this.cameraCenter.x;
    const v = (this.height/2 - y)*scale + this.cameraCenter.y;
    return this.prediction.crossesBox(u,v,w*scale,h*scale) || this.incoming.crossesBox(u,v,w*scale,h*scale)
      || this.burnLine.crossesBox(u,v,w*scale,h*scale);
  };

  get cameraInfo() {
    return {
      ...scaleBar(this.height, this.viewHeight),
      width: this.width, height: this.height, follow: this.follow, overlapsPath: this.overlapsPath,
      free: this.mapMode && !!this.manualMap,
      zoom: this.rocketZoom,
      offsetX: this.width/2 - this.cameraCenter.x * this.height/this.viewHeight,
      offsetY: this.height/2 + this.cameraCenter.y * this.height/this.viewHeight
    };
  }

  private get mapViewport() {
    if (this.mapMode) return { center: this.cameraCenter, range: this.viewHeight, width: this.width, height: this.height };
  }

  zoomBy(factor: number, x = this.width / 2, y = this.height / 2): void {
    this.motion.zoomBy(factor, x, y, this.mapViewport);
  }

  panBy(dx: number, dy: number): void {
    this.motion.panBy(dx, dy, this.mapViewport);
  }

  resetCamera(): void {
    if (this.mapMode) this.motion.beginFit();
    else this.motion.reset(false);
  }

  toggleMapMode(): void {
    if (this.motion.fitting) this.motion.reset(true);
    this.mapMode = !this.mapMode;
    this.renderedFrame = undefined;
    this.lastTrailSample = -1;
    this.trailGeometry.reset();
  }

  toggleBurnPreview(): void {
    this.burnPreview = !this.burnPreview;
  }

  private labelVisible(x: number, y: number): boolean {
    const { width, height } = this;
    const side = width < 1360 ? 278 : 386;
    return x >= side - 1 && x <= width - side + 1 && y >= 134 && y <= height - 56;
  }

  get extensionMarker() {
    if (!this.mapMode || !this.extension) return;
    const { tip, direction } = this.extension;
    const scale = this.height / this.viewHeight;
    return {
      x: this.width / 2 + (tip.x - this.cameraCenter.x) * scale,
      y: this.height / 2 - (tip.y - this.cameraCenter.y) * scale,
      direction
    };
  }

  get encounterMarker(): Vector2 | undefined {
    if (!this.encounter.visible) return;
    const center = this.screenPoint(this.encounter.position.x, this.encounter.position.y);
    const x = center.x, y = center.y + this.encounter.scale.x * this.height / this.viewHeight;
    if (this.labelVisible(x, y)) return { x, y };
  }

  private screenPoint(x: number, y: number) {
    const c = Math.cos(this.camera.rotation.z), s = Math.sin(this.camera.rotation.z);
    const dx = x - this.cameraCenter.x, dy = y - this.cameraCenter.y;
    const ratio = this.height / this.viewHeight;
    return { x: this.width/2 + (c*dx + s*dy)*ratio, y: this.height/2 + (s*dx - c*dy)*ratio };
  }

  mapMarker(key: "ap" | "pe"): (Vector2 & { labelOffset: number; above: boolean }) | undefined {
    const point = this.apsides[key];
    const state = this.renderedFrame?.state;
    if (!point || !state) return;
    const scale = this.height / this.viewHeight;
    const { x, y } = this.screenPoint(point.x * MAP_SCALE, point.y * MAP_SCALE);
    if (!this.labelVisible(x, y)) return;
    // 交会优先，其次是远地点。固定的 12px 字号允许按最长读数预留宽度，不必逐帧测量 DOM。
    const encounter = this.encounterMarker;
    const ap = key === "pe" ? this.mapMarker("ap") : undefined;
    const ship = this.mapMode ? this.screenPoint(this.mapArrow.position.x,this.mapArrow.position.y)
      : { x: this.width/2, y: this.height/2 };
    const dx = x - ship.x;
    const angle = state.angle - this.camera.rotation.z;
    const half = this.mapMode ? 10 : (rocketVisualCenterY(state.currentStage) - stageBottomY(state.currentStage))
      * this.rocket.scale.x * scale;
    const side = this.mapMode ? 6 : (state.currentStage === 0 ? 39 : 19)*PRINT_UNIT*this.rocket.scale.x*scale;
    const clearX = 74 + half*Math.abs(Math.cos(angle)) + side*Math.abs(Math.sin(angle));
    const clearY = 18 + half*Math.abs(Math.sin(angle)) + side*Math.abs(Math.cos(angle));
    const margin = this.width < 1360 ? (y > this.height - 225 ? 342 : 310) : 404;
    // 近圆轨道先在环外排字，给地球和飞船留出空间。
    const earth = this.mapMode && state.orbit.stable ? this.screenPoint(0,0) : undefined;
    const outside = earth ? Math.sign(x-earth.x) * THREE.MathUtils.smoothstep(
      Math.abs(x-earth.x)/Math.max(.001, Math.hypot(x-earth.x,y-earth.y)), .1, .74
    ) : 0;
    const preferAbove = y <= (earth?.y ?? this.height/2);
    let fallback;
    for (let i = 0; i < 6; i++) {
      const above = preferAbove === (i % 2 === 0);
      const labelY = y + (above ? -28 : 28);
      if (labelY < 130) continue;
      const nearShip = Math.abs(labelY - ship.y) < clearY;
      const shift = nearShip && Math.abs(dx) < clearX ? clearX + 2 : 0;
      const offset = outside ? outside * (i < 2 ? 80 : i < 4 ? 0 : -80)
        : Math.sign(dx || 1) * (i < 2 ? shift : (i < 4 ? -1 : 1)*Math.max(100,shift));
      const labelX = THREE.MathUtils.clamp(x + offset, margin, this.width - margin);
      if (nearShip && Math.abs(labelX - ship.x) < clearX) continue;
      if (encounter && Math.abs(labelX - encounter.x) < 128 && Math.abs(labelY - (encounter.y + 20)) < 30) continue;
      if (ap && Math.abs(labelX - (ap.x + ap.labelOffset)) < 140 && Math.abs(labelY - (ap.y + (ap.above ? -28 : 28))) < 30) continue;
      const marker = { x, y, above, labelOffset: labelX - x };
      if (!this.overlapsPath(labelX,labelY,66,16)) return marker;
      fallback ??= marker;
    }
    return fallback;
  }

  resetFlightVisuals(): void {
    this.lunarRoll.reset();
    this.motion.reset();
    this.lastTrailSample = -1;
    this.trailGeometry.reset();
    this.displayedPrediction.length = 0;
    this.renderedFrame = undefined;
    this.extension = undefined;
    this.lastStage = 0;
    this.stageMeshes.forEach((stage) => { stage.visible = true; });
    this.mapArrow.visible = false;
  }

  private updateCameraBounds(): void {
    const aspect = this.width / this.height;
    const halfHeight = this.viewHeight / 2;
    this.camera.left = -halfHeight * aspect;
    this.camera.right = halfHeight * aspect;
    this.camera.top = halfHeight;
    this.camera.bottom = -halfHeight;
    this.camera.position.x = this.cameraCenter.x;
    this.camera.position.y = this.cameraCenter.y;
    this.camera.updateProjectionMatrix();
  }

  /** 仅在本机逐帧验收时读取渲染结果，正常绘制不扫描轨迹。 */
  inspectFrame(state: FlightState) {
    const { width, height } = this;
    let centerError = 0, lengthError = 0, mapExtent = 0;
    if (this.mapMode) {
      for (const point of this.displayedPrediction) {
        mapExtent = Math.max(mapExtent, Math.abs(point.x - this.camera.position.x) / this.camera.right,
          Math.abs(point.y - this.camera.position.y) / this.camera.top);
      }
    } else {
      const project = (y: number) => this.rocket.localToWorld(new THREE.Vector3(0, y, 0)).project(this.camera);
      const center = project(rocketVisualCenterY(state.currentStage));
      const nose = project(2 * rocketVisualCenterY(0));
      const nozzle = project(stageBottomY(state.currentStage));
      centerError = Math.hypot(center.x * width, center.y * height) / 2;
      lengthError = Math.abs(Math.hypot((nose.x - nozzle.x) * width, (nose.y - nozzle.y) * height) / 2 - rocketLength(state)*this.rocketZoom);
    }
    const active = state.altitude > 0 && !state.landed && !state.crashed;
    const inertial = (path?: Trajectory) => path?.end === "earth-impact" || path?.end === "closed" || path?.end === "range";
    const primary = this.forecast, burn = this.renderedFrame?.burn;
    const error = active ? Math.max(
      this.prediction.inspectPath(this.camera, inertial(primary) ? primary?.points : undefined),
      this.incoming.inspectPath(this.camera, inertial(primary) ? primary?.behind : undefined),
      this.burnLine.inspectPath(this.camera, inertial(burn) ? burn?.points : undefined)
    ) : 0;
    const { render, memory } = this.renderer.info;
    return {
      frame: render.frame, geometries: memory.geometries,
      loss: this.renderer.getContext().isContextLost() || render.triangles === 0,
      stale: state !== this.renderedFrame?.state,
      missing: active && (!this.prediction.visible || !Number.isFinite(error)),
      pathError: Number.isFinite(error) ? error * height / this.viewHeight : 0,
      centerError, lengthError, mapExtent
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const resources = new Set<{ dispose(): void }>();
    this.scene.traverse(object => {
      if (object instanceof THREE.Mesh || object instanceof THREE.Points || object instanceof THREE.Line) {
        resources.add(object.geometry);
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) resources.add(material);
      }
    });
    for (const resource of resources) resource.dispose();
    this.scene.clear();
    this.renderer.dispose();
  }
}
