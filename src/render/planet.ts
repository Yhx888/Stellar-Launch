import * as THREE from "three";
import { earthShore, globeArt, moonBasins, moonShore } from "./planetArt";

// 从天体指向太阳的世界向量。地球发射场在正上方，镜头转向不改变受光面。
export const SUN_DIRECTION = Object.freeze(new THREE.Vector2(5 / 13, 12 / 13));

// 每一级地景按整周铺开，相邻两级只在远近切换时交叠。经度跨过 ±π 或视野跨档时地形连续。
export function terrainScales(extent: number, out = new THREE.Vector3()) {
  const level = Math.max(0, Math.log2(2 * Math.PI / extent));
  const coarse = 2 ** Math.floor(level);
  return out.set(coarse, coarse * 2, THREE.MathUtils.smoothstep(level % 1, .15, .85));
}

const surface = (lunar: boolean) => `
  ${globeArt}
  uniform float extent;
  uniform float opacity;
  uniform vec3 scales, axis;
  uniform float relief, localInk;
  uniform vec2 sunDirection;
  const vec3 shadowInk=${lunar ? "vec3(200.,85.,63.)" : "vec3(18.,57.,80.)"}/255.;
  varying vec2 p;
  float hash(vec2 q) {
    vec3 t = fract(q.xyx * vec3(.1031,.1030,.0973));
    t += dot(t,t.yzx + 33.33);
    return fract((t.x + t.y)*t.z);
  }
  // 在天体表面按整周衔接曲线。只在两档之间混合高度，保持剪纸的干净边缘。
  float hill(float x, float count) {
    float a=mod(floor(x),count);
    return mix(hash(vec2(a,37.)),hash(vec2(mod(a+1.,count),37.)),fract(x));
  }
  vec3 contours(float x,float n) {
    float u=x*n+fract(n*.37747)*3.31;
    float ridge=hill(u*5.+1.2,n*5.);
    float crest=hill(u*3.+.86,n*3.);
    float cape=hill(u*2.+.62,n*2.);
    float spur=hill(u*7.+.23,n*7.);
    return vec3(.76*spur+.24*cape,.74*ridge+.26*crest,.75*cape+.25*ridge);
  }
  vec3 terrain(float x) {
    return mix(contours(x,scales.x),contours(x,scales.y),scales.z);
  }
  float ridgeInk(float depth,float h,vec2 cut,float slope) {
    return mix(paperInk(depth-slope*h),paperInk(depth-slope*cut.x-cut.y),.32);
  }
  ${lunar ? moonShore : earthShore}
  void main(){
    float local=localInk;
    vec3 color=vec3(0.);
    if(local<1.) {
      // 同一个圆沿光向错开一小段，只给背光一侧露出的窄边上墨。
      float shade=paperInk(length(p-.093*sunDirection)-1.);
      color=mix(${lunar ? "moonGlobe" : "earthGlobe"}(p),shadowInk,.15*shade);
      #ifndef LUNAR
        // 低轨只余一层透亮的大气边缘。云带的经度和宽度固定，镜头转过半圈也不改变光向。
        float depth=1.-length(p);
        if(depth<.042 && extent<.42) {
          float sun=smoothstep(-.82,.72,dot(p,sunDirection));
          float rim=1.-smoothstep(.0,.011,depth);
          vec3 mist=mix(vec3(62.,161.,184.),vec3(185.,239.,216.),sun)/255.;
          color=mix(color,mist,.84*rim);
          float lon=atan(p.x,p.y)*48./6.28318530718;
          float seed=hash(vec2(floor(lon),13.));
          float u=fract(lon)-.5;
          float v=depth-(.006+.016*seed)+.003*u;
          float plume=.00096-.0031*abs(u)-abs(v);
          float wisp=.00035-.0024*abs(u-.17)-abs(v-.0017);
          float cloud=paperInk(max(plume,wisp))*smoothstep(.03,.38,seed);
          color=mix(color,paperWhite/255.,cloud*(.22+.48*sun)*(1.-smoothstep(.13,.42,extent)));
        }
      #endif
    }
    if(local>0.){
      // 天体内外都按同一有符号纵深取样，转到当地水平时仍然咬合。
      vec2 arc=vec2(atan(p.x,p.y),1.-length(p))/6.28318530718;
      vec3 h=terrain(arc.x);
      float scale=mix(scales.x,scales.y,scales.z);
      float y=arc.y*scale;
      float side=dot(p,vec2(axis.y,-axis.x))/extent;
      float rise=relief*mix(axis.z,1.,smoothstep(.076,.428,abs(side)-.18*side));
      // 近景把光向投到当地切线与径向，沿同一条山脊取第二个样点。
      float facing=dot(p,sunDirection);
      float tangent=dot(vec2(p.y,-p.x),sunDirection);
      vec2 cut=vec2(terrain(arc.x+.011*tangent/scale).y,.011*facing);
      vec3 ground=shore(y,h,rise,cut)/255.;
      ground=mix(ground,shadowInk,.13*(1.-smoothstep(-.88,.02,facing)));
      #ifdef RIDGE
        float skyline=rise*(.111-.093*h.x);
        // 最后一个像素按山高淡出，避免停画时还留半条抗锯齿边。
        float alpha=paperInk(y+skyline)*smoothstep(0.,max(.000001,fwidth(y)),skyline);
        gl_FragColor=vec4(ground,alpha*opacity);
        return;
      #else
        color=mix(color,ground,local);
      #endif
    }
    #ifdef LUNAR
      float height=max(0.,length(lander)-1.)/extent;
      if(height<.008 && footprint>0.){
        vec2 radial=normalize(lander);
        vec2 offset=(p-radial)/(footprint*extent);
        vec2 mark=vec2(dot(offset,vec2(radial.y,-radial.x)),dot(offset,radial)*14.);
        float contact=paperInk(1.-length(mark))*(1.-smoothstep(0.,.008,height));
        color=mix(color,shadowInk,.38*contact);
      }
    #endif
    gl_FragColor=vec4(color,opacity);
  }
`;

