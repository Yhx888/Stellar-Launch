import * as THREE from "three";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import type { Motion, Vector2 } from "../simulation/types";
import { MAP_SCALE } from "./framing";
import { projectScenePoint } from "./projection";
import { trajectoryReference } from "./trajectory";

function sampleIndex(index: number, count: number, length: number): number {
  if (length <= count) return index;
  return count === 1 ? length - 1 : Math.round(index * (length - 1) / (count - 1));
}

export function sampleTrajectoryPoints<T>(points: readonly T[], capacity: number): T[] {
  const count = Math.max(0, Math.floor(capacity));
  if (count === 0 || points.length === 0) return [];
  if (points.length <= count) return [...points];
  return Array.from({ length: count }, (_, i) => points[sampleIndex(i, count, points.length)]!);
}

export function writeTrailBuffer(points: THREE.Vector3[], geometry: THREE.BufferGeometry): void {
  const attribute = geometry.getAttribute("position") as THREE.BufferAttribute;
  const count = Math.min(points.length, attribute.count);
  for (let index = 0; index < count; index += 1) {
    const point = points[index];
    if (point) attribute.setXYZ(index, point.x, point.y, point.z);
  }
  attribute.needsUpdate = true;
  geometry.setDrawRange(0, count);
  // Three.js 不会随动态顶点自动更新包围球，旧范围会让高空轨迹被整个剔除。
  geometry.boundingSphere ??= new THREE.Sphere();
  geometry.boundingSphere.setFromPoints(points);
}

const TRAIL_CAPACITY = 520;

// 两遍相同的静态索引让跨越数组尾部的航迹也能一次画完，每次仅覆盖最旧的一个顶点。
export class TrailGeometry extends THREE.BufferGeometry {
  private readonly positions = new THREE.BufferAttribute(new Float32Array(TRAIL_CAPACITY * 3), 3);
  private readonly history = new Array<Motion | undefined>(TRAIL_CAPACITY);
  private readonly origin = new THREE.Vector2();
  private readonly last = new THREE.Vector3();
  private cursor = 0;
  private follow = 0;
  private epoch = 0;

  constructor() {
    super();
    this.setAttribute("position", this.positions.setUsage(THREE.DynamicDrawUsage));
    this.setIndex(Array.from({ length: TRAIL_CAPACITY * 2 }, (_, i) => i % TRAIL_CAPACITY));
    this.boundingSphere = new THREE.Sphere();
    this.reset();
  }

  reset(): void {
    this.cursor = 0;
    this.history.fill(undefined);
    this.positions.clearUpdateRanges();
    this.setDrawRange(0, 0);
    this.boundingSphere!.makeEmpty();
  }

  /** 完全随月时只移动整条线。过渡中沿用预报的时刻变换，按原采样时刻重投影。 */
  track(state: Motion, moon: Vector2, follow: number, range: number, sample: boolean, offset: Vector2): void {
    const mx = follow === 1 ? moon.x : 0, my = follow === 1 ? moon.y : 0;
    const x = state.position.x * MAP_SCALE - mx, y = state.position.y * MAP_SCALE - my;
    const changing = follow !== this.follow || (follow > 0 && follow < 1 && state.elapsed !== this.epoch);
    // 地月间的大坐标会吃掉近景的亚米位移，只在飞出局部范围时更换缓冲原点。
    const distant = Math.max(Math.abs(x - this.origin.x), Math.abs(y - this.origin.y)) > 8 * range;
    if (!this.drawRange.count || changing || distant) this.origin.set(x, y);
    offset.x = this.origin.x + mx;
    offset.y = this.origin.y + my;
    if (this.drawRange.count && (changing || distant)) {
      const { point } = trajectoryReference(state.elapsed, follow);
      const { start, count } = this.drawRange;
      this.boundingSphere!.makeEmpty();
      for (let i = 0; i < count; i++) {
        const slot = (start + i) % TRAIL_CAPACITY;
        const p = point(this.history[slot]!);
        this.last.set(p.x * MAP_SCALE - offset.x, p.y * MAP_SCALE - offset.y, -.5);
        this.positions.setXYZ(slot, this.last.x, this.last.y, this.last.z);
        this.boundingSphere!.expandByPoint(this.last);
      }
      this.positions.clearUpdateRanges();
      this.positions.addUpdateRange(0, count * 3);
      this.positions.needsUpdate = true;
    }
    this.follow = follow;
    this.epoch = state.elapsed;
    if (sample) this.append(x - this.origin.x, y - this.origin.y, range * .002, state);
  }

  append(x: number, y: number, spacing: number, state?: Motion): void {
    if (this.drawRange.count && (x - this.last.x) ** 2 + (y - this.last.y) ** 2 <= spacing ** 2) return;
    this.history[this.cursor] = state;
    this.last.set(x, y, -0.5);
    this.boundingSphere!.expandByPoint(this.last);
    this.positions.setXYZ(this.cursor, x, y, this.last.z);
    const start = this.cursor * 3;
    const pending = this.positions.updateRanges[0];
    if (pending) {
      // 不可见或显卡挂起期间可能积累多次写入，合并后范围仍受容量限制。
      const end = Math.max(start + 3, pending.start + pending.count);
      pending.start = Math.min(start, pending.start);
      pending.count = end - pending.start;
    } else this.positions.addUpdateRange(start, 3);
    this.positions.needsUpdate = true;
    this.cursor = (this.cursor + 1) % TRAIL_CAPACITY;
    const count = Math.min(TRAIL_CAPACITY, this.drawRange.count + 1);
    this.setDrawRange(count === TRAIL_CAPACITY ? this.cursor : 0, count);
  }
}

const PATH_CAPACITY = 1040;

