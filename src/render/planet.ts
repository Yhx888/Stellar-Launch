import * as THREE from "three";
import { globeArt } from "./planetArt";
import { halftone, LIGHT, toonLight } from "./toon";

const horizonSegments = 128;

/**
 * 等比例的整颗天体，用于地图和远景。拉近到地表时改用相对当地切点的弧面，
 * 球心平移留在双精度侧，单精度中保留厘米级高度。
 */
export function planet(radius: number, lunar: boolean) {
  const span = { value: 0 }, axis = { value: new THREE.Vector3(0, 1, 0) };
  const extent = { value: 1 }, cameraHeight = { value: 0 }, localArc = { value: false }, detail = { value: .001 };
  const size = new THREE.Vector2();
  const material = new THREE.ShaderMaterial({
    defines: lunar ? { LUNAR: 1 } : {},
    uniforms: {
      radius: { value: radius }, extent, opacity: { value: 1 }, axis, span, cameraHeight, localArc, detail,
      sun: { value: LIGHT }, dotSize: toonLight.dot
    },
    vertexShader: `
      attribute vec2 horizon;
      uniform float radius, span, cameraHeight;
      uniform vec3 axis;
      uniform bool localArc;
      varying vec2 p, site;
      void main(){
        if(localArc) {
          vec2 q=horizon*span;
          q.y-=q.x*q.x/(1.+sqrt(1.-q.x*q.x));
          site=q;
          vec2 east=vec2(axis.y,-axis.x);
          p=axis.xy*(1.+q.y)+east*q.x;
          vec2 offset=radius*(axis.xy*(q.y-cameraHeight)+east*q.x);
          gl_Position=projectionMatrix*vec4(mat2(modelViewMatrix)*offset,modelViewMatrix[3].z,1.);
        } else {
          p=position.xy/radius;
          site=vec2(dot(p,vec2(axis.y,-axis.x)),dot(p,axis.xy)-1.);
          gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
        }
      }`,
    fragmentShader: `
      ${halftone}
      ${globeArt}
      uniform float opacity, detail, dotSize;
      uniform bool localArc;
      uniform vec3 sun;
      varying vec2 p, site;
      void main(){
        // 贴地时直接由弦高求纵深，不用两个接近一的数相减。
        float up=1.+site.y;
        float depth=localArc?-site.y-site.x*site.x/(up+length(vec2(site.x,up))):1.-length(p);
        vec3 n=vec3(p,sqrt(max(0.,depth*(2.-depth))));
        vec3 c=${lunar ? "moonPits(moonSkin(n,detail),p*(1.+.3*dot(p,p)),detail)" : "earthSkin(n,detail,1.)"};
        float key=dot(n,sun);
        c=mix(c*vec3(.3,.33,.66),c,dots(smoothstep(-.3,.12,key),dotSize));
        // 边缘的墨线按屏幕像素计粗细。
        float rim=1.-smoothstep(1.6,2.8,depth/detail);
        c=mix(c,${lunar ? "vec3(.09,.09,.22)" : "vec3(.72,.94,1.)"},rim);
        gl_FragColor=vec4(c,opacity);
      }`,
    transparent: true
  });
  const disc = new THREE.Mesh(new THREE.CircleGeometry(radius, lunar ? 4096 : 8192), material);
  // 复用圆盘的三角扇索引。弧两端和扇心各留两倍半对角线，转动镜头也能铺满地面。
  const horizon = new THREE.BufferAttribute(new Float32Array(disc.geometry.getAttribute("position").count * 2), 2);
  horizon.setXY(0, 0, -2);
  for (let i = 0; i <= horizonSegments; i++) horizon.setXY(i + 1, 2 - 4*i/horizonSegments, 0);
  disc.geometry.setAttribute("horizon", horizon);
  disc.onBeforeRender = (renderer, _scene, camera) => {
    const x = camera.position.x - disc.position.x, y = camera.position.y - disc.position.y;
    const distance = Math.hypot(x, y);
    span.value = camera instanceof THREE.OrthographicCamera ? Math.hypot(camera.right, camera.top) / radius : 0;
    detail.value = extent.value / Math.max(1, renderer.getSize(size).y);
    const above = cameraHeight.value = (distance - radius) / radius;
    const near = distance > 0 && span.value > 0 && above < span.value;
    localArc.value = near && span.value < .05 && above >= -span.value;
    disc.geometry.setDrawRange(0, localArc.value ? horizonSegments * 3 : disc.geometry.index!.count);
    if (near) axis.value.set(x / distance, y / distance, 0);
  };
  disc.renderOrder = -5;
  return disc;
}