export function planet(radius: number, lunar: boolean, mapMode = () => false, magnification = () => 1) {
  const relief = { value: 0 }, localInk = { value: 0 }, span = { value: 0 };
  const axis = { value: new THREE.Vector3(0, 1, 0) };
  const extent = { value: 1 };
  const footprint = { value: 0 };
  const size = new THREE.Vector2();
  const scales = { value: terrainScales(extent.value) };
  const material = new THREE.ShaderMaterial({
    defines: lunar ? { LUNAR: 1 } : {},
    uniforms: {
      radius: { value: radius }, extent, scales, opacity: { value: 1 },
      footprint, axis, span, relief, localInk, basins: { value: moonBasins },
      sunDirection: { value: SUN_DIRECTION },
      lander: { value: new THREE.Vector2(2, 2) }
    },
    vertexShader: `
      uniform float radius;
      varying vec2 p;
      void main(){
        p=position.xy/radius;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader: surface(lunar), transparent: !lunar
  });
  const disc = new THREE.Mesh(new THREE.CircleGeometry(radius, lunar ? 4096 : 8192), material);
  // 两个三角形沿可见地平线铺开，窄片内沿多留一点弧高。真圆盘仍独自承担深度遮挡。
  const ridge = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
    defines: { ...material.defines, RIDGE: 1 },
    uniforms: material.uniforms, transparent: true, depthWrite: false,
    vertexShader: `
      uniform float radius, extent, span;
      uniform vec3 axis;
      varying vec2 p;
      void main(){
        float h=mix(-span*span-.005*extent,.17*extent,uv.y);
        p=axis.xy*(1.+h)+vec2(axis.y,-axis.x)*(position.x*2.*span);
        gl_Position=projectionMatrix*modelViewMatrix*vec4(p*radius,0.,1.);
      }`,
    fragmentShader: material.fragmentShader
  }));
  ridge.name = "远山";
  ridge.frustumCulled = false;
  ridge.position.z = -4;
  ridge.renderOrder = -3.75;
  disc.add(ridge);
  disc.onBeforeRender = ridge.onBeforeRender = (renderer, _scene, camera) => {
    terrainScales(extent.value, scales.value);
    // 脚垫外缘离箭轴约 39 个 CSS 像素。只读取渲染器缓存尺寸，避免二次测量页面布局。
    const zoom = lunar ? magnification() : 1;
    footprint.value = lunar && extent.value < .05 ? 46 * zoom / renderer.getSize(size).y : 0;
    const x = camera.position.x - disc.position.x, y = camera.position.y - disc.position.y;
    const distance = Math.hypot(x, y);
    span.value = camera instanceof THREE.OrthographicCamera ? Math.hypot(camera.right, camera.top) / radius : 0;
    const above = distance / radius - 1;
    const map = mapMode();
    const near = !map && distance > 0 && span.value > 0 && above < span.value + .17 * extent.value;
    // 轨道上放大只拉近地表，不能把已经远去的近景山脊重新带回视野。
    const scale = lunar ? extent.value : Math.max(extent.value, 3*above);
    localInk.value = map ? 0 : 1 - THREE.MathUtils.smoothstep(scale, lunar ? .112 : .018, lunar ? .58 : .067);
    relief.value = near ? 1 - THREE.MathUtils.smoothstep(scale, .019, lunar ? .121 : .064) : 0;
    if (relief.value > 0) {
      // 在贴地镜头保留两只脚垫和喷口的轮廓。
      axis.value.set(x / distance, y / distance, THREE.MathUtils.smoothstep(above / extent.value / zoom, .156, .236));
    }
    ridge.geometry.setDrawRange(0, relief.value > 0 ? 6 : 0);
  };
  disc.renderOrder = -5;
  return disc;
}
