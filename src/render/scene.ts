import * as THREE from "three";
import { buildLaunchSite, DECK, flatShadow, PIER_HEIGHT } from "./launchSite";
import { planet } from "./planet";
import { buildClouds, buildPlume } from "./clouds";
import { buildMoonSite } from "./moonSite";
import { ComicStage, EYE_LIFT, type Backdrop } from "./comic";
import { asSolid, LIGHT, shadowMaterial, toonMesh } from "./toon";
import { buildStarfield } from "./starfield";
import { CameraMotion, type CameraViewport } from "./cameraMotion";
import { engineFlame, landingGear, lunarOutlines, mapPointer, nozzle, rocketSection } from "./rocket";
import { landingGearExtension, SEPARATION_SECONDS } from "../simulation/flight";
import type { DetachedStage, FlightState, RocketConfig, Vector2 } from "../simulation/types";
import { MOON, moonPosition } from "../simulation/physics";
import type { SceneFrame } from "../game/prediction";
import { poweredTrajectory, trajectoryFrame } from "./trajectory";
import type { Trajectory } from "../simulation/transfer";
import {
  EARTH_RADIUS, MAP_SCALE, MODEL_SCALE, PRINT_UNIT, ROCKET_VIEW_HEIGHT, STAGE_HEIGHTS, STAGE_GAP,
  daylightOpacity, flameMountY, labelFits, mapApsides, LunarCameraRoll, mapArrowScale,
  mapHeight, rocketLength, rocketPose, rocketVisualCenterY, scaleBar, stageBottomY
} from "./framing";
import { launchCameraCenterY, projectScenePoint } from "./projection";
import { FORECAST_CAPACITY, OrbitLine, TrailLine } from "./lines";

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

function openEnd(path: Trajectory | undefined, points: readonly THREE.Vector3[]) {
  if (!path || points.length < 2 || !["range","time","budget"].includes(path.end)) return;
  const tip = points.at(-1)!, previous = points.at(-2)!;
  return { tip, direction: Math.atan2(previous.y-tip.y,tip.x-previous.x) };
}

// 比较同一参考系内的近端切向。低推力或径向飞行时两色仍可分辨。
function matchingDirections(a: readonly Vector2[], b: readonly Vector2[]) {
  if (a.length < 2 || b.length < 2) return 0;
  const x = a[1]!.x-a[0]!.x, y = a[1]!.y-a[0]!.y;
  const u = b[1]!.x-b[0]!.x, v = b[1]!.y-b[0]!.y;
  const span = Math.hypot(x,y)*Math.hypot(u,v);
  if (x*u + y*v < 0 || !span) return 0;
  return 1-THREE.MathUtils.smoothstep(Math.abs(x*v-y*u)/span, .006, .026);
}

const daylightPath = new THREE.Color(0x064863);
const daylightBurn = new THREE.Color(0xcf532c);
const daylightTrail = new THREE.Color(0xad701a);

