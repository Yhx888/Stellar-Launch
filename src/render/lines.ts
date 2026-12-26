import * as THREE from "three";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import type { Motion, Vector2 } from "../simulation/types";
import { moonVelocity } from "../simulation/physics";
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

// 连续采样保留环形写入能力。实飞时另存时间与位置，在写满前优先精简旧段。
export class TrailGeometry extends THREE.BufferGeometry {
  private readonly positions: THREE.BufferAttribute;
  private readonly history: (Motion | undefined)[];
  private readonly costs: Float64Array;
  private readonly candidates: number[];
  private readonly origin = new THREE.Vector2();
  private readonly last = new THREE.Vector3();
  private readonly interpolated = new THREE.Vector3();
  private readonly historyLimit: number;
  private cursor = 0;
  private count = 0;
  private follow = 0;
  private epoch = 0;

  constructor(private readonly capacity = TRAIL_CAPACITY) {
    super();
    if (!Number.isInteger(capacity) || capacity < 3) throw new RangeError("航迹至少需要三个采样位置");
    this.positions = new THREE.BufferAttribute(new Float32Array(capacity * 3), 3);
    this.history = new Array(capacity);
    this.costs = new Float64Array(capacity);
    const recent = Math.max(1, Math.min(64, capacity >> 2));
    const first = Math.max(1, Math.min(48, capacity >> 3));
    this.historyLimit = capacity - Math.min(64, capacity >> 3);
    this.candidates = Array.from({ length: this.historyLimit - first - recent }, (_, i) => i + first);
    this.setAttribute("position", this.positions.setUsage(THREE.DynamicDrawUsage));
    this.setIndex(Array.from({ length: capacity * 2 }, (_, i) => i % capacity));
    this.index!.setUsage(THREE.DynamicDrawUsage);
    this.boundingSphere = new THREE.Sphere();
    this.reset();
  }

  reset(): void {
    this.count = this.cursor = 0;
    this.history.fill(undefined);
    const order = this.index!;
    if (order.version) {
      for (let i = 0; i < this.capacity; i++) order.setX(this.capacity + i, i);
      order.clearUpdateRanges();
      order.addUpdateRange(this.capacity, this.capacity);
      order.needsUpdate = true;
    }
    this.positions.clearUpdateRanges();
    this.setDrawRange(0, 0);
    this.boundingSphere!.makeEmpty();
  }

  // 以去掉中点后产生的偏差排序。折返时不能仅用叉积，否则原路返回的顶点会被误删。
  private errorSq(ax: number, ay: number, bx: number, by: number): number {
    if (ax * bx + ay * by <= 0) return Math.min(ax * ax + ay * ay, bx * bx + by * by);
    return (ax * by - ay * bx) ** 2 / ((ax + bx) ** 2 + (ay + by) ** 2);
  }

  /** 保留起步段和最近 64 个点。一次只删互不相邻的旧点，直线段优先让出最短间距。 */
  private compact(range: number): void {
    const p = this.positions;
    for (const i of this.candidates) {
      const ax = p.getX(i) - p.getX(i - 1), ay = p.getY(i) - p.getY(i - 1);
      const bx = p.getX(i + 1) - p.getX(i), by = p.getY(i + 1) - p.getY(i);
      // 旧轨道绕回眼前时，优先保留附近的点，避免精简操作把屏内弧线拉成折角。
      const distanceSq = (p.getX(i) - this.last.x) ** 2 + (p.getY(i) - this.last.y) ** 2;
      const near = Math.max(0, 1 - distanceSq / (4 * range) ** 2);
      const error = this.errorSq(ax, ay, bx, by) + 1e-7 * ((ax + bx) ** 2 + (ay + by) ** 2);
      this.costs[i] = error * (1 + 1_000 * near ** 2);
    }
    this.candidates.sort((a, b) => this.costs[a]! - this.costs[b]! || a - b);
    let removed = 0;
    for (const i of this.candidates) {
      if (this.costs[i - 1]! < 0 || this.costs[i + 1]! < 0) continue;
      this.costs[i] = -1;
      if (++removed >= this.capacity / 8) break;
    }
    let kept = 0;
    for (let i = 0; i < this.count; i++) {
      if (this.costs[i]! < 0) continue;
      this.history[kept] = this.history[i];
      p.setXYZ(kept++, p.getX(i), p.getY(i), -.5);
    }
    this.history.fill(undefined, kept);
    this.count = this.cursor = kept;
    p.clearUpdateRanges();
    p.addUpdateRange(0, kept * 3);
  }