/** WebGL 原生线宽常被限制成一个像素，用固定数量的实例化线段保持屏幕线宽。 */
export class OrbitLine extends Line2 {
  private readonly pool: THREE.Vector3[] = [];
  private readonly projected: THREE.Vector3[] = [];

  constructor(color: number, opacity: number) {
    const geometry = new LineGeometry().setPositions(new Float32Array(PATH_CAPACITY * 3));
    super(geometry, new LineMaterial({ color, linewidth: 1.8, opacity, transparent: true, alphaToCoverage: true }));
    const start = geometry.getAttribute("instanceStart") as THREE.InterleavedBufferAttribute;
    start.data.setUsage(THREE.DynamicDrawUsage);
    geometry.instanceCount = 0;
  }

  /** 返回本帧有效的投影点，下一帧覆盖。每条线最多分配 PATH_CAPACITY 个向量。 */
  project(path: readonly Vector2[], origin?: Vector2): readonly THREE.Vector3[] {
    const count = Math.min(path.length, PATH_CAPACITY);
    this.visible = count > 1;
    this.projected.length = count;
    for (let i = 0; i < count; i++) {
      const p = path[sampleIndex(i, count, path.length)]!;
      const out = this.pool[i] ??= new THREE.Vector3();
      this.projected[i] = projectScenePoint(p, 0, true, out);
    }
    this.updatePath(this.projected, origin ?? this.projected[0]);
    return this.projected;
  }

  /** 静态预报下拖动地图只需更换缓冲原点，仍保留原来的双精度投影。 */
  rebase(origin: Vector2): void {
    if (!this.visible || (origin.x === this.position.x && origin.y === this.position.y)) return;
    this.updatePath(this.projected, origin);
  }

  /** 分离轴判定。大倍率下，两个样本点均在屏幕外，连线仍可能穿过标注。 */
  crossesBox(x: number, y: number, w: number, h: number): boolean {
    if (!this.visible) return false;
    for (let i=1; i<this.projected.length; i++) {
      const a = this.projected[i-1]!, b = this.projected[i]!;
      if (Math.max(a.x,b.x)<x-w || Math.min(a.x,b.x)>x+w || Math.max(a.y,b.y)<y-h || Math.min(a.y,b.y)>y+h) continue;
      const dx = b.x-a.x, dy = b.y-a.y;
      if (Math.abs((a.x-x)*dy - (a.y-y)*dx) <= w*Math.abs(dy) + h*Math.abs(dx)) return true;
    }
    return false;
  }

  /** 逐帧验收读取提交给显卡的两端，离屏点检查连通性，屏内点另算量化误差。 */
  inspectPath(camera: THREE.OrthographicCamera, inertial?: readonly Vector2[]): number {
    const count = this.projected.length;
    if (inertial && count !== Math.min(inertial.length, PATH_CAPACITY)) return Infinity;
    if (this.visible !== (count > 1) || this.geometry.instanceCount !== Math.max(0, count - 1)) return Infinity;
    if (count < 2) return 0;
    const start = this.geometry.getAttribute("instanceStart");
    const end = this.geometry.getAttribute("instanceEnd");
    const c = Math.cos(camera.rotation.z), s = Math.sin(camera.rotation.z);
    let worst = 0;
    for (let i = 0; i < count; i++) {
      const p = this.projected[i]!;
      // 与原始预报独立核对，投影本身出错时缓冲区仍可能完全连续。
      if (inertial) {
        const raw = inertial[sampleIndex(i, count, inertial.length)]!;
        if (p.x !== raw.x * MAP_SCALE || p.y !== raw.y * MAP_SCALE) return Infinity;
      }
      const dx = p.x - this.position.x, dy = p.y - this.position.y;
      const x = Math.fround(dx), y = Math.fround(dy);
      if (!Number.isFinite(x + y)
        || (i > 0 && (end.getX(i - 1) !== x || end.getY(i - 1) !== y))
        || (i < count - 1 && (start.getX(i) !== x || start.getY(i) !== y))) return Infinity;
      const u = p.x - camera.position.x, v = p.y - camera.position.y;
      if (Math.abs(c*u+s*v) <= camera.right && Math.abs(c*v-s*u) <= camera.top) {
        worst = Math.max(worst, (x - dx) ** 2 + (y - dy) ** 2);
      }
    }
    return Math.sqrt(worst);
  }

  updatePath(points: THREE.Vector3[], origin?: Vector2): void {
    // 先用双精度减掉轨迹首点或自由镜头中心，避免放大远端时一个 Float32 刻度跨过整像素。
    const x = this.position.x = origin?.x ?? 0;
    const y = this.position.y = origin?.y ?? 0;
    const start = this.geometry.getAttribute("instanceStart") as THREE.InterleavedBufferAttribute;
    const end = this.geometry.getAttribute("instanceEnd");
    this.geometry.instanceCount = Math.max(0, Math.min(points.length - 1, start.count));
    for (let i = 0; i < this.geometry.instanceCount; i++) {
      const a = points[i]!, b = points[i + 1]!;
      start.setXYZ(i, a.x - x, a.y - y, a.z);
      end.setXYZ(i, b.x - x, b.y - y, b.z);
    }
    // 两个属性共用交错缓冲。每次重算都会完整覆盖有效段，旧的脏区不必上传。
    start.data.clearUpdateRanges();
    if (this.geometry.instanceCount > 0) {
      start.data.addUpdateRange(0, this.geometry.instanceCount * start.data.stride);
      start.needsUpdate = true;
    }
    this.geometry.boundingSphere ??= new THREE.Sphere();
    this.geometry.boundingSphere.setFromPoints(points);
    this.geometry.boundingSphere.center.x -= x;
    this.geometry.boundingSphere.center.y -= y;
  }
}
