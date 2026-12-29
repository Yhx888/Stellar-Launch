import * as THREE from "three";
import { ROCKET_VIEW_HEIGHT } from "./framing";
import { earthShore, globeArt, moonBasins, moonShore } from "./planetArt";

// 从天体指向太阳的世界向量。地球发射场在正上方，镜头转向不改变受光面。
export const SUN_DIRECTION = Object.freeze(new THREE.Vector2(5 / 13, 12 / 13));

// 每一级地景按整周铺开，相邻两级只在远近切换时交叠。经度跨过 ±π 或视野跨档时地形连续。
export function terrainScales(extent: number, out = new THREE.Vector3()) {
  const level = Math.max(0, Math.log2(2 * Math.PI / extent));
  const coarse = 2 ** Math.floor(level);
  return out.set(coarse, coarse * 2, THREE.MathUtils.smoothstep(level % 1, .15, .85));
}

const subdivisions = 32;
const halfProfile = 2 * subdivisions;
const layers = [.179231, .483127, .716813];

// 每个中点由其在整周内的编号决定。相同地段在不同视距下复用同一个方向和振幅。
function displacement(id: number) {
  const a = Math.imul(id ^ (id >>> 16), 0x45d9f3b);
  const b = Math.imul(a ^ (a >>> 16), 0x45d9f3b) / 2147483648;
  return .4 * Math.sign(b) + .6 * b;
}

export class RidgeProfile {
  readonly knots = new Float32Array((2 * halfProfile + 1) * 3);
  readonly offset = new THREE.Vector3();
  depth = 1;
  private readonly starts = new THREE.Vector3();
  private extent = 0;

  update(longitude: number, extent: number, scales: THREE.Vector3) {
    const grid = scales.x * subdivisions;
    // 视野拉远时山带占画面的比例连续收窄，不让地平线的高度随二分档位跳变。
    this.depth = extent * (.32 + .8 / (1 + 105 * extent));
    for (let layer = 0; layer < 3; layer++) {
      // 整数部分留在双精度侧。着色器只需处理眼前一小段经度，放大后不丢失小数。
      const x = (longitude / (2 * Math.PI) + layers[layer]!) * grid;
      const start = Math.floor(x) - halfProfile;
      this.offset.setComponent(layer, x - start);
      if (extent === this.extent && start === this.starts.getComponent(layer)) continue;
      this.starts.setComponent(layer, start);
      // 天际线使用较短的山脊，下方两层保留大块的缓坡。
      const first = layer === 0 ? subdivisions / 2 : subdivisions;
      const gain = .31 * (2 * Math.PI / extent) / (scales.x * first);
      for (let i = 0; i <= 2 * halfProfile; i++) {
        let h = .5;
        // 中点位移随坡长减半。相邻视距只需淡出最宽的一级，淡入最窄的一级。
        for (let step = first; step >= 2; step /= 2) {
          const cell = Math.floor((start + i) / step);
          const count = grid / step;
          const mid = 1 - Math.abs(2 * ((start + i) / step - cell) - 1);
          const weight = step === first ? 1 - scales.z : step === 2 ? scales.z : 1;
          h += gain * step * weight * mid * displacement(count + (cell & (count - 1)));
        }
        this.knots[i * 3 + layer] = h;
      }
    }
    this.extent = extent;
  }
}

// 近景只传相对当地切点的位移。球心平移留在双精度侧，单精度中保留厘米级高度。
const horizonSegments = 128;
const localVertex = `
  uniform float radius, span, cameraHeight, terrainExtent;
  uniform vec3 axis;
  varying vec2 p, site;
  void projectLocal(vec2 q) {
    site=q;
    vec2 east=vec2(axis.y,-axis.x);
    p=axis.xy*(1.+q.y)+east*q.x;
    vec2 offset=radius*(axis.xy*(q.y-cameraHeight)+east*q.x);
    gl_Position=projectionMatrix*vec4(mat2(modelViewMatrix)*offset,modelViewMatrix[3].z,1.);
  }
`;