  /** 完全随月时只移动整条线。过渡中沿用预报的时刻变换，按原采样时刻重投影。 */
  track(state: Motion, moon: Vector2, follow: number, range: number, visible: boolean, offset: Vector2): void {
    const previous = this.history[this.count - 1];
    if (this.count && (!previous || state.elapsed < this.epoch || (state.elapsed === this.epoch &&
      (state.position.x !== previous.position.x || state.position.y !== previous.position.y)))) this.reset();
    const mx = follow === 1 ? moon.x : 0, my = follow === 1 ? moon.y : 0;
    const x = state.position.x * MAP_SCALE - mx, y = state.position.y * MAP_SCALE - my;
    const changing = follow !== this.follow || (follow > 0 && follow < 1 && state.elapsed !== this.epoch);
    // 32 个默认视口约 10 km。64 倍速绕地时无需逐帧重定位，放大到 130 m 仍保留毫米精度。
    const distant = Math.max(Math.abs(x - this.origin.x), Math.abs(y - this.origin.y)) > 32 * range;
    const point = this.count && (changing || distant)
      ? trajectoryReference(state.elapsed, follow, state.gravityModel).point : undefined;
    if (!this.count) this.origin.set(x, y);
    if (point) {
      const first = point(this.history[0]!);
      // 让首点相对新原点的差值在 Float32 中恰好可表示，余量留给双精度对象位置。
      const sx = first.x * MAP_SCALE - mx, sy = first.y * MAP_SCALE - my;
      this.origin.set(sx - Math.fround(sx - x), sy - Math.fround(sy - y));
    }
    offset.x = this.origin.x + mx;
    offset.y = this.origin.y + my;
    if (point) {
      this.boundingSphere!.makeEmpty();
      for (let slot = 0; slot < this.count; slot++) {
        const p = point(this.history[slot]!);
        this.last.set(p.x * MAP_SCALE - offset.x, p.y * MAP_SCALE - offset.y, -.5);
        this.positions.setXYZ(slot, this.last.x, this.last.y, this.last.z);
        this.boundingSphere!.expandByPoint(this.last);
      }
      this.positions.clearUpdateRanges();
      this.positions.addUpdateRange(0, this.count * 3);
      this.positions.needsUpdate = true;
    } else if (this.count && state.elapsed === this.epoch && visible === (this.drawRange.count > 0)) return;
    if (!this.count || state.elapsed > this.epoch) {
      // 末点每帧贴合实飞位置。只有走出足够距离或航向改变时，才把上一帧留作历史。
      const u = x - this.origin.x, v = y - this.origin.y;
      const a = this.count - 2;
      const dx = a < 0 ? 0 : this.last.x - this.positions.getX(a);
      const dy = a < 0 ? 0 : this.last.y - this.positions.getY(a);
      const keep = a < 0 || dx * dx + dy * dy > (range * .02) ** 2 ||
        this.errorSq(dx, dy, u - this.last.x, v - this.last.y) > (range * .0000035) ** 2;
      if (keep && this.count === this.historyLimit) this.compact(range);
      if (keep) this.append(u, v, 0, state);
      else this.write(this.count - 1, u, v, state);
    }
    this.follow = follow;
    this.epoch = state.elapsed;
    this.setDrawRange(0, visible ? this.count : 0);
    if (visible && this.count > 1) this.nearbyArcs(range);
  }

  private displayVelocity(sample: Motion): Vector2 {
    if (!this.follow) return sample.velocity;
    const moon = moonVelocity(sample.elapsed, sample.gravityModel);
    const ratio = 1 - this.follow;
    const moving = ratio ? moonVelocity(this.epoch + (sample.elapsed - this.epoch)*ratio, sample.gravityModel) : moon;
    return {
      x: sample.velocity.x - moon.x + ratio*moving.x,
      y: sample.velocity.y - moon.y + ratio*moving.y
    };
  }