export class FlightScene {
  lessonMode = false;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly comic = new ComicStage();
  private readonly calm = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
  private readonly clouds = buildClouds();
  private readonly plume = buildPlume();
  private readonly moonSite = buildMoonSite();
  private readonly shadow = new THREE.Group();
  private readonly townShadow: THREE.Mesh;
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
  private readonly spent: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly earlier: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  // 为 64 倍速飞完一圈后重新入镜的旧弧段保留足够分辨率。
  private readonly trail = new TrailLine(2048);
  private readonly incoming = new OrbitLine(0xb9cedc, 0.8);
  private readonly prediction = new OrbitLine(0x91f6ed, 0.96, FORECAST_CAPACITY);
  private readonly burnLine = new OrbitLine(0xffb65c, 0.95, FORECAST_CAPACITY);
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
  private labelPlacement: Partial<Record<"ap" | "pe", Vector2 & { labelOffset: number; labelDy: number }>> = {};
  private readonly stageMeshes: THREE.Object3D[] = [];
  private readonly updateStars = buildStarfield(this.scene, generateStarPositions());
  private readonly earthDisc = planet(EARTH_RADIUS, false);
  private readonly moonDisc = planet(MOON.radius * MAP_SCALE, true);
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
          gl_FragColor=vec4(mix(vec3(.74,.62,.96),vec3(.72,.95,1.),haze),haze*.42*opacity);
        }`
    })
  );
  private disposed = false;
  private lastStage = 0;
  private encounterAhead = false;
  private viewHeight = 18;
  private readonly motion = new CameraMotion();
  // M 与紧接着的操作可能落在两帧之间。新视角还没有参考尺度时，只暂存镜头指令。
  private readonly pendingMap: ((view: CameraViewport) => void)[] = [];
  private readonly pendingRocket: ((state: FlightState) => void)[] = [];
  private get rocketZoom() { return this.motion.rocketZoom; }
  private get manualMap() { return this.motion.manualMap; }
  get cameraMoving() {
    return this.motion.moving || (this.mapMode ? this.pendingMap : this.pendingRocket).length > 0;
  }
  private width = 1;
  private height = 1;
  private pixelRatio = 1;
  private cameraCenter = new THREE.Vector2(0, launchCameraCenterY());
  private renderedFrame?: SceneFrame;
  get forecast() { return this.renderedFrame?.primary; }
  private extension?: { tip: THREE.Vector3; direction: number };
  private burnExtension?: { tip: THREE.Vector3; direction: number };
  private lastRenderTime = 0;
  private frames = 0;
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

    this.createEarth();
    this.createMoon();
    this.earthDisc.position.z = -7;
    this.air.position.z = -6;
    this.air.renderOrder = -4;
    this.air.material.forceSinglePass = true;
    this.scene.add(this.earthDisc, this.moonDisc, this.air);
    this.encounter.visible = this.encounterAhead;
    this.scene.add(this.encounter);
    for (const group of [this.launchSite, this.clouds.group, this.plume.mesh]) {
      group.position.y = EARTH_RADIUS;
      group.scale.setScalar(MODEL_SCALE);
      this.scene.add(group);
    }
    this.scene.add(this.moonSite.group);
    this.sections = config.stages.map(rocketSection);
    this.outlines = lunarOutlines(this.sections);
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
    this.spent = toonMesh("分离级段", spent.geometry, spent.material.clone());
    this.spent.visible = this.mapArrow.visible = false;
    this.earlier = toonMesh("先前分离级段", spent.geometry, spent.material.clone());
    this.earlier.visible = false;
    this.scene.add(this.rocket, this.spent, this.earlier, this.mapArrow);
    // 投影复用箭体和建筑的网格，只把顶点沿日光压到地面。
    const shade = shadowMaterial();
    this.sections.forEach((piece, i) => {
      const part = asSolid(new THREE.Mesh(piece.geometry, shade), "箭影");
      part.position.y = stageBottomY(i);
      this.shadow.add(part);
    });
    const struts = this.gear.children[0] as THREE.InstancedMesh;
    const legs = asSolid(new THREE.InstancedMesh(struts.geometry, shade, struts.count), "腿影");
    legs.instanceMatrix = struts.instanceMatrix;
    legs.position.y = stageBottomY(2);
    this.shadow.add(legs);
    this.shadow.matrixAutoUpdate = false;
    this.scene.add(this.shadow);
    const town = this.launchSite.getObjectByName("港口建筑") as THREE.Mesh;
    this.townShadow = asSolid(new THREE.Mesh(town.geometry, shadowMaterial(DECK)), "建筑投影");
    this.townShadow.matrixAutoUpdate = false;
    flatShadow(LIGHT, .025, this.townShadow.matrix);
    this.launchSite.add(this.townShadow);
    this.scene.add(this.trail);
    this.prediction.position.z = 0.2;
    this.burnLine.position.z = 0.1;
    this.scene.add(this.incoming, this.prediction, this.burnLine);
    // 场景完整后一次提交，首次点火和切图时无需再为隐藏的材质创建着色程序。
    this.renderer.compile(this.scene, this.camera);
    this.renderer.compile(this.scene, this.comic.camera);
    this.renderer.compile(this.comic.scene, this.comic.camera);
    this.resize();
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
    const scale = MODEL_SCALE;
    const half = (rocketVisualCenterY(state.currentStage) - stageBottomY(state.currentStage)) * scale;
    // 级间接缝按模型长度定位，分离物和主箭的相对位移与轨迹使用相同的米制比例。
    const draw = (mesh: typeof this.spent, part: DetachedStage, start: number) => {
      const base = start + scale * (STAGE_HEIGHTS[part.index]! + STAGE_GAP);
      const dx = (state.position.x - part.position.x) * MAP_SCALE;
      const dy = (state.position.y - part.position.y) * MAP_SCALE;
      const age = state.elapsed - part.releasedAt;
      mesh.visible = age >= 0 && age < SEPARATION_SECONDS;
      mesh.geometry = this.sections[part.index]!.geometry;
      mesh.material.opacity = 1 - THREE.MathUtils.smoothstep(age, 2.4, SEPARATION_SECONDS);
      mesh.rotation.z = part.angle - Math.PI / 2;
      mesh.scale.setScalar(scale);
      mesh.position.set(
        this.cameraCenter.x - dx - base * Math.cos(part.angle),
        this.cameraCenter.y - dy - base * Math.sin(part.angle), 0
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
    if (state.detached) end = draw(this.spent, state.detached, half);
    if (state.earlierStage) draw(this.earlier, state.earlierStage, end);
  }

  update(input: SceneFrame, elapsed: number, preview = false, cameraDelta = Infinity): void {
    const { state, primary, burn } = input;
    if (this.pendingRocket.length) {
      for (const apply of this.pendingRocket) apply(state);
      this.pendingRocket.length = 0;
    }
    if (!this.mapMode || !this.pendingMap.length) this.motion.advance(cameraDelta);
    const anchor = projectScenePoint(state.position, state.elapsed, true);
    const { x, y } = anchor;
    const moonVisual = projectScenePoint(moonPosition(state.elapsed, state.gravityModel), state.elapsed, true);
    this.moonDisc.position.set(moonVisual.x, moonVisual.y, 0.45);
    const lunarRadius = MOON.radius * MAP_SCALE;
    const clearance = (Math.hypot(x - moonVisual.x, y - moonVisual.y) - lunarRadius) / MAP_SCALE;
    const tilt = Math.atan2(moonVisual.x - x, y - moonVisual.y);
    const extension = landingGearExtension(state, clearance);
    this.gear.visible = !this.mapMode && extension > 0;
    this.gear.setExtension(extension, clearance, state.angle - Math.PI / 2 - tilt);
    this.flame.visible = state.ignited && state.throttle > 0 && !state.crashed;
    const ignition = Math.min(1, Math.sqrt(state.throttle / .06));
    this.flame.scale.y = .35 * ignition + state.throttle * (.75 + Math.sin(elapsed * 36) * .08);
    this.flame.scale.x = this.flame.scale.z = (1 - state.currentStage * .15) * (.4 + .6 * ignition);
    const span = ROCKET_VIEW_HEIGHT / this.rocketZoom / MAP_SCALE;
    // 拉远到公里以上时，立体场景让位给等比例的整颗天体，航迹始终使用同一个正交投影。
    const local = preview ? 1 : 1 - THREE.MathUtils.smoothstep(span, 650, 3500);
    const sky = this.mapMode ? 0 : daylightOpacity(state.altitude, span);
    // 港口只在出发海域，异地再入时脚下是实际经度处的海陆。
    const coast = this.mapMode || y <= 0 ? 0 : local * (1 - THREE.MathUtils.smoothstep(Math.abs(x)/MAP_SCALE, 9_000, 14_000));
    const siteOpacity = coast * (1 - THREE.MathUtils.smoothstep(state.altitude, 5_000, 9_000));
    const shell = this.renderer.domElement.parentElement;
    // 立体地面和地图圆盘只在缩放途中短暂交叠。
    const disc = this.mapMode ? 1 : 1 - local;
    this.earthDisc.visible = this.moonDisc.visible = disc > 0;
    this.earthDisc.material.uniforms.opacity!.value = disc;
    this.moonDisc.material.uniforms.opacity!.value = disc;
    this.air.material.uniforms.opacity!.value = disc;
    this.updateStars(this.width, this.height, this.pixelRatio, elapsed, this.mapMode ? sky : 1, this.mapMode, preview);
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

    const bright = THREE.MathUtils.smoothstep(sky, .45, .75);
    const tone = this.mapMode ? 2 : bright;
    if (tone !== this.legendTone) {
      this.legendTone = tone;
      const path = this.prediction.material.color.setHex(this.mapMode ? 0xe4f9ed : 0xa9fff4).lerp(daylightPath, bright);
      const thrust = this.burnLine.material.color.setHex(0xffb65c).lerp(daylightBurn, bright);
      const trail = this.trail.material.color.setHex(0xffd075).lerp(daylightTrail, bright);
      this.incoming.material.color.copy(path);
      shell?.style.setProperty("--path-ink", "#" + path.getHexString());
      shell?.style.setProperty("--burn-ink", "#" + thrust.getHexString());
      shell?.style.setProperty("--trail-ink", "#" + trail.getHexString());
      shell?.style.setProperty("--swatch", bright > .74 ? "#fff8e4" : "#1a2052");
    }

    // 只在近景减弱很久以后再折返入镜的分支，收拢视线。完整地图保留全部线段的对比度。
    const returnFade = this.mapMode ? 0 : .87 * (1 - THREE.MathUtils.smoothstep(span, 2500, 25_000));
    this.prediction.material.uniforms.returnFade!.value = returnFade;
    this.incoming.material.uniforms.returnFade!.value = returnFade;
    this.burnLine.material.uniforms.returnFade!.value = returnFade;
    const pad = 1 - coast * (1 - THREE.MathUtils.smoothstep(state.altitude, 0, 1_650));
    this.prediction.material.opacity = this.mapMode ? .93 : .34 + .44*pad;
    this.burnLine.material.opacity = .55 + .4*pad;
    this.incoming.material.opacity = this.mapMode ? .76 : .12 + .17*pad;

    if (!primary) {
      this.prediction.visible = this.incoming.visible = this.encounterAhead = this.burnLine.visible = false;
      this.apsides = { ap: undefined, pe: undefined };
      this.displayedPrediction.length = 0;
      this.extension = this.burnExtension = undefined;
    } else if (state !== this.renderedFrame?.state || this.forecast !== primary || this.renderedFrame.burn !== burn) {
      const frame = trajectoryFrame(state, primary);
      this.follow = frame.follow;
      const origin = this.mapMode ? this.manualMap : undefined;
      const arrival = primary.approach && frame.epoch(primary.approach.sample.elapsed);
      const forward = frame.forward;
      const behind = frame.backward(primary.behind);
      // 随月显示的坐标不再是地心惯性位置，不能用它寻找地心轨道拱点。
      this.apsides = frame.follow > 0 ? { ap:undefined, pe:undefined } : mapApsides(forward.concat(behind), state.orbit);
      this.prediction.material.linewidth = this.mapMode ? 1.65 : 1.34;
      this.incoming.material.linewidth = this.mapMode ? 1.38 : 1.15;
      this.displayedPrediction.length = 0;
      const predicted = this.prediction.project(forward, origin);
      this.extension = openEnd(primary,predicted);
      this.displayedPrediction.push(...predicted);
      this.displayedPrediction.push(...this.incoming.project(behind, origin));
      const powered = burn && poweredTrajectory(state, burn, frame.follow);
      // 只改变线宽，不制造横向位移。两条预报可能在月面参考系中重合，即使地心横速很大。
      if (powered) this.burnLine.material.linewidth = this.prediction.material.linewidth
        + 2.2 * matchingDirections(forward, powered);
      const poweredPath = this.burnLine.project(powered ?? [], origin);
      this.burnExtension = openEnd(burn,poweredPath);
      this.displayedPrediction.push(...poweredPath);

      this.encounterAhead = arrival !== undefined && arrival - state.elapsed > 1;
      if (arrival !== undefined) {
        const future = projectScenePoint(moonPosition(arrival, state.gravityModel), arrival, true);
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
    if (this.mapMode) {
      const fitting = this.motion.fitting;
      const range = !fitting && this.manualMap ? this.manualMap.range : mapHeight(state, anchor, this.displayedPrediction,
        width, height, fitting ? undefined : previous, this.viewHeight, delta, this.encounterAhead ? this.encounter.position : undefined);
      if (this.pendingMap.length) {
        const viewport = { center: anchor, range, width, height };
        for (const apply of this.pendingMap) apply(viewport);
        this.pendingMap.length = 0;
        this.motion.advance(cameraDelta);
      }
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
      const pose = rocketPose(state, anchor, moonVisual, height, this.outlines[state.currentStage]!,
        this.gear.visible ? this.gear.points.array : undefined);
      const { padUnit, scale } = pose;
      this.viewHeight = pose.viewHeight / this.rocketZoom;
      this.launchSite.scale.setScalar(padUnit);
      this.flame.scale.y = Math.min(this.flame.scale.y, pose.maxFlame);
      this.cameraCenter.set(pose.x, pose.y);
      this.rocket.position.set(pose.originX, pose.originY, 0);
      this.rocket.rotation.z = state.angle - Math.PI / 2;
      this.rocket.scale.setScalar(scale);
      this.rocket.visible = true;
      this.mapArrow.visible = false;
    }
    this.showSeparation(state);
    this.flame.position.y = flameMountY(STAGE_HEIGHTS, state.currentStage, this.flame.scale.y);
    this.earthDisc.material.uniforms.extent!.value = this.viewHeight / EARTH_RADIUS;
    this.trail.visible = !preview && !state.landed && !state.crashed && !this.mapMode;
    if (!preview && !state.landed && !state.crashed) {
      // 两个视角持续记录同一条真实航迹，采样密度独立于滚轮倍率和地图取景。
      this.trail.source.track(state, moonVisual, primary ? this.follow : 0, ROCKET_VIEW_HEIGHT,
        this.trail.visible, this.trail.position);
      this.trail.sync();
    }
    // 末段在同一个二维平面里逐渐转到当地水平。地图保持地心惯性方向。
    const roll = this.lunarRoll.update(tilt,clearance);
    this.camera.rotation.z = this.mapMode ? 0 : roll;
    this.moonDisc.material.uniforms.extent!.value = this.viewHeight / lunarRadius;
    this.air.visible = disc > 0 && state.altitude * MAP_SCALE < 2 * this.viewHeight && this.viewHeight >= .02*EARTH_RADIUS;
    this.air.material.uniforms.width!.value = Math.min(.66, this.viewHeight * .034);
    // 辅助圆弧的弦长比飞船大几个数量级，不让远景用的折线落入米级近景。
    this.referenceArcs.visible = !this.mapMode && this.viewHeight > 1.3 && this.viewHeight < 60;
    this.moonOrbit.visible = this.mapMode || this.viewHeight > 44;
    this.encounter.visible = this.encounterAhead && (this.mapMode || this.viewHeight > 14);
    this.updateCameraBounds();
    this.drawSolids(state, { sky, local: this.mapMode ? 0 : local, coast, clearance, moon: moonVisual, elapsed, preview });
    // 墨线画面已写好深度。轨迹从箭体和烟团后面穿过，又压在远景之上。
    this.renderer.autoClear = false;
    this.renderer.render(this.scene, this.camera);
    this.renderer.autoClear = true;
    this.frames++;
  }

  /** 摆好云、尾烟、月面与投影，再由透视镜头画出立体场景。 */
  private drawSolids(state: FlightState, scene: {
    sky: number; local: number; coast: number; clearance: number; moon: THREE.Vector3; elapsed: number; preview: boolean;
  }) {
    const { local, coast, clearance, moon, preview } = scene;
    const lunar = clearance < state.altitude && !preview;
    const { x, y } = this.cameraCenter;
    const pier = PIER_HEIGHT * MODEL_SCALE * (1 - THREE.MathUtils.smoothstep(Math.abs(x)/MAP_SCALE, 9_000, 14_000));
    const surface = lunar ? MOON.radius * MAP_SCALE : EARTH_RADIUS - pier;
    const dx = lunar ? x-moon.x : x, dy = lunar ? y-moon.y : y;
    const distance = Math.hypot(dx, dy) || 1;
    const up = new THREE.Vector2(dx/distance, dy/distance);
    const longitude = Math.atan2(dx, dy);

    this.clouds.update(x / MODEL_SCALE, Math.max(0, state.altitude), lunar ? 0 : coast * (scene.sky > 0 ? 1 : 0));
    const axis = this.rocket.rotation.z + Math.PI/2;
    const bottom = stageBottomY(state.currentStage) * this.rocket.scale.x;
    this.plume.update((this.rocket.position.x + Math.cos(axis)*bottom) / MODEL_SCALE,
      (this.rocket.position.y + Math.sin(axis)*bottom - EARTH_RADIUS) / MODEL_SCALE,
      state.elapsed, !this.mapMode && this.flame.visible, state.altitude, lunar || preview ? 0 : coast);

    const ground = this.moonSite.group;
    if (lunar) {
      ground.position.set(moon.x + up.x*surface, moon.y + up.y*surface, 0);
      ground.rotation.z = -longitude;
      ground.scale.setScalar(MODEL_SCALE);
      this.moonSite.update(longitude * surface / MODEL_SCALE, clearance, local);
    } else ground.visible = false;

    const plane = lunar ? ground : this.launchSite;
    const height = lunar ? clearance : state.altitude;
    this.shadow.visible = !this.mapMode && height < 260 && (lunar ? local > 0 : this.launchSite.visible);
    if (this.shadow.visible) {
      this.rocket.updateMatrix();
      plane.updateMatrix();
      this.shadow.matrix.copy(plane.matrix).multiply(flatShadow(LIGHT, .03))
        .multiply(new THREE.Matrix4().copy(plane.matrix).invert()).multiply(this.rocket.matrix);
      this.shadow.matrixWorldNeedsUpdate = true;
      this.shadow.children.forEach((part, i) => { part.visible = i < 3 ? i >= state.currentStage : this.gear.visible; });
    }

    const speed = Math.hypot(state.velocity.x, state.velocity.y) || 1;
    const away = lunar ? Math.hypot(moon.x, moon.y) : Math.hypot(x-moon.x, y-moon.y);
    const other = lunar ? EARTH_RADIUS : MOON.radius * MAP_SCALE;
    const view: Backdrop = {
      width: this.width, height: this.height, ratio: this.pixelRatio,
      range: this.viewHeight, center: this.cameraCenter, roll: this.camera.rotation.z,
      up, ground: distance - surface + EYE_LIFT*this.viewHeight, radius: surface, lunar, longitude,
      sky: lunar ? 0 : scene.sky, local, map: this.mapMode, elapsed: scene.elapsed,
      companion: lunar ? 1 : THREE.MathUtils.smoothstep(clearance, 5_000_000, 9_000_000),
      companionRadius: Math.min(.36, other / Math.sqrt(Math.max(other*other, away*away - other*other))),
      wind: new THREE.Vector3(state.velocity.x/speed, state.velocity.y/speed,
        lunar || state.crashed || this.calm?.matches ? 0 : local * THREE.MathUtils.smoothstep(state.dynamicPressure, 3_000, 26_000)),
      travelled: state.elapsed * 2.4 % 4096
    };
    if (preview) {
      const at = (a: number, b: number, c: number) => new THREE.Vector3(a, EARTH_RADIUS/MODEL_SCALE + b, c).multiplyScalar(MODEL_SCALE);
      const aspect = this.width / this.height;
      view.hero = { position: at(-5.2, .85, 10.4), target: at(.55, 4.5, -.4), fov: 50, shift: -.42 * Math.min(1, aspect/1.6), lift: .02 };
      view.up.set(0, 1);
      view.ground = view.hero.position.y - surface;
      view.longitude = 0;
    }
    this.comic.render(this.renderer, this.scene, view);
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

  private get burnContact() {
    const end = this.renderedFrame?.burn?.end;
    const tip = this.burnLine.tip;
    if (!this.mapMode || !tip || (end !== "earth-impact" && end !== "moon-impact")) return;
    // 落点重合时保留主线的时标。末端采用已变换到显示参考系的橙线坐标。
    const minimum = 11 * this.viewHeight / this.height;
    const coast = this.prediction.tip;
    if (coast && Math.hypot(tip.x-coast.x,tip.y-coast.y) < minimum) return;
    if (Math.hypot(tip.x-this.mapArrow.position.x,tip.y-this.mapArrow.position.y) < 2*minimum) return;
    const point = this.screenPoint(tip.x,tip.y);
    if (this.labelVisible(point.x,point.y)) return point;
  }

  get cameraInfo() {
    const burnContact = this.burnContact;
    const encounterDisc = this.mapMode && this.encounter.visible ? {
      ...this.screenPoint(this.encounter.position.x, this.encounter.position.y),
      radius: this.encounter.scale.x * this.height / this.viewHeight
    } : undefined;
    return {
      ...(burnContact && { burnContact }),
      ...(encounterDisc && { encounterDisc }),
      ...scaleBar(this.height, this.viewHeight),
      width: this.width, height: this.height, follow: this.follow, overlapsPath: this.overlapsPath,
      ...(this.lessonMode && { lessonMode:true }),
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
    if (this.mapMode && !this.renderedFrame) this.pendingMap.push(view => this.motion.zoomBy(factor, x, y, view));
    else if (!this.mapMode && this.pendingRocket.length) this.pendingRocket.push(() => this.motion.zoomBy(factor, x, y));
    else this.motion.zoomBy(factor, x, y, this.mapViewport);
  }

  panBy(dx: number, dy: number): void {
    if (this.mapMode && !this.renderedFrame) this.pendingMap.push(view => this.motion.panBy(dx, dy, view));
    else this.motion.panBy(dx, dy, this.mapViewport);
  }

  /** 只在玩家明确选择天体取景时计算一次范围。飞行中不跟随高度调整。 */
  frameBody(): void {
    if (this.mapMode) return;
    if (this.renderedFrame) this.focusBody(this.renderedFrame.state);
    else this.pendingRocket.push(state => this.focusBody(state));
  }

  private focusBody(state: FlightState) {
    const earth = EARTH_RADIUS / MAP_SCALE;
    const moon = moonPosition(state.elapsed,state.gravityModel);
    const moonDistance = Math.hypot(state.position.x - moon.x, state.position.y - moon.y);
    const farLimb = moonDistance - MOON.radius < state.altitude
      ? moonDistance + MOON.radius : state.altitude + 2*earth;
    this.motion.frameBody(3.5*farLimb);
  }

  resetCamera(): void {
    if (this.mapMode) {
      this.pendingMap.length = 0;
      this.motion.beginFit();
    } else {
      this.pendingRocket.length = 0;
      this.motion.reset(false);
    }
  }

  toggleMapMode(): void {
    if (this.motion.fitting) this.motion.reset(true);
    this.mapMode = !this.mapMode;
    this.labelPlacement = {};
    this.renderedFrame = undefined;
  }

  toggleBurnPreview(): void {
    this.burnPreview = !this.burnPreview;
  }

  private labelVisible(x: number, y: number, w = 5, h = 5): boolean {
    return labelFits(this.width, this.height, this.lessonMode, x, y, w, h);
  }

  get extensionMarker() { return this.extensionPoint(this.extension); }
  get burnExtensionMarker() { return this.extensionPoint(this.burnExtension); }

  private extensionPoint(extension?: { tip: THREE.Vector3; direction: number }) {
    if (!this.mapMode || !extension) return;
    const { tip, direction } = extension;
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
    if (this.labelVisible(x, y + 20, 70, 13)) return { x, y };
  }

  private screenPoint(x: number, y: number) {
    const c = Math.cos(this.camera.rotation.z), s = Math.sin(this.camera.rotation.z);
    const dx = x - this.cameraCenter.x, dy = y - this.cameraCenter.y;
    const ratio = this.height / this.viewHeight;
    return { x: this.width/2 + (c*dx + s*dy)*ratio, y: this.height/2 + (s*dx - c*dy)*ratio };
  }

  mapMarker(key: "ap" | "pe"): (Vector2 & { labelOffset: number; labelDy: number; above: boolean }) | undefined {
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
    const margin = 72;
    const coversStage = (part: typeof this.spent, labelX: number, labelY: number) => {
      if (!part.visible) return false;
      if (!part.geometry.boundingSphere) part.geometry.computeBoundingSphere();
      const bounds = part.geometry.boundingSphere!;
      const radius = bounds.radius * part.scale.x * scale;
      const center = part.localToWorld(bounds.center.clone());
      const base = this.screenPoint(center.x, center.y);
      return Math.abs(labelX - base.x) < margin + radius && Math.abs(labelY - base.y) < 16 + radius;
    };
    // 近圆轨道先在环外排字，给地球和飞船留出空间。
    const globe = this.mapMode ? this.screenPoint(0,0) : undefined;
    const earth = state.orbit.stable ? globe : undefined;
    const outside = earth ? Math.sign(x-earth.x) * THREE.MathUtils.smoothstep(
      Math.abs(x-earth.x)/Math.max(.001, Math.hypot(x-earth.x,y-earth.y)), .1, .74
    ) : 0;
    const preferAbove = y <= (earth?.y ?? this.height/2);
    let fallback;
    const gaps = [28, 54, 82, 112];
    const offsets = [0, -18, 18, -40, 40];
    // 只复用仍然留白的一侧。锚点始终重算，绝不对预报曲线或物理位置做跨帧平滑。
    const past = this.mapMode ? this.labelPlacement[key] : undefined;
    const reuse = past && Math.hypot(x-past.x,y-past.y) < 28;
    for (let i = reuse ? -1 : 0; i < 14 + (globe ? 2*gaps.length*offsets.length : 0); i++) {
      const above = i < 0 ? past!.labelDy < 0 : preferAbove === (i % 2 === 0);
      const trial = Math.max(0, (i-14) >> 1);
      const labelDy = i < 0 ? past!.labelDy : (above ? -1 : 1) * gaps[trial % gaps.length]!;
      const labelY = y + labelDy;
      if (labelY < 21) continue;
      const nearShip = Math.abs(labelY - ship.y) < clearY;
      const shift = nearShip && Math.abs(dx) < clearX ? clearX + 2 : 0;
      // 在课堂窄窗中，弧线下方紧靠驾驶台。两侧都放不下时再试环内空位。
      const offset = i < 0 ? past!.labelOffset
        : i >= 14 && globe ? globe.x - x + offsets[Math.floor(trial/gaps.length)]!
        : i >= 6 ? (i % 4 < 2 ? -1 : 1) * (i < 10 ? 140 : 185)
        : outside ? outside * (i < 2 ? 80 : i < 4 ? 0 : -80)
        : Math.sign(dx || 1) * (i < 2 ? shift : (i < 4 ? -1 : 1)*Math.max(100,shift));
      const labelX = THREE.MathUtils.clamp(x + offset, 258 + margin, this.width - margin - 8);
      if (!this.labelVisible(labelX, labelY, margin, 14)) continue;
      if (nearShip && Math.abs(labelX - ship.x) < clearX) continue;
      if (coversStage(this.spent,labelX,labelY) || coversStage(this.earlier,labelX,labelY)) continue;
      if (encounter && Math.abs(labelX - encounter.x) < 128 && Math.abs(labelY - (encounter.y + 20)) < 30) continue;
      if (ap && Math.abs(labelX - (ap.x + ap.labelOffset)) < 140 && Math.abs(labelY - (ap.y + ap.labelDy)) < 30) continue;
      const marker = { x, y, above, labelOffset: labelX - x, labelDy };
      if (!this.overlapsPath(labelX,labelY,66,16)) {
        if (i >= 0 && this.mapMode) this.labelPlacement[key] = marker;
        return marker;
      }
      if (i >= 0) fallback ??= marker;
    }
    return fallback;
  }

  resetFlightVisuals(): void {
    this.labelPlacement = {};
    this.pendingMap.length = this.pendingRocket.length = 0;
    this.lunarRoll.reset();
    this.motion.reset();
    this.trail.source.reset();
    this.trail.sync();
    this.plume.reset();
    this.displayedPrediction.length = 0;
    this.renderedFrame = undefined;
    this.extension = this.burnExtension = undefined;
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
      lengthError = Math.abs(Math.hypot((nose.x - nozzle.x) * width, (nose.y - nozzle.y) * height) / 2
        - rocketLength(state, height) * this.rocketZoom);
    }
    const active = state.altitude > 0 && !state.landed && !state.crashed;
    const inertial = (path?: Trajectory) => path?.end === "earth-impact" || path?.end === "closed" || path?.end === "range";
    const primary = this.forecast, burn = this.renderedFrame?.burn;
    const error = active ? Math.max(
      this.prediction.inspectPath(this.camera, inertial(primary) ? primary?.points : undefined),
      this.incoming.inspectPath(this.camera, inertial(primary) ? primary?.behind : undefined),
      this.burnLine.inspectPath(this.camera, burn && poweredTrajectory(state, burn, this.follow))
    ) : 0;
    const { render, memory } = this.renderer.info;
    return {
      frame: this.frames, geometries: memory.geometries,
      loss: this.renderer.getContext().isContextLost() || render.triangles === 0 && !this.frames,
      stale: state !== this.renderedFrame?.state,
      missing: active && (!this.prediction.visible || !Number.isFinite(error)),
      pathError: Number.isFinite(error) ? error * height / this.viewHeight : 0,
      centerError, lengthError, mapExtent
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const resources = new Set<{ dispose(): void }>([this.trail.source]);
    this.scene.traverse(object => {
      if (object instanceof THREE.Mesh || object instanceof THREE.Points || object instanceof THREE.Line) {
        resources.add(object.geometry);
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) resources.add(material);
      }
    });
    for (const resource of resources) resource.dispose();
    this.comic.dispose();
    this.scene.clear();
    this.renderer.dispose();
  }
}