const surface = (lunar: boolean) => `
  ${globeArt}
  uniform float extent, terrainExtent;
  uniform bool localArc;
  uniform float opacity;
  uniform vec3 scales, axis, ridgeOffset;
  uniform vec3 knots[${2 * halfProfile + 1}];
  uniform float relief, localInk, ridgeDepth;
  uniform vec2 sunDirection;
  const vec3 shadowInk=${lunar ? "vec3(140.,66.,112.)" : "vec3(34.,34.,92.)"}/255.;
  varying vec2 p, site;
  uniform vec2 contact;
  float hash(vec2 q) {
    vec3 t = fract(q.xyx * vec3(.1031,.1030,.0973));
    t += dot(t,t.yzx + 33.33);
    return fract((t.x + t.y)*t.z);
  }
  vec3 terrain(float angle) {
    vec3 pos=clamp(ridgeOffset+angle*scales.x*(${subdivisions}./6.28318530718),0.,${2 * halfProfile - .001});
    ivec3 i=ivec3(pos);
    return mix(vec3(knots[i.x].x,knots[i.y].y,knots[i.z].z),
               vec3(knots[i.x+1].x,knots[i.y+1].y,knots[i.z+1].z),fract(pos));
  }
  float ridgeInk(float depth,float h,vec2 cut,float slope) {
    return mix(paperInk(depth-slope*h),paperInk(depth-slope*cut.x-cut.y),.32);
  }
  ${lunar ? moonShore : earthShore}
  void main(){
    float local=localInk;
    float depth;
    if(localArc) {
      float up=1.+site.y;
      depth=-site.y-site.x*site.x/(up+length(vec2(site.x,up)));
    } else depth=1.-length(p);
    vec3 color=vec3(0.);
    if(local<1.) {
      // 同一个圆沿光向错开两次，背光面叠出两层弯月。受光的边缘再留一线亮色。
      float shade=paperInk(length(p-.38*sunDirection)-1.);
      float dusk=paperInk(length(p-.13*sunDirection)-1.);
      float rimLight=paperInk(length(p+.022*min(1.,extent)*sunDirection)-1.);
      color=mix(${lunar ? "moonGlobe" : "earthGlobe"}(p),shadowInk,.2*shade+.24*dusk);
      color=mix(color,${lunar ? "vec3(1.,.985,.925)" : "vec3(.78,.95,.92)"},.6*rimLight);
      #ifndef LUNAR
        // 低轨只余一层透亮的大气边缘。云带的经度和宽度固定，镜头转过半圈也不改变光向。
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
      float side=site.x/terrainExtent;
      float angle=atan(site.x,1.+site.y);
      vec3 h=terrain(angle);
      float y=depth/ridgeDepth;
      float gap=${lunar ? "max(.095,1.4*footprint*extent/terrainExtent)" : ".095"};
      float rise=relief*mix(axis.z,1.,smoothstep(0.,.34,(abs(side)-gap)*(side<0.?1.18:.82)));
      // 近景把光向投到当地切线与径向，沿同一条山脊取第二个样点。
      float facing=dot(p,sunDirection);
      float tangent=dot(vec2(p.y,-p.x),sunDirection);
      vec2 cut=vec2(terrain(angle+.011*tangent*terrainExtent).y,.011*facing);
      vec3 ground=shore(y,h,rise,cut)/255.;
      ground=mix(ground,shadowInk,.13*(1.-smoothstep(-.88,.02,facing)));
      #ifdef RIDGE
        float skyline=rise*(.111-.093*h.x);
        // 最后一个像素按山高淡出，避免停画时还留半条抗锯齿边。
        float alpha=paperInk(y+skyline)*smoothstep(0.,max(.000001,fwidth(y)),skyline);
        gl_FragColor=vec4(ground,alpha*opacity*smoothstep(.6,1.,opacity));
        return;
      #else
        color=mix(color,ground,local);
      #endif
    }
    #ifdef LUNAR
      if(contact.y<.008 && footprint>0.){
        vec2 mark=vec2(site.x/extent-contact.x,depth*14./extent)/footprint;
        float shade=paperInk(1.-length(mark))*(1.-smoothstep(0.,.008,contact.y));
        color=mix(color,shadowInk,.38*shade);
      }
    #endif
    gl_FragColor=vec4(color,opacity);
  }
`;

