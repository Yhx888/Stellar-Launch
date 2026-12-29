import * as THREE from "three";

/** 同一张纸按顺序铺色，所有凸片共用一个平面和一次绘制。 */
export function paperLayer() {
  const vertices: number[] = [], colors: number[] = [];
  const rgb = new THREE.Color();
  function face(tone: number, ...p: number[]) {
    rgb.setHex(tone);
    for (let i = 4; i < p.length; i += 2) {
      vertices.push(p[0]!, p[1]!, 0, p[i - 2]!, p[i - 1]!, 0, p[i]!, p[i + 1]!, 0);
      for (let k = 0; k < 3; k++) colors.push(rgb.r, rgb.g, rgb.b);
    }
  }
  function rect(tone: number, x: number, y: number, width: number, height: number) {
    face(tone, x, y, x + width, y, x + width, y + height, x, y + height);
  }
  function line(tone: number, x: number, y: number, u: number, v: number, w: number) {
    const r = w * .5 / Math.hypot(u - x, v - y);
    const a = (v - y) * r, b = (x - u) * r;
    face(tone, x - a, y - b, x + a, y + b, u + a, v + b, u - a, v - b);
  }
  function disc(tone: number, x: number, y: number, rx: number, ry = rx, n = 24) {
    const p = [];
    for (let i = 0; i < n; i++) {
      const a = i * Math.PI * 2 / n;
      p.push(x + rx * Math.cos(a), y + ry * Math.sin(a));
    }
    face(tone, ...p);
  }
  function mesh(name: string, order: number, transparent = true) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    const material = new THREE.MeshBasicMaterial({
      vertexColors: true, transparent, depthWrite: !transparent, side: THREE.DoubleSide
    });
    material.forceSinglePass = true;
    const piece = new THREE.Mesh(geometry, material);
    piece.name = name;
    piece.renderOrder = order;
    return piece;
  }
  return { face, rect, line, disc, mesh, count: () => vertices.length / 3 };
}
