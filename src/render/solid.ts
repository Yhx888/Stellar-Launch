import * as THREE from "three";

export type Point = readonly [number, number, number];
type Tone = number | ((height: number, turn: number) => number);

/** 把盒子、管件和旋转体合进同一份网格，一组建筑只占一次绘制。 */
export function solid() {
  const positions: number[] = [], normals: number[] = [], colors: number[] = [];
  const rgb = new THREE.Color(), a = new THREE.Vector3(), b = new THREE.Vector3(), n = new THREE.Vector3();

  function push(p: Point, q: Point) {
    positions.push(...p);
    normals.push(...q);
    colors.push(rgb.r, rgb.g, rgb.b);
  }
  /** 平面多边形，顶点按朝外一侧的逆时针排列。 */
  function face(tone: number, ...p: Point[]) {
    rgb.setHex(tone);
    a.set(p[1]![0]-p[0]![0], p[1]![1]-p[0]![1], p[1]![2]-p[0]![2]);
    b.set(p[2]![0]-p[0]![0], p[2]![1]-p[0]![1], p[2]![2]-p[0]![2]);
    n.crossVectors(a, b).normalize();
    const m = [n.x, n.y, n.z] as const;
    for (let i = 2; i < p.length; i++) { push(p[0]!, m); push(p[i-1]!, m); push(p[i]!, m); }
  }
  /** x、z 取中心，y 取底面。top 小于一时向上收分。 */
  function box(tone: number, x: number, y: number, z: number, w: number, h: number, d: number, top = 1, cap = tone) {
    const u = w/2, v = d/2, s = u*top, t = v*top, k = y+h;
    const A: Point = [x-u,y,z+v], B: Point = [x+u,y,z+v], C: Point = [x+u,y,z-v], D: Point = [x-u,y,z-v];
    const E: Point = [x-s,k,z+t], F: Point = [x+s,k,z+t], G: Point = [x+s,k,z-t], H: Point = [x-s,k,z-t];
    face(tone,A,B,F,E); face(tone,B,C,G,F); face(tone,C,D,H,G); face(tone,D,A,E,H);
    face(cap,E,F,G,H); face(tone,D,C,B,A);
  }
  /** 旋转体。profile 依次为半径与高度，颜色可随高度和方位变化。 */
  function lathe(tone: Tone, profile: readonly (readonly [number, number])[], x = 0, z = 0, y = 0, sides = 40, flat = false) {
    for (let i = 1; i < profile.length; i++) {
      const [r, h] = profile[i-1]!, [s, k] = profile[i]!;
      if (r === s && h === k) continue;
      const slope = Math.hypot(k-h, r-s), nr = (k-h)/slope, ny = (r-s)/slope;
      for (let j = 0; j < sides; j++) {
        const t = (j-.5)/sides*2*Math.PI, v = (j+.5)/sides*2*Math.PI, mid = j/sides*2*Math.PI;
        rgb.setHex(typeof tone === "number" ? tone : tone((h+k)/2, mid));
        const point = (radius: number, height: number, turn: number): Point =>
          [x + radius*Math.sin(turn), y+height, z + radius*Math.cos(turn)];
        const normal = (turn: number): Point => [nr*Math.sin(flat ? mid : turn), ny, nr*Math.cos(flat ? mid : turn)];
        push(point(r,h,t),normal(t)); push(point(r,h,v),normal(v)); push(point(s,k,v),normal(v));
        push(point(r,h,t),normal(t)); push(point(s,k,v),normal(v)); push(point(s,k,t),normal(t));
      }
    }
  }
  function ball(tone: Tone, x: number, y: number, z: number, r: number, squash = 1, sides = 24) {
    const rows = Math.max(6, sides >> 1);
    lathe(tone, Array.from({ length: rows+1 }, (_, i) => {
      const t = Math.PI*(i/rows-.5);
      return [r*Math.cos(t), r*squash*Math.sin(t)] as const;
    }), x, z, y, sides);
  }
  /** 两点之间的直杆，用在塔架、支腿和栏杆上。 */
  function rod(tone: number, p: Point, q: Point, r: number, sides = 6) {
    rgb.setHex(tone);
    const axis = new THREE.Vector3(q[0]-p[0], q[1]-p[1], q[2]-p[2]).normalize();
    const u = new THREE.Vector3(Math.abs(axis.y) > .9 ? 1 : 0, Math.abs(axis.y) > .9 ? 0 : 1, 0).cross(axis).normalize();
    const v = new THREE.Vector3().crossVectors(axis, u);
    for (let i = 0; i < sides; i++) {
      const [s, t] = [i, i+1].map(k => k/sides*2*Math.PI) as [number, number];
      const dir = (turn: number): Point => [0,1,2].map(k =>
        u.getComponent(k)*Math.cos(turn) + v.getComponent(k)*Math.sin(turn)) as unknown as Point;
      const at = (o: Point, m: Point): Point => [o[0]+m[0]*r, o[1]+m[1]*r, o[2]+m[2]*r];
      const m = dir(s), k = dir(t);
      push(at(p,m),m); push(at(p,k),k); push(at(q,k),k);
      push(at(p,m),m); push(at(q,k),k); push(at(q,m),m);
    }
  }
  /** 在 xy 平面画轮廓，沿 z 拉出厚度。 */
  function extrude(tone: number, shape: THREE.Shape, z: number, depth: number, segments = 28, side = tone) {
    const source = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: segments });
    const geometry = source.index ? source.toNonIndexed() : source;
    const p = geometry.getAttribute("position"), q = geometry.getAttribute("normal");
    for (let i = 0; i < p.count; i++) {
      rgb.setHex(Math.abs(q.getZ(i)) > .5 ? tone : side);
      push([p.getX(i),p.getY(i),p.getZ(i)+z], [q.getX(i),q.getY(i),q.getZ(i)]);
    }
    source.dispose();
    geometry.dispose();
  }
  function geometry() {
    const out = new THREE.BufferGeometry();
    out.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    out.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
    out.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    return out;
  }
  return { face, box, lathe, ball, rod, extrude, geometry };
}
