import * as THREE from "three";
import { MAP_SCALE, MODEL_SCALE, PRINT_UNIT, rocketVisualCenterY } from "./framing";
import { PIER_HEIGHT } from "./launchSite";
import { globeArt, moonBasins } from "./planetArt";

const centerToWater = (rocketVisualCenterY(0) + PIER_HEIGHT) / PRINT_UNIT;
const launchCount = 24;
const scatterHeight = 495;

// 海面是插画中的倒影，和真实天体共用同一张剪纸。它不进入地图、弹道或碰撞数据。
const water = `
  ${globeArt}
  varying vec2 screen;
  uniform vec2 size, sunPath;
  uniform vec3 reflection;
  uniform float shore, progress, imageOpacity, opacity, waveSpeed;
  uniform bool lunar;

  float hash21(vec2 p) {
    vec3 a=fract(p.xyx*vec3(.1031,.103,.0973));
    a+=dot(a,a.yzx+33.33);
    return fract((a.x+a.y)*a.z);
  }

  // 三道短纹交替切开月影，以月影半径计量。
  float ripple(vec2 p, vec2 a, vec2 b, float h) {
    float t=clamp((p.x-a.x)/(b.x-a.x),0.,1.);
    float d=abs(p.y-mix(a.y,b.y,t));
    float taper=min(1.,4.*min(t,1.-t));
    return smoothstep(-.005,.005,h*taper-d)*step(a.x,p.x)*step(p.x,b.x);
  }
  void main(){
    vec2 pix=screen*size;
    float depth=(shore-pix.y)/size.y;
    if (depth<0.) discard;
    float v=1.-pix.y/max(1.,shore);
    // 水面先接住天边的颜色，再沉到各自的深色。月海用紫色，与地球的青色分开。
    vec3 top=lunar?vec3(1.,.765,.600):vec3(.988,.820,.714);
    vec3 near=lunar?vec3(.780,.510,.608):vec3(.427,.773,.757);
    vec3 deep=lunar?vec3(.239,.220,.455):vec3(.133,.384,.525);
    float band=lunar?.34:.13;
    vec3 sea=mix(top,near,smoothstep(0.,band,v));
    sea=mix(sea,deep,max(0.,(v-band)/(1.-band)));
    if (!lunar) {
      // 桥面挡住了日光，只有拱洞下方能看见碎开的暖色高光。
      vec2 q=vec2(pix.x-sunPath.x,shore-pix.y)/max(1.,sunPath.y);
      float span=.45+.18*q.y;
      float glow=(1.-smoothstep(.0,span,abs(q.x)))*(1.-smoothstep(.0,1.71,q.y));
      float slit=ripple(q,vec2(-.77,.021),vec2(.81,.02),.011)
        +ripple(q,vec2(-.46,.069),vec2(.32,.067),.009)
        +ripple(q,vec2(-.24,.147),vec2(.5,.145),.012)
        +ripple(q,vec2(-.36,.265),vec2(.11,.264),.008)
        +ripple(q,vec2(-.15,.43),vec2(.182,.429),.006);
      sea=mix(sea,vec3(1.,.937,.718),(.41*glow+.66*slit)*(1.-progress));
    }
    float wave=waveSpeed*progress-length(vec2(screen.x-.5,depth*.52));
    float strike=exp(-abs(wave)*160.)*smoothstep(.035,.24,progress);
    vec2 p=vec2(pix.x-reflection.x,reflection.y-pix.y)/reflection.z;
    float seed=hash21(vec2(floor((p.y+1.)*15.),4.));
    float broken=smoothstep(.0,.27,wave+.05);
    p.x+=((seed-.5)*1.67+sin(38.*p.y-5.*progress)*.057)*broken;
    float disc=1.-smoothstep(.993,1.007,length(p));
    float scatter=smoothstep(seed*.47,.61+seed*.3,broken);
    if (abs(p.x)<1.63 && abs(p.y)<1.05) {
      vec3 paper=vec3(1.,.965,.824);
      vec3 art=lunar?earthGlobe(p):paper;
      float cut=max(max(ripple(p,vec2(-1.39,-.31),vec2(-.35,-.312),.018),
        ripple(p,vec2(.1,.461),vec2(1.29,.439),.019)),ripple(p,vec2(-1.1,.719),vec2(.6,.699),.017));
      float foam=max(max(ripple(p,vec2(-1.56,-.348),vec2(-.55,-.337),.012),
        ripple(p,vec2(-.139,.487),vec2(1.529,.467),.014)),ripple(p,vec2(-1.37,.683),vec2(.18,.7),.011));
      float ink=imageOpacity*(1.-scatter)*(1.-.18*smoothstep(-1.,1.,p.y));
      sea=mix(sea,art,ink*disc);
      sea=mix(sea,lunar?vec3(.584,.404,.565):vec3(.286,.647,.690),cut*ink);
      sea=mix(sea,paper,foam*ink);
    }
    sea=mix(sea,vec3(1.,.958,.759),strike*.34);
    float edge=lunar?smoothstep(0.,.029,depth):1.;
    float fade=1.-smoothstep(.27,.91,progress);
    gl_FragColor=vec4(sea,edge*fade*opacity);
  }`;

