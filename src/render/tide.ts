import * as THREE from "three";
import { flightWindow, PRINT_UNIT, rocketVisualCenterY } from "./framing";
import { PIER_HEIGHT } from "./launchSite";
import { globeArt, moonBasins } from "./planetArt";

const centerToWater = (rocketVisualCenterY(0) + PIER_HEIGHT) / PRINT_UNIT;
const padRange = flightWindow(0, false);

// 海面是插画中的倒影，和真实天体共用同一张剪纸。它不进入地图、弹道或碰撞数据。
const water = `
  ${globeArt}
  varying vec2 screen;
  uniform vec2 size, sunPath;
  uniform vec3 reflection;
  uniform float shore, progress, imageOpacity, opacity;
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
    vec3 top=lunar?vec3(.99,.780,.553):vec3(.502,.835,.780);
    vec3 sea=mix(top,vec3(.275,.725,.741),min(1.,v/.24));
    sea=mix(sea,vec3(.133,.475,.576),max(0.,(v-.24)/.76));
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
    float wave=.96*progress-length(vec2(screen.x-.5,depth*.52));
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
      sea=mix(sea,vec3(.24,.667,.698),cut*ink);
      sea=mix(sea,paper,foam*ink);
    }
    sea=mix(sea,vec3(1.,.958,.759),strike*.34);
    float edge=lunar?smoothstep(0.,.029,depth):1.;
    float fade=1.-smoothstep(.27,.91,progress);
    gl_FragColor=vec4(sea,edge*fade*opacity);
  }`;

const starVertex = `
  uniform vec2 size;
  uniform float progress, pixelRatio;
  uniform vec3 reflection;
  varying float fade;
  varying vec3 tint;
  void main(){
    vec2 origin=reflection.xy+reflection.z*position.xy;
    float seed=position.z;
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
    tint=mix(vec3(1.,.83,.254),vec3(1.,1.,.947),step(.48,seed));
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

export function buildTide(scene: THREE.Scene) {
  const uniforms = {
    size: { value: new THREE.Vector2() }, reflection: { value: new THREE.Vector3() },
    shore: { value: 0 }, progress: { value: 0 }, pixelRatio: { value: 1 },
    sunPath: { value: new THREE.Vector2() }, opacity: { value: 1 },
    lunar: { value: false }, basins: { value: moonBasins }, imageOpacity: { value: .8 }
  };
  const shared = { uniforms, transparent: true, depthTest: false, depthWrite: false };
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(2,2), new THREE.ShaderMaterial({
    ...shared, fragmentShader: water, vertexShader: `
      varying vec2 screen;
      void main(){screen=uv; gl_Position=vec4(position.xy,0.,1.);}`
  }));
  // 让所有亮点从倒影里的固定位置出发。着陆时同一片星屑反向汇合，不依赖渲染帧率。
  const points = new Float32Array(72*3);
  for (let i=0; i<points.length/3; i++) {
    const a = i*2.39996323;
    const radius = Math.sqrt((i+.5)*3/points.length);
    points.set([Math.cos(a)*radius, Math.sin(a)*radius, (i*.75487766)%1],i*3);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(points,3));
  const sparks = new THREE.Points(geometry, new THREE.ShaderMaterial({
    ...shared, vertexShader: starVertex, fragmentShader: starFragment
  }));
  sea.name = "镜海";
  sparks.name = "倒影星屑";
  sea.renderOrder = -3.5;
  sparks.renderOrder = -2.5;
  sparks.frustumCulled = sea.frustumCulled = false;
  scene.add(sea,sparks);

  return (width: number, height: number, ratio: number, horizon: number, altitude: number,
    moonHeight: number, map: boolean, preview: boolean, unit: number, coast: number) => {
    const lunar = moonHeight < altitude;
    const gap = Math.max(0,lunar ? moonHeight : altitude);
    const progress = Math.sqrt(gap / (lunar ? 350 : 495));
    const opacity = map ? 0 : lunar ? 1 : coast;
    uniforms.opacity.value = opacity;
    sea.visible = opacity > 0 && progress < .91;
    sparks.visible = opacity > 0 && progress > .08 && progress < 1;
    if (!sea.visible && !sparks.visible) return;
    uniforms.lunar.value = lunar;
    uniforms.imageOpacity.value = lunar ? .86 : .8;
    uniforms.progress.value = progress;
    uniforms.pixelRatio.value = ratio;
    uniforms.size.value.set(width,height);
    const shore = (1-horizon-(lunar ? .075 : 0))*height;
    uniforms.shore.value = shore;
    uniforms.sunPath.value.set(width*(preview ? 974/1440 : .5), 136*unit);
    // 首页的月影来自 1440×900 母稿，进入驾驶后让出左下的控制区。
    let r = preview ? 101*unit : Math.min(height*.098,width*.071);
    let y = preview ? shore*167/325 : shore*.49;
    if (!preview && !lunar) {
      // 用当前倍率下待发时的水深排版。离架后水线和月影一起退场，星屑原点不会追着屏底跑。
      const padUnit = unit * flightWindow(gap, false) / padRange;
      const depth = Math.max(0, height * .5 - centerToWater * padUnit);
      y = shore - .51 * depth;
      // 水带不足三个半径时逐渐收小月影，在原尺寸处斜率为零。完全淡出后仍给着色器保留非零除数。
      const fit = Math.min(1, depth / (3 * r));
      r = Math.max(1, r * fit * (1 + fit * (1 - fit)));
      const edge = THREE.MathUtils.smoothstep(y - r, -.12 * r, .08 * r);
      uniforms.imageOpacity.value *= THREE.MathUtils.smoothstep(depth, 8, 42)
        * THREE.MathUtils.lerp(edge, 1, THREE.MathUtils.smoothstep(fit, .82, 1));
    }
    const inset = Math.min(.4*width, Math.max(272+1.15*r, width*(lunar ? .359 : .304)));
    const x = preview ? 464/1440*width : inset;
    uniforms.reflection.value.set(x, y, r);
  };
}