  /** 高倍率下相邻帧可能相距数公里。只在镜头附近用实飞位置和速度做三次 Hermite 插值，
   * 细分顶点放在剩余槽位，用索引后半段串联，绝不写回历史或参与精简。 */
  private nearbyArcs(range: number): void {
    const p = this.positions, order = this.index!;
    const margin = 1.5 * range;
    let extra = 0, cursor = order.count, next = this.count - 1;
    for (let i = next; i > 0 && extra + 9 <= this.capacity - this.historyLimit; i--) {
      const ax = p.getX(i - 1), ay = p.getY(i - 1), bx = p.getX(i), by = p.getY(i);
      const x = this.last.x, y = this.last.y;
      if (Math.max(ax,bx) < x-margin || Math.min(ax,bx) > x+margin ||
          Math.max(ay,by) < y-margin || Math.min(ay,by) > y+margin) continue;
      const dx = bx - ax, dy = by - ay, length = Math.hypot(dx,dy);
      if (length < range * .5) continue;
      const a = this.history[i - 1]!, b = this.history[i]!;
      const scale = (b.elapsed - a.elapsed) * MAP_SCALE;
      const u = this.displayVelocity(a), v = this.displayVelocity(b);
      const ux = u.x*scale - dx, uy = u.y*scale - dy, vx = dx - v.x*scale, vy = dy - v.y*scale;
      // 不跨越速度方向突变的采样，避免在急转或长时间空白处补出虚假的回环。
      if (Math.max(Math.hypot(ux,uy), Math.hypot(vx,vy)) > length * .5) continue;
      const mid = ((x-ax)*dx + (y-ay)*dy) / (length*length);
      const lo = Math.max(0, mid - margin/length), hi = Math.min(1, mid + margin/length);
      if (lo >= hi) continue;
      while (next >= i) order.setX(--cursor, next--);
      for (let j = 8; j >= 0; j--) {
        const t = lo + (hi-lo)*j/8;
        if (t <= 0 || t >= 1) continue;
        const w = 1 - t, slot = this.count + extra++;
        const point = this.interpolated.set(ax + t*dx + t*w*(w*ux + t*vx), ay + t*dy + t*w*(w*uy + t*vy), -.5);
        p.setXYZ(slot, point.x, point.y, point.z);
        this.boundingSphere!.expandByPoint(point);
        order.setX(--cursor, slot);
      }
    }
    if (!extra) return;
    while (next >= 0) order.setX(--cursor, next--);
    order.clearUpdateRanges();
    order.addUpdateRange(cursor, order.count - cursor);
    order.needsUpdate = true;
    this.dirty(this.count * 3, extra * 3);
    this.setDrawRange(cursor, order.count - cursor);
  }

  append(x: number, y: number, spacing: number, state?: Motion): void {
    if (this.count && (x - this.last.x) ** 2 + (y - this.last.y) ** 2 <= spacing ** 2) return;
    this.write(this.cursor, x, y, state);
    this.cursor = (this.cursor + 1) % this.capacity;
    this.count = Math.min(this.capacity, this.count + 1);
    this.setDrawRange(this.count === this.capacity ? this.cursor : 0, this.count);
  }

  private write(slot: number, x: number, y: number, state?: Motion): void {
    this.history[slot] = state;
    this.last.set(x, y, -0.5);
    this.boundingSphere!.expandByPoint(this.last);
    this.positions.setXYZ(slot, x, y, this.last.z);
    this.dirty(slot * 3, 3);
  }

  private dirty(start: number, count: number): void {
    const pending = this.positions.updateRanges[0];
    if (pending) {
      // 不可见或显卡挂起期间可能积累多次写入，合并后范围仍受容量限制。
      const end = Math.max(start + count, pending.start + pending.count);
      pending.start = Math.min(start, pending.start);
      pending.count = end - pending.start;
    } else this.positions.addUpdateRange(start, count);
    this.positions.needsUpdate = true;
  }
}

// 主线和推力线需要容纳 4096 步滑行、稠密推力段与事件点，不能等距跳过急转弯。
export const FORECAST_CAPACITY = 5120;