const starVertex = `
  attribute vec4 launch;
  uniform bool lunar;
  uniform vec2 size;
  uniform float progress, pixelRatio;
  uniform vec3 reflection;
  varying float fade;
  varying vec3 tint;
  void main(){
    float seed=position.z;
    tint=mix(vec3(1.,.83,.254),vec3(1.,1.,.947),step(.48,seed));
    if (!lunar) {
      gl_Position=vec4(launch.xy/size*2.-1.,0.,1.);
      gl_PointSize=launch.z*pixelRatio;
      fade=launch.w;
      return;
    }
    vec2 origin=reflection.xy+reflection.z*position.xy;
    float hit=length(vec2(origin.x/size.x-.5,(reflection.y-origin.y)/size.y*.52))/.96;
    float t=clamp((progress-hit-.07*seed)/(.62-.17*seed),0.,1.);
    float bend=sin(t*3.14159265);
    vec2 q=origin;
    q.x+=size.x*((.52-origin.x/size.x)*t*t+.16*bend*(seed-.21));
    q.y+=size.y*(.19*t+.58*t*t)*(.69+seed*.65);
    float radius=seed>.87?16.:3.+4.*seed;
    gl_Position=vec4(q/size*2.-1.,0.,1.);
    gl_PointSize=radius*pixelRatio*(.7+.68*bend);
    float center=length((q-size*.5)/vec2(40.,85.));
    fade=smoothstep(0.,.14,t)*(1.-smoothstep(.48,1.,t))*smoothstep(.77,1.33,center);
  }`;

const starFragment = `
  uniform float opacity;
  varying float fade;
  varying vec3 tint;
  void main(){
    vec2 p=sqrt(abs(gl_PointCoord-.5));
    float star=1.-smoothstep(.57,.726,p.x+p.y);
    gl_FragColor=vec4(tint,star*fade*opacity);
  }`;

