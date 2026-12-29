import * as THREE from "three";
import { MODEL_SCALE } from "./framing";

/** 实体只交给透视镜头，轨迹与地图仍由原来的正交镜头绘制。 */
export const SOLID_LAYER = 1;
/** 墨线轻重写在透明通道里。人造物用粗线，云烟用细线。 */
export const INK = { heavy: 1, soft: .45, faint: .25 };

// 日光从右前上方来，屏幕平面内的方向与地月受光面一致。
export const LIGHT = new THREE.Vector3(.44, .66, .61).normalize();
// 所有实体共用一盏灯和同一套网点。
export const toonLight = {
  sun: { value: LIGHT.clone() },
  shade: { value: new THREE.Color(0x5a62b8) },
  dot: { value: 6 },
  time: { value: 0 }
};

export const halftone = `
  // 网点固定在画面上，转过四十五度，和印刷品一样。
  float dots(float level, float size) {
    vec2 q=mat2(.7071,.7071,-.7071,.7071)*gl_FragCoord.xy/size;
    float d=length(fract(q)-.5);
    float aa=clamp(1.1/size,.04,.3);
    return 1.-smoothstep(-aa,aa,d-.74*level);
  }`;

const vertex = `
  attribute vec3 color;
  varying vec3 vColor, vNormal, vView;
  uniform float time;
  uniform float flicker;
  void main(){
    vColor=color;
    vec3 p=position, m=normal;
    #ifdef USE_INSTANCING
      vec4 q=instanceMatrix*vec4(p,1.);
      m=mat3(instanceMatrix)*(m/vec3(dot(instanceMatrix[0],instanceMatrix[0]),dot(instanceMatrix[1],instanceMatrix[1]),dot(instanceMatrix[2],instanceMatrix[2])));
      #ifdef USE_INSTANCING_COLOR
        vColor*=instanceColor;
      #endif
    #else
      vec4 q=vec4(p,1.);
    #endif
    if(flicker>0.) {
      // 越靠近焰尖摆动越大，喷口处不动。
      float k=clamp((q.y+1.2)/2.4,0.,1.);
      q.xz*=1.+flicker*k*sin(q.y*9.-time*41.+atan(q.x,q.z)*2.);
    }
    vNormal=mat3(modelMatrix)*m;
    vec4 view=modelViewMatrix*q;
    vView=(vec4(view.xyz,0.)*viewMatrix).xyz;
    gl_Position=projectionMatrix*view;
  }`;

const fragment = `
  ${halftone}
  uniform vec3 sun, shade;
  uniform float dot_, opacity, ink, gloss, glow, depth;
  varying vec3 vColor, vNormal, vView;
  layout(location=0) out vec4 picture;
  layout(location=1) out vec4 form;
  void main(){
    // 淡出也按网点一粒粒散去，墨线仍有完整的边。
    if(opacity<.999 && dots(opacity*1.02,dot_*1.4)<.5) discard;
    vec3 k=pow(vColor,vec3(1./2.2));
    // 墨线按法线转折和固有色分界来描，网点和明暗不会被误认成边。
    form=vec4(glow<.5?normalize(vNormal)*.5+.5:vec3(.5),dot(k,vec3(.5,.3,.2)));
    if(glow<.5) {
      vec3 n=normalize(vNormal);
      if(!gl_FrontFacing) n=-n;
      float key=dot(n,sun);
      // 三档明暗，暗部偏向冷紫。相邻两档之间用网点过渡。
      vec3 dark=k*mix(vec3(1.),shade*1.25,.72*depth);
      vec3 mid=mix(dark,k,.62);
      float a=dots(smoothstep(-.12,.14,key),dot_);
      float b=dots(smoothstep(.37,.62,key),dot_);
      k=mix(dark,mix(mid,min(k*1.06,1.),b),a);
      vec3 h=normalize(sun-normalize(vView));
      k=mix(k,vec3(1.),gloss*smoothstep(.955,.965,dot(n,h)));
      // 背光侧补一道天光，圆柱的边缘不会糊进深色背景。
      k+=gloss*vec3(.10,.22,.38)*smoothstep(.62,.7,1.-abs(dot(n,normalize(vView))))*step(key,.05);
    }
    picture=vec4(min(k,1.),ink);
  }`;

export function toon({ ink = INK.heavy, gloss = 0, glow = false, flicker = 0, depth = 1 } = {}) {
  const material = new THREE.ShaderMaterial({
    uniforms: {
      sun: toonLight.sun, shade: toonLight.shade, dot_: toonLight.dot, time: toonLight.time,
      opacity: { value: 1 }, ink: { value: ink }, gloss: { value: gloss }, glow: { value: glow ? 1 : 0 },
      flicker: { value: flicker }, depth: { value: depth }
    },
    vertexShader: vertex, fragmentShader: fragment, side: THREE.DoubleSide,
    glslVersion: THREE.GLSL3
  });
  material.forceSinglePass = true;
  return material;
}

/** 投影是一层密网点，透出下面的地面颜色。bounds 之外没有承影面。 */
export function shadowMaterial(bounds?: { left: number; right: number; front: number; back: number }) {
  const b = bounds ?? { left: -1e9, right: 1e9, front: 1e9, back: -1e9 };
  return new THREE.ShaderMaterial({
    uniforms: { dot_: toonLight.dot, bounds: { value: new THREE.Vector4(b.left, b.right, b.back, b.front) } },
    vertexShader: `
      varying vec2 spot;
      void main(){
        #ifdef USE_INSTANCING
          vec4 p=instanceMatrix*vec4(position,1.);
        #else
          vec4 p=vec4(position,1.);
        #endif
        spot=(modelMatrix*p).xz/${MODEL_SCALE};
        gl_Position=projectionMatrix*modelViewMatrix*p;
      }`,
    fragmentShader: `
      ${halftone}
      uniform float dot_;
      uniform vec4 bounds;
      varying vec2 spot;
      layout(location=0) out vec4 picture;
      layout(location=1) out vec4 form;
      void main(){
        if(spot.x<bounds.x||spot.x>bounds.y||spot.y<bounds.z||spot.y>bounds.w) discard;
        if(dots(.8,dot_)<.5) discard;
        picture=vec4(.27,.26,.52,.02);
        form=vec4(.5,1.,.5,.8);
      }`,
    glslVersion: THREE.GLSL3, side: THREE.DoubleSide
  });
}

/** 材质的透明度沿用 Three.js 自带的字段，绘制前再换算成网点密度。 */
function syncOpacity(this: THREE.Mesh) {
  const material = this.material as THREE.ShaderMaterial;
  const opacity = material.uniforms.opacity;
  if (!opacity || opacity.value === material.opacity) return;
  opacity.value = material.opacity;
  material.uniformsNeedUpdate = true;
}

export function toonMesh(name: string, geometry: THREE.BufferGeometry, material: THREE.ShaderMaterial) {
  const mesh = new THREE.Mesh(geometry, material);
  return asSolid(mesh, name);
}

export function asSolid<T extends THREE.Mesh>(mesh: T, name: string): T {
  mesh.name = name;
  mesh.layers.set(SOLID_LAYER);
  mesh.onBeforeRender = syncOpacity;
  mesh.frustumCulled = false;
  return mesh;
}