// 以当前弦为横轴，用相邻第三点确定抛物线的弯曲量。折返或陡转时保留原始折线。
function chordBend(points: readonly Vector2[], i: number): number {
  const a = points[i]!, b = points[i + 1]!, c = points[i + 2] ?? points[i - 1];
  if (!c) return 0;
  const dx = b.x - a.x, dy = b.y - a.y;
  const x = c.x - a.x, y = c.y - a.y;
  const dot = dx*x + dy*y, lengthSq = dx*dx + dy*dy;
  if (!lengthSq || (dot >= 0 && dot <= lengthSq)) return 0;
  const curve = (dx*y - dy*x) / (dot * (1 - dot / lengthSq));
  return Math.abs(curve) < .03 ? curve : 0;
}

// 在正交画布上为两边各留一个像素的插值带。用线段有符号距离估计覆盖率，
// 不依赖显卡是否提供多重采样，也不移动或混合相邻帧的物理顶点。
function orbitInk(color: number, opacity: number) {
  const ink = new LineMaterial({ color, linewidth: 1.8, opacity, transparent:true, depthWrite:false });
  ink.uniforms.returnFade = { value: 0 };
  ink.vertexShader = `
    attribute vec3 instanceStart, instanceEnd;
    attribute vec2 instanceCurve;
    varying float travelled;
    uniform vec2 resolution;
    uniform float linewidth;
    varying vec2 edge;
    void main(){
      vec4 a=projectionMatrix*modelViewMatrix*vec4(instanceStart,1.);
      vec4 b=projectionMatrix*modelViewMatrix*vec4(instanceEnd,1.);
      vec2 delta=(b.xy-a.xy)*resolution;
      float extent=length(delta);
      vec2 axis=delta/max(1.e-7,extent);
      // 放大到只看得见长弦的一小段时，在相机外沿二次弧裁切，两端物理样本不动。
      float margin=1.06*length(resolution);
      float u=0.,v=1.;
      if(extent>margin && instanceCurve.x!=0.) {
        float center=-dot(a.xy*resolution,axis);
        u=clamp((center-margin)/extent,0.,1.);
        v=clamp((center+margin)/extent,0.,1.);
        vec2 bend=vec2(-delta.y,delta.x)*instanceCurve.x;
        vec2 p=a.xy, q=b.xy;
        a.xy=mix(p,q,u)+bend*(u*(1.-u))/resolution;
        b.xy=mix(p,q,v)+bend*(v*(1.-v))/resolution;
        axis=normalize(delta+bend*(1.-u-v));
      }
      float along=instanceCurve.y+length(instanceEnd.xy-instanceStart.xy)*(position.y<.5?u:v);
      travelled=along*projectionMatrix[1][1]*.5;
      float cap=position.y-clamp(position.y,0.,1.);
      float width=linewidth+1.6;
      vec2 offset=vec2(axis.y,-axis.x)*position.x+axis*cap;
      vec4 clip=position.y<.5?a:b;
      clip.xy+=offset*width/resolution;
      gl_Position=clip;
      edge=vec2(position.x,cap)*width*.5;
    }`;
  ink.fragmentShader = `
    uniform vec3 diffuse;
    uniform float opacity, linewidth, returnFade;
    varying float travelled;
    varying vec2 edge;
    void main(){
      float d=length(edge)-linewidth*.5;
      float pixel=max(length(vec2(dFdx(edge.x),dFdy(edge.x))),.12);
      float coverage=1.-smoothstep(-.6*pixel,.6*pixel,d);
      // 高度很小时，远地点另一侧的回落弧可能再次穿过同一窄窗。
      float strength=1.-returnFade*smoothstep(1.4,3.5,travelled);
      gl_FragColor=vec4(diffuse,opacity*coverage*strength);
      #include <colorspace_fragment>
    }`;
  return ink;
}

/** 历史点的顺序会随环形写入和近景细分改变。绘制缓冲只展开索引，不改变实飞样本。 */
export class TrailLine extends Line2 {
  readonly source: TrailGeometry;
  private pointVersion = -1;
  private orderVersion = -1;