export function buildTide(scene: THREE.Scene, controlsHeight = 0) {
  const uniforms = {
    size: { value: new THREE.Vector2() }, reflection: { value: new THREE.Vector3() },
    shore: { value: 0 }, progress: { value: 0 }, pixelRatio: { value: 1 },
    sunPath: { value: new THREE.Vector2() }, opacity: { value: 1 }, waveSpeed: { value: .96 },
    lunar: { value: false }, basins: { value: moonBasins }, imageOpacity: { value: .8 }
  };
  const shared = { uniforms, transparent: true, depthTest: false, depthWrite: false };
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(2,2), new THREE.ShaderMaterial({
    ...shared, fragmentShader: water, vertexShader: `
      varying vec2 screen;
      void main(){screen=uv; gl_Position=vec4(position.xy,0.,1.);}`
  }));
  // 发射时只点亮其中一部分，月海汇聚时仍用完整的星群。
  const points = new Float32Array(72*3);
  for (let i=0; i<points.length/3; i++) {
    const a = i*2.39996323;
    const radius = Math.sqrt((i+.5)*3/points.length);
    points.set([Math.cos(a)*radius, Math.sin(a)*radius, (i*.75487766)%1],i*3);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(points,3));
  const launch = new THREE.BufferAttribute(new Float32Array(points.length / 3 * 4), 4).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("launch", launch);
  const sparks = new THREE.Points(geometry, new THREE.ShaderMaterial({
    ...shared, vertexShader: starVertex, fragmentShader: starFragment
  }));
  sea.name = "镜海";
  sparks.name = "倒影星屑";
  sea.renderOrder = -3.5;
  sparks.renderOrder = -2.5;
  sparks.frustumCulled = sea.frustumCulled = false;
  scene.add(sea,sparks);
  let scattered = false;
  const previousLaunch = new THREE.Vector4();

  return (width: number, height: number, ratio: number, horizon: number, altitude: number,
    moonHeight: number, map: boolean, preview: boolean, unit: number, coast: number, local = 1) => {
    const lunar = moonHeight < altitude;
    const gap = Math.max(0,lunar ? moonHeight : altitude);
    const progress = Math.sqrt(gap / (lunar ? 350 : scatterHeight));
    const opacity = map ? 0 : lunar ? local : coast;
    // 高空回落经过发射港时不会再触发一次发射波，返回待发台才重置。
    if (preview || altitude <= 0) scattered = false;
    else if (altitude >= scatterHeight) scattered = true;
    uniforms.opacity.value = opacity;
    sea.visible = opacity > 0 && progress < .91;
    sparks.visible = opacity > 0 && progress > .08 && progress < 1 && (lunar || !scattered);
    if (!sea.visible && !sparks.visible) return;
    uniforms.lunar.value = lunar;
    uniforms.waveSpeed.value = .96;
    geometry.setDrawRange(0, lunar ? points.length/3 : launchCount);
    uniforms.imageOpacity.value = lunar ? .86 : .8;
    uniforms.progress.value = progress;
    uniforms.pixelRatio.value = ratio;
    uniforms.size.value.set(width,height);
    const shore = (1-horizon-(lunar ? .075 : 0))*height;
    uniforms.shore.value = shore;
    uniforms.sunPath.value.set(width*(preview ? 974/1440 : .5), 136*unit);
    // 首页沿用母稿。固定近景下水带较浅，月影放在驾驶台左侧，地球倒影落在仪表上方。
    let r = preview ? 101*unit : Math.min(height*.098,width*.071);
    let y = preview ? shore*167/325 : shore*.49;
    // 让出驾驶台所在的水带。以待发水深确定大小，升空时月影仍与桥基同步退场。
    const margin = preview ? 0 : controlsHeight;
    if (lunar && margin > 0) {
      const water = Math.max(0,shore-margin);
      r = Math.max(1,Math.min(r,water*.425));
      y = margin + water*.5;
      uniforms.imageOpacity.value *= THREE.MathUtils.smoothstep(water,8,60);
    }
    const depth = Math.max(0, height * .5 - centerToWater * unit);
    if (!preview && !lunar) {
      // 用当前倍率下待发时的水深排版。离架后水线和月影一起退场，星屑原点不会追着屏底跑。
      y = shore - .51 * depth;
      // 水带不足三个半径时逐渐收小月影，在原尺寸处斜率为零。完全淡出后仍给着色器保留非零除数。
      const fit = Math.min(1, depth / (3 * r));
      r = Math.max(1, r * fit * (1 + fit * (1 - fit)));
      // 升空时由波纹逐片打散月影。若按下缘裁切位置调暗整轮月影，放大后会在几帧内闪灭。
      uniforms.imageOpacity.value *= THREE.MathUtils.smoothstep(depth, 8, 42);
    }
    const inset = Math.min(.4*width, Math.max(272+1.15*r, width*(lunar ? .359 : .304)));
    const x = preview ? 464/1440*width : margin && !lunar ? Math.min(width*.29,width/2 - 220 - r) : inset;
    uniforms.reflection.value.set(x, y, r);
    if (preview || lunar) return;

    // 放大时水带较浅，让波峰在月影移出画面前抵达。水面始终随实际高度移动。
    const scale = unit * MAP_SCALE / (PRINT_UNIT * MODEL_SCALE);
    const distance = Math.hypot(x/width - .5, depth*.51/height*.52);
    const speed = THREE.MathUtils.clamp(distance * Math.sqrt(scatterHeight*scale / Math.max(1, depth*.26)), .96, 2.6);
    uniforms.waveSpeed.value = scattered ? 0 : speed;
    if (!sparks.visible) return;
    if (previousLaunch.x === width && previousLaunch.y === height &&
        previousLaunch.z === unit && previousLaunch.w === progress) return;
    previousLaunch.set(width, height, unit, progress);
    const spread = r * Math.sqrt(points.length / (3 * launchCount));
    for (let i = 0; i < launchCount; i++) {
      const ox = x + spread * points[i*3]!, oy = .49*depth + spread * points[i*3+1]!;
      const seed = points[i*3+2]!;
      const hit = Math.max(.08, (Math.hypot(ox/width - .5, (depth-oy)/height*.52) + .024*seed) / speed);
      const t = THREE.MathUtils.clamp((progress - hit) / (.59 + .09*seed), 0, 1);
      // 用击中瞬间的月影高度做起点。脱离后若继续减去当前水线位移，星光会沉到屏外再闪回。
      const atHit = hit*hit*scatterHeight;
      const drop = atHit*scale - 117*unit*THREE.MathUtils.smoothstep(atHit, 0, 300);
      const bend = Math.sin(t*Math.PI);
      const py = oy - drop + height*t*(.62 - .22*t)*(.8 + .43*seed);
      const drift = (.445*width - ox)*t*t + .09*width*bend*(seed - .05);
      const px = ox + drift * THREE.MathUtils.smoothstep(py, margin*.53, margin*1.76 + 1);
      const size = (seed > .81 ? 15 : 4 + 4*seed) * (.72 + .42*bend);
      const fade = THREE.MathUtils.smoothstep(t, 0, .15) * (1 - THREE.MathUtils.smoothstep(t, .28, .86));
      launch.setXYZW(i, px, py, size, fade * uniforms.imageOpacity.value);
    }
    launch.clearUpdateRanges();
    launch.addUpdateRange(0, launchCount * 4);
    launch.needsUpdate = true;
  };
}