export function planet(
  radius: number, lunar: boolean, mapMode = () => false, magnification = () => 1, contactRadius = () => 64
) {
  const relief = { value: 0 }, localInk = { value: 0 }, span = { value: 0 };
  const axis = { value: new THREE.Vector3(0, 1, 0) };
  const extent = { value: 1 };
  const terrainExtent = { value: 1 }, cameraHeight = { value: 0 }, localArc = { value: false };
  const lander = { value: new THREE.Vector2(2, 2) }, contact = { value: new THREE.Vector2(0, 1) };
  const footprint = { value: 0 };
  const size = new THREE.Vector2();
  const scales = { value: terrainScales(extent.value) };
  const profile = new RidgeProfile();
  const ridgeDepth = { value: 1 };
  const material = new THREE.ShaderMaterial({
    defines: lunar ? { LUNAR: 1 } : {},
    uniforms: {
      radius: { value: radius }, extent, scales, opacity: { value: 1 },
      knots: { value: profile.knots }, ridgeOffset: { value: profile.offset }, ridgeDepth,
      footprint, axis, span, relief, localInk, basins: { value: moonBasins },
      sunDirection: { value: SUN_DIRECTION }, lander, contact, terrainExtent, cameraHeight, localArc
    },
    vertexShader: `
      ${localVertex}
      attribute vec2 horizon;
      uniform bool localArc;
      void main(){
        if(localArc) {
          vec2 q=horizon*span;
          q.y-=q.x*q.x/(1.+sqrt(1.-q.x*q.x));
          projectLocal(q);
        } else {
          p=position.xy/radius;
          site=vec2(dot(p,vec2(axis.y,-axis.x)),dot(p,axis.xy)-1.);
          gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
        }
      }`,
    fragmentShader: surface(lunar), transparent: !lunar
  });
  const disc = new THREE.Mesh(new THREE.CircleGeometry(radius, lunar ? 4096 : 8192), material);
  // 复用圆盘的三角扇索引。弧两端和扇心各留两倍半对角线，转动镜头也能铺满地面。
  const horizon = new THREE.BufferAttribute(new Float32Array(disc.geometry.getAttribute("position").count * 2), 2);
  horizon.setXY(0, 0, -2);
  for (let i = 0; i <= horizonSegments; i++) horizon.setXY(i + 1, 2 - 4*i/horizonSegments, 0);
  disc.geometry.setAttribute("horizon", horizon);
  // 两个三角形沿可见地平线铺开，窄片内沿多留一点弧高。真圆盘仍独自承担深度遮挡。
  const ridge = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
    defines: { ...material.defines, RIDGE: 1 },
    uniforms: material.uniforms, transparent: true, depthWrite: false,
    vertexShader: `
      ${localVertex}
      void main(){
        float h=mix(-span*span-.005*terrainExtent,.17*terrainExtent,uv.y);
        projectLocal(vec2(position.x*2.*span,h));
      }`,
    fragmentShader: material.fragmentShader
  }));
  ridge.name = "远山";
  ridge.frustumCulled = false;
  ridge.position.z = -4;
  ridge.renderOrder = -3.75;
  disc.add(ridge);
  disc.onBeforeRender = ridge.onBeforeRender = (renderer, _scene, camera) => {
    const map = mapMode();
    // 近景放大的是同一段山脊，不能因改变视野而把山丘按比例压低。
    terrainExtent.value = map ? extent.value : Math.max(extent.value, ROCKET_VIEW_HEIGHT/radius);
    terrainScales(terrainExtent.value, scales.value);
    footprint.value = !map && lunar && extent.value < .05 ? contactRadius() * magnification() / renderer.getSize(size).y : 0;
    const x = camera.position.x - disc.position.x, y = camera.position.y - disc.position.y;
    const distance = Math.hypot(x, y);
    span.value = camera instanceof THREE.OrthographicCamera ? Math.hypot(camera.right, camera.top) / radius : 0;
    const above = cameraHeight.value = (distance - radius) / radius;
    // 地图放大到着陆点时也要保留局部弧度。地图没有地形浮雕，预报端点对应光滑球面。
    const near = distance > 0 && span.value > 0 && above < span.value + (map ? 0 : .17 * terrainExtent.value);
    localArc.value = near && span.value < .05 && above >= -span.value;
    disc.geometry.setDrawRange(0, localArc.value ? horizonSegments * 3 : disc.geometry.index!.count);
    // 轨道上放大只拉近地表，不能把已经远去的近景山脊重新带回视野。
    const scale = lunar ? extent.value : Math.max(extent.value, 3*above);
    localInk.value = map ? 0 : 1 - THREE.MathUtils.smoothstep(scale, lunar ? .112 : .018, lunar ? .58 : .067);
    relief.value = !map && near ? 1 - THREE.MathUtils.smoothstep(scale, .019, lunar ? .121 : .064) : 0;
    if (near) {
      const nx = x / distance, ny = y / distance;
      let gap = above / extent.value;
      if (lunar) {
        const point = lander.value, r = point.length();
        contact.value.set((point.x * ny - point.y * nx) / (r * extent.value), Math.max(0, (r - 1) / extent.value));
        gap = Math.min(gap, contact.value.y);
      }
      axis.value.set(nx, ny, THREE.MathUtils.smoothstep(gap, .156, .236));
      if (localInk.value > 0) {
        profile.update(Math.atan2(x, y), terrainExtent.value, scales.value);
        ridgeDepth.value = profile.depth;
      }
    }
    ridge.geometry.setDrawRange(0, relief.value > 0 && material.uniforms.opacity!.value > .6 ? 6 : 0);
  };
  disc.renderOrder = -5;
  return disc;
}