  constructor(capacity: number) {
    const geometry = new LineGeometry().setPositions(new Float32Array(capacity * 3));
    super(geometry, orbitInk(0xffd075, .88));
    this.source = new TrailGeometry(capacity);
    geometry.boundingSphere = this.source.boundingSphere;
    geometry.setAttribute("instanceCurve", new THREE.InstancedBufferAttribute(new Float32Array((capacity - 1)*2), 2));
    geometry.instanceCount = 0;
    const start = geometry.getAttribute("instanceStart") as THREE.InterleavedBufferAttribute;
    start.data.setUsage(THREE.DynamicDrawUsage);
    this.material.linewidth = 1.55;
    // 在预报之后混合，近圆轨道的整圈主线才不会盖掉刚飞过的金线。仍由地月和箭体遮挡。
    this.renderOrder = .5;
    this.position.z = -8;
  }

  sync(): void {
    const source = this.source;
    const points = source.getAttribute("position") as THREE.BufferAttribute;
    const order = source.index!;
    const { start, count } = source.drawRange;
    const segments = Math.max(0, count-1);
    if (this.pointVersion === points.version && this.orderVersion === order.version
      && this.geometry.instanceCount === segments) return;
    this.pointVersion = points.version;
    this.orderVersion = order.version;
    this.geometry.instanceCount = segments;
    const a = this.geometry.getAttribute("instanceStart") as THREE.InterleavedBufferAttribute;
    const b = this.geometry.getAttribute("instanceEnd");
    a.data.clearUpdateRanges();
    if (!segments) return;
    let from = order.getX(start);
    for (let i = 0; i < segments; i++) {
      const to = order.getX(start + i + 1);
      a.setXYZ(i, points.getX(from), points.getY(from), points.getZ(from));
      b.setXYZ(i, points.getX(to), points.getY(to), points.getZ(to));
      from = to;
    }
    a.data.addUpdateRange(0, segments * a.data.stride);
    a.needsUpdate = true;
  }
}

/** WebGL 原生线宽常被限制成一个像素，用固定数量的实例化线段保持屏幕线宽。 */
export class OrbitLine extends Line2 {
  private readonly pool: THREE.Vector3[] = [];
  private readonly projected: THREE.Vector3[] = [];
  private readonly curves: THREE.InstancedBufferAttribute;

  constructor(color: number, opacity: number, private readonly capacity = 1040) {
    const geometry = new LineGeometry().setPositions(new Float32Array(capacity * 3));
    super(geometry, orbitInk(color, opacity));
    const start = geometry.getAttribute("instanceStart") as THREE.InterleavedBufferAttribute;
    start.data.setUsage(THREE.DynamicDrawUsage);
    this.curves = new THREE.InstancedBufferAttribute(new Float32Array(start.count*2), 2);
    geometry.setAttribute("instanceCurve", this.curves.setUsage(THREE.DynamicDrawUsage));
    geometry.instanceCount = 0;
  }

  /** 返回本帧有效的投影点，下一帧覆盖。每条线最多分配固定容量个向量。 */
  project(path: readonly Vector2[], origin?: Vector2): readonly THREE.Vector3[] {
    const count = Math.min(path.length, this.capacity);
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

  get tip() { return this.visible ? this.projected.at(-1) : undefined; }

  /** 静态预报下拖动地图只需更换缓冲原点，仍保留原来的双精度投影。 */
  rebase(origin: Vector2): void {
    if (!this.visible || (origin.x === this.position.x && origin.y === this.position.y)) return;
    this.writeSegments(this.projected, origin);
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
    if (inertial && count !== Math.min(inertial.length, this.capacity)) return Infinity;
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
    this.writeSegments(points, origin);
    const count = this.geometry.instanceCount;
    this.curves.clearUpdateRanges();
    if (!count) return;
    let travelled = 0;
    for (let i = 0; i < count; i++) {
      this.curves.setXY(i, chordBend(points, i), travelled);
      travelled += points[i]!.distanceTo(points[i+1]!);
    }
    this.curves.addUpdateRange(0, count * 2);
    this.curves.needsUpdate = true;
  }

  private writeSegments(points: THREE.Vector3[], origin?: Vector2): void {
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
