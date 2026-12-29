import * as THREE from "three";
import { MODEL_SCALE } from "./framing";
import { globeArt } from "./planetArt";
import { halftone, LIGHT, SOLID_LAYER, toonLight } from "./toon";

/** 透视镜头到飞行平面的距离，以画面高度计。越小纵深越夸张。 */
export const DEPTH = .9;
/** 视点高出火箭中心的比例。发射台和月面因此露出顶面，海天线落在箭身中段。 */
export const EYE_LIFT = .075;
const FINE = 4096, COARSE = 2 ** 22;

export interface Backdrop {
  width: number; height: number; ratio: number;
  /** 画面高度与中心，均为场景单位。 */
  range: number; center: THREE.Vector2; roll: number;
  /** 当地竖直方向与视点离地高度。 */
  up: THREE.Vector2; ground: number; radius: number; lunar: boolean; longitude: number;
  sky: number; local: number; map: boolean; elapsed: number;
  companion: number; companionRadius: number;
  /** 屏幕上的飞行方向与速度线强度。 */
  wind: THREE.Vector3; travelled: number;
  hero?: { position: THREE.Vector3; target: THREE.Vector3; fov: number; shift: number; lift: number };
}

const backdrop = `
  ${globeArt}
  uniform mat3 look;
  uniform vec4 lens;
  uniform float eyeHeight, radius, longitude, fineTrack, coarseTrack, sky, local, elapsed, travelled, dotSize;
  uniform bool lunar, map;
  uniform vec4 companion;
  uniform vec3 wind, lamp;

  float hash(vec2 p) {
    vec3 a=fract(p.xyx*vec3(.1031,.1030,.0973));
    a+=dot(a,a.yzx+33.33);
    return fract((a.x+a.y)*a.z);
  }
  float noise(vec2 p) {
    vec2 i=floor(p), f=fract(p);
    f=f*f*(3.-2.*f);
    return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);
  }
  float fbm(vec2 p) {
    return .5*noise(p)+.26*noise(p*2.03+17.)+.15*noise(p*4.1+5.)+.09*noise(p*8.3+31.);
  }
  vec3 rgb(float r,float g,float b) { return vec3(r,g,b)/255.; }
  vec3 ray(vec2 at) {
    vec2 q=at*2.-1.;
    return look*vec3(lens.xy+q*lens.zw,-1.);
  }
  // 以天体半径为单位求视线与球面的交点。相减的两项都很小，贴地时仍有单精度可用。
  float ground(vec3 d) {
    float h=eyeHeight/radius;
    float a=dot(d,d), b=d.y*(1.+h), c=h*(2.+h);
    float k=b*b-a*c;
    if(b>=0.||k<=0.) return -1.;
    return c/(-b+sqrt(k));
  }

  // 每一级花纹的格子大小固定在地面上，只按远近决定哪一级显影。
  vec2 cell(float x,float z,float size,out vec2 id) {
    float wrap=size>512.?${COARSE}.:${FINE}.;
    float track=size>512.?coarseTrack:fineTrack;
    vec2 q=vec2(x+track,z)/size;
    id=floor(q);
    id.x=mod(id.x,wrap/size);
    return fract(q);
  }
  // 当地坐标里的落点换成天体坐标系中的单位方向。
  vec3 globe(float x,float z) {
    float lon=longitude+x/radius, lat=-z/radius;
    return vec3(sin(lon)*cos(lat),cos(lon)*cos(lat),sin(lat));
  }
  vec3 sea(float x,float z,float px,float slant,float a) {
    float far=smoothstep(.0,.36,a);
    vec3 c=mix(rgb(96.,196.,226.),rgb(22.,112.,178.),dots(smoothstep(.05,.26,a),dotSize));
    c=mix(c,rgb(12.,70.,136.),dots(smoothstep(.2,.95,a),dotSize*1.15));
    // 浪纹按透视压扁。白色的浪尖和墨色的浪谷交替出现。
    float fade=(1.-smoothstep(1.5,16.,px))*smoothstep(.012,.05,a);
    if(fade>0.) {
      float level=log2(px*74.), blend=smoothstep(.2,.8,fract(level));
      for(int k=0;k<2;k++) {
        float size=exp2(floor(level)+float(k));
        float row=exp2(floor(log2(max(px*24./slant,size*.12))));
        vec2 id;
        vec2 q=cell(x+size*.5*mod(floor(z/row),2.),0.,size,id);
        float v=fract(z/row), n=hash(id+vec2(7.3,floor(z/row)*1.7+size));
        float lens_=1.-pow(abs(2.*q.x-1.)/(.45+.5*fract(n*7.)),2.);
        float wave=(.055+.07*fract(n*31.))*lens_-abs(v-.5-.16*sin(q.x*6.3+n*9.));
        float mark=smoothstep(0.,.03,wave)*step(0.,lens_)*fade*(k==0?1.-blend:blend);
        c=mix(c,n<.3?rgb(236.,250.,250.):rgb(10.,48.,104.),mark*step(n,.58)*(n<.3?.95:.6));
      }
    }
    return c;
  }
  vec3 earthGround(float x,float z,float px,float slant,float a) {
    vec3 c=sea(x,z,px,slant,a);
    // 升高以后浪纹让位给整张地表。几何方向先转回天体坐标。
    float seen=smoothstep(250.,900.,eyeHeight);
    if(seen>0.) {
      vec3 n=globe(x,z);
      float detail=px*inversesqrt(slant)/radius;
      vec3 skin=earthSkin(n,detail,smoothstep(500.,2400.,eyeHeight));
      float land=step(0.,landHeight(n,detail*2.6));
      c=mix(c,skin,max(land*seen,dots(smoothstep(500.,1500.,eyeHeight),dotSize)));
    }
    return c;
  }
  vec3 moonGround(float x,float z,float px,float slant,float a) {
    vec3 dark=rgb(112.,116.,166.), ink=rgb(20.,20.,46.);
    vec3 c=moonSkin(globe(x,z),px*inversesqrt(slant)/radius);
    // 离镜头最近的地面压暗一档，把视线推向着陆点。
    c=mix(c,c*rgb(196.,196.,224.),dots(smoothstep(.3,1.,a),dotSize));
    float grade=log2(px*70.), level=floor(grade);
    for(int k=3;k>=0;k--) {
      float size=exp2(level+float(k));
      // 太扁的坑只剩一条线，远处干脆留白。
      float show=smoothstep(26.,60.,size/px)*smoothstep(4.,11.,size*slant/px);
      // 最大的一级先淡出，再让位给下一档，坑口不会被拦腰截断。
      if(k==3) show*=smoothstep(0.,.35,grade-level);
      if(show<=0.) continue;
      vec2 id;
      vec2 f=cell(x+size*.31*(level+float(k)),z,size,id);
      float n=hash(id+vec2(level*3.1+float(k)*3.1,5.));
      if(n>.3) continue;
      float r=.1+.3*fract(n*23.);
      vec2 p=(f-.5-(vec2(fract(n*37.),fract(n*91.))-.5)*(1.-2.6*r))/r;
      float d=length(p*(1.+.05*sin(atan(p.y,p.x)*5.+n*40.)));
      if(d>1.4) continue;
      // 光从右后方斜射。朝光的坑壁落在影子里，对面坑壁最亮。
      vec2 sunward=vec2(.78,-.62);
      float side=dot(p/max(length(p),.001),sunward);
      c=mix(c,rgb(255.,253.,244.),smoothstep(1.32,1.24,d)*step(1.,d)*step(side,.1)*show);
      float bowl=step(d,1.);
      c=mix(c,rgb(206.,206.,222.),bowl*show);
      c=mix(c,dark,bowl*step(1.,length(p+.5*sunward))*show);
      float edge=1.-smoothstep(1.,2.1,abs(d-1.)*r*size/px*mix(1.,slant,abs(p.y)/max(d,.001)));
      c=mix(c,ink,edge*show*mix(.4,1.,smoothstep(-.5,.6,side)));
    }
    return c;
  }

  vec3 stars(vec3 d,vec2 at) {
    vec3 night=mix(rgb(9.,12.,38.),rgb(20.,24.,74.),dots(smoothstep(.9,.1,at.y),dotSize*1.3));
    vec2 p=d.xy/max(.25,-d.z)+vec2(elapsed*.0011,0.);
    if(map) p=(at-.5)*vec2(lens.z/lens.w,1.)*1.7;
    float cloud=fbm(p*1.3+vec2(4.,9.));
    float veil=smoothstep(.42,.72,cloud);
    night=mix(night,rgb(40.,58.,158.),dots(veil*.8,dotSize*1.5));
    night=mix(night,rgb(122.,62.,168.),dots(smoothstep(.55,.8,cloud+.12*noise(p*6.))*.62,dotSize*1.5));
    if(map) return mix(night,rgb(13.,17.,52.),.55);
    for(int k=0;k<3;k++) {
      float n=k==0?9.:k==1?22.:46.;
      vec2 q=p*n, id=floor(q);
      float h=hash(id+float(k)*71.);
      if(h>(k==0?.2:.34)) continue;
      vec2 f=(fract(q)-.5-(vec2(fract(h*57.),fract(h*131.))-.5)*.6)/(n*lens.w)*size.y*.5;
      vec3 tint=fract(h*211.)<.3?rgb(255.,214.,92.):rgb(255.,252.,240.);
      float r=k==0?1.:k==1?1.7:1.1;
      float shape=k==0?1.-smoothstep(.8,1.25,(sqrt(abs(f.x))+sqrt(abs(f.y)))/sqrt(4.+26.*h)):1.-smoothstep(r-.6,r+.6,length(f));
      night=mix(night,tint,shape);
    }
    return night;
  }
  vec3 dayAir(float a) {
    // 四档蓝色由网点衔接，海天线上留一道暖黄。越往高处，整套颜色一起沉向深蓝。
    float thin=1.-smoothstep(.45,.98,sky);
    vec3 low=mix(rgb(255.,236.,170.),rgb(176.,232.,255.),thin), glow=mix(rgb(168.,226.,232.),rgb(84.,178.,240.),thin);
    vec3 mid=mix(rgb(74.,176.,232.),rgb(30.,92.,190.),thin), high=mix(rgb(28.,112.,206.),rgb(18.,34.,110.),thin);
    vec3 c=mix(low,glow,dots(smoothstep(.01,.11,a),dotSize*1.25));
    c=mix(c,mid,dots(smoothstep(.1,.34,a),dotSize*1.5));
    return mix(c,high,dots(smoothstep(.3,.95,a),dotSize*1.7));
  }

  /** 返回背景颜色，w 为地面在视线方向上的深度倒数。 */
  vec4 behind(vec2 at) {
    vec3 d=ray(at);
    float t=local>0.?ground(d):-1.;
    float dip=acos(clamp(1./(1.+eyeHeight/radius),0.,1.));
    float rise=asin(clamp(normalize(d).y,-1.,1.))+dip;
    vec3 space=stars(d,at);
    vec3 air=mix(space,dayAir(rise),dots(smoothstep(0.,.42,sky)+.35*smoothstep(0.,.2,sky)*exp(-6.*max(0.,rise)),dotSize*1.5));
    if(!lunar) {
      // 高空只剩一圈发亮的大气，外缘用网点散开。
      float limb=smoothstep(500.,5000.,eyeHeight);
      float band=exp(-max(0.,rise)/(.018+.05*sky));
      air=mix(air,rgb(74.,168.,240.),dots(band*.9,dotSize*1.3)*limb*(1.-.7*sky));
      air=mix(air,rgb(206.,248.,255.),step(rise,.007)*limb);
    }
    if(companion.w>0.) {
      vec2 p=((at*2.-1.)*lens.zw+lens.xy-companion.xy)/companion.z;
      float r=length(p);
      if(r<1.1) {
        vec3 n=vec3(p,sqrt(max(0.,1.-r*r)));
        float grain=2.*lens.w/(size.y*companion.z);
        vec3 globe=lunar?earthSkin(normalize(n+vec3(0.,.0,.2)),grain,1.):moonPits(moonSkin(n,grain),p*(1.+.3*r*r),grain);
        float key=dot(n,normalize(vec3(.44,.66,.61)));
        globe=mix(globe*rgb(78.,84.,158.),globe,dots(smoothstep(-.12,.3,key),dotSize*.9));
        float disc=1.-smoothstep(1.,1.+2.4*lens.w/(size.y*companion.z),r);
        float edge=1.-smoothstep(1.4,2.6,abs(r-1.)*companion.z*size.y*.5/lens.w);
        // 白天的月亮只留一层淡影。
        globe=mix(globe,air,.5*sky);
        air=mix(air,globe,disc*companion.w);
        air=mix(air,mix(rgb(16.,18.,46.),rgb(40.,92.,160.),sky),edge*companion.w);
      }
    }
    vec4 result=vec4(air,0.);
    if(map) result.rgb=space;
    else if(t<0.) {
      if(wind.z>0.) {
        // 速度线只扫过画面两侧，中央留给火箭。
        vec2 s=(at-.5)*vec2(lens.z/lens.w,1.);
        float across=dot(s,vec2(-wind.y,wind.x)), along=dot(s,wind.xy);
        float lane=floor(across*120.), n=hash(vec2(lane,3.));
        float run=fract(along*(.5+.5*n)+travelled*(.5+n)+n*17.);
        float taper=smoothstep(0.,.2,run)*smoothstep(.34,.2,run);
        float streak=step(abs(fract(across*120.)-.5),.2*taper)*step(.05,taper)*step(n,.17*wind.z)*step(.2,abs(across));
        result.rgb=mix(air,rgb(240.,252.,255.),.8*streak);
      }
    } else {
    vec3 hit=vec3(0.,1.+eyeHeight/radius,0.)+d*t;
    float x=radius*atan(hit.x,hit.y), z=-radius*asin(clamp(hit.z,-1.,1.));
    float slant=max(.004,-dot(normalize(d),normalize(hit)));
    float px=t*radius*2.*lens.w/size.y;
    // a 从地平线向镜头递增，近景颜色按它分层。
    float a=max(0.,-asin(clamp(normalize(d).y,-1.,1.))-dip);
    vec3 c=lunar?moonGround(x,z,px,slant,a):earthGround(x,z,px,slant,a);
    float limb=smoothstep(500.,5000.,eyeHeight);
    if(!lunar) {
      c=mix(c,mix(rgb(150.,222.,246.),rgb(255.,240.,190.),sky*(1.-limb)),dots(exp(-a/(.012+.03*limb))*.95,dotSize*1.2));
      // 离开大气后，地球转入深空的光照。
      float night=smoothstep(.1,.9,dot(normalize(hit),normalize(vec3(-.8,-.1,.5)))+.45);
      c=mix(c,c*rgb(70.,82.,170.),dots(night,dotSize*1.2)*limb);
    }
    // 地平线自己也有一笔墨，太空中让位给大气的亮边。
    float rim=1.-smoothstep(.8,1.8,a*size.y*.5/lens.w);
    c=mix(c,rgb(18.,20.,52.),rim*(lunar?1.:.75*(1.-limb)));
      result=vec4(c,1./(t*radius));
    }
    return result;
  }`;

const press = `
  precision highp float;
  varying vec2 at;
  uniform sampler2D picture, form, deep;
  uniform vec2 size, px;
  uniform float near, far, span, solids, plane;
  ${halftone}
  ${backdrop}
  // 深度的倒数在任意平面上都是线性的，斜面不会被误描成一排墨线。
  float w(vec2 p) { return max(0.,1./near-texture2D(deep,p).x*(1./near-1./far))*span; }
  float bend(vec2 d,float w0) {
    float a=w(at+d), b=w(at-d);
    return abs(a+b-2.*w0)/max(w0,max(a,b));
  }
  vec4 inked(vec2 at,vec4 back) {
    float w0=w(at);
    vec4 mine=texture2D(picture,at);
    bool mineHidden=mine.a<.01||w0<back.w;
    vec3 k=mineHidden?back.rgb:mine.rgb;
    vec2 o=px*1.6;
    vec4 e=vec4(w(at+vec2(o.x,0.)),w(at-vec2(o.x,0.)),w(at+vec2(0.,o.y)),w(at-vec2(0.,o.y)));
    float top=max(max(w0,back.w),max(max(e.x,e.y),max(e.z,e.w)));
    // 最靠前的物体决定线的粗细，云烟只要一条细线。
    float much=mineHidden?0.:mine.a;
    if(top>w0||mineHidden) {
      vec2 lead=e.x>=top?vec2(o.x,0.):e.y>=top?vec2(-o.x,0.):e.z>=top?vec2(0.,o.y):e.w>=top?vec2(0.,-o.y):vec2(0.);
      much=max(much,texture2D(picture,at+lead).a);
    }
    if(much<.01) return vec4(k,0.);
    float low=min(w0,min(min(e.x,e.y),min(e.z,e.w)));
    float outline=smoothstep(.03,.09,(top-max(low,back.w))/top*much*much)*step(back.w,top);
    float inner=smoothstep(.02,.06,max(bend(vec2(o.x*.7,0.),w0),bend(vec2(0.,o.y*.7),w0))*much*much);
    float line=max(outline,mineHidden?0.:inner);
    if(!mineHidden) {
      vec2 c=px*.75;
      vec4 l=texture2D(form,at-vec2(c.x,0.)), r=texture2D(form,at+vec2(c.x,0.));
      vec4 u=texture2D(form,at+vec2(0.,c.y)), b=texture2D(form,at-vec2(0.,c.y));
      float fold=length(l.xyz-r.xyz)+length(u.xyz-b.xyz);
      float seam=abs(l.a-r.a)+abs(u.a-b.a);
      float close=1.-smoothstep(3.,14.,.03/max(w0,1e-6)/1.);
      line=max(line,.82*max(smoothstep(.34,.62,fold),smoothstep(.14,.3,seam))*mix(.35,1.,close)*much);
    }
    return vec4(k,line);
  }
  void main(){
    vec4 back=behind(at);
    vec3 c=back.rgb;
    if(solids>.5) {
      vec3 sum=vec3(0.);
      for(int i=0;i<4;i++) {
        vec2 q=(i==0?vec2(.37,.12):i==1?vec2(-.12,.37):i==2?vec2(-.37,-.12):vec2(.12,-.37))*px;
        vec4 k=inked(at+q,back);
        // 远处的墨线退成蓝灰，近处近于黑。
        float depth=max(w(at),back.w);
        vec3 ink=mix(vec3(.065,.06,.16),mix(vec3(.2,.26,.5),back.rgb*.5,.4),(1.-smoothstep(.0035,.02,depth))*step(1e-7,depth));
        sum+=mix(k.rgb,ink,k.a);
      }
      c=sum*.25;
    }
    // 印刷油墨比屏幕色浓一档。
    c=mix(vec3(dot(c,vec3(.3,.55,.15))),c,1.08);
    gl_FragColor=vec4(clamp(c,0.,1.),1.);
    // 比飞行平面更近的实体挡住随后叠上的轨迹。
    gl_FragDepth=solids>.5&&w(at)*plane>1.0015?0.:1.;
  }`;

/** 以 z=0 飞行平面为准的透视镜头。平面内的投影与正交镜头逐点相同，只有前后景获得纵深。 */
export class ComicStage {
  readonly camera = new THREE.Camera();
  private target?: THREE.WebGLRenderTarget;
  private readonly uniforms = {
    look: { value: new THREE.Matrix3() }, lens: { value: new THREE.Vector4() },
    eyeHeight: { value: 1 }, radius: { value: 1 }, longitude: { value: 0 },
    fineTrack: { value: 0 }, coarseTrack: { value: 0 },
    sky: { value: 1 }, local: { value: 1 }, elapsed: { value: 0 }, travelled: { value: 0 },
    dotSize: { value: 6 }, lunar: { value: false }, map: { value: false },
    companion: { value: new THREE.Vector4() }, wind: { value: new THREE.Vector3() }, lamp: toonLight.sun,
    picture: { value: null as THREE.Texture | null }, form: { value: null as THREE.Texture | null },
    deep: { value: null as THREE.Texture | null },
    size: { value: new THREE.Vector2(1, 1) }, px: { value: new THREE.Vector2(1, 1) },
    near: { value: 1 }, far: { value: 1 }, span: { value: MODEL_SCALE }, solids: { value: 1 }, plane: { value: 1 }
  };
  private readonly page = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms: this.uniforms, depthFunc: THREE.AlwaysDepth,
    vertexShader: "varying vec2 at; void main(){at=uv; gl_Position=vec4(position.xy,0.,1.);}",
    fragmentShader: press
  }));
  readonly scene = new THREE.Scene();
  private readonly right = new THREE.Vector3();
  private readonly upward = new THREE.Vector3();
  private readonly back = new THREE.Vector3();

  constructor() {
    this.camera.layers.set(SOLID_LAYER);
    this.camera.matrixAutoUpdate = false;
    this.page.name = "漫画画面";
    this.page.frustumCulled = false;
    this.page.layers.set(SOLID_LAYER);
    this.scene.add(this.page);
  }

  private fit(width: number, height: number, ratio: number) {
    // 先按更细的网格画一遍再压墨线，线条边缘平滑。总像素设上限，高分屏不会成倍加重负担。
    const scale = Math.max(1, Math.min(1.5, Math.sqrt(4.4e6 / (width*height*ratio*ratio))));
    const w = Math.round(width*ratio*scale), h = Math.round(height*ratio*scale);
    this.uniforms.size.value.set(width*ratio, height*ratio);
    // 墨线与网点按页面像素计粗细，换到高分屏也保持同样的画面密度。
    const unit = Math.max(1, height/900);
    this.uniforms.px.value.set(unit/width, unit/height);
    this.uniforms.dotSize.value = 5.4*ratio*unit;
    toonLight.dot.value = 5.4*ratio*unit*scale;
    if (this.target?.width === w && this.target.height === h) return;
    this.release();
    const target = this.target = new THREE.WebGLRenderTarget(w, h, { count: 2 });
    target.depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
    this.uniforms.picture.value = target.textures[0]!;
    this.uniforms.form.value = target.textures[1]!;
    this.uniforms.deep.value = target.depthTexture;
  }

  private aim(view: Backdrop) {
    const { camera, uniforms: u } = this;
    const aspect = view.width/view.height;
    let distance: number, half: number, x: number, y: number;
    if (view.hero) {
      const { position, target, fov, shift, lift } = view.hero;
      this.back.copy(position).sub(target).normalize();
      this.right.set(0, 1, 0).cross(this.back).normalize();
      this.upward.crossVectors(this.back, this.right);
      camera.matrix.makeBasis(this.right, this.upward, this.back).setPosition(position);
      distance = position.distanceTo(target);
      half = distance*Math.tan(fov*Math.PI/360);
      x = shift*half*aspect;
      y = lift*half;
    } else {
      distance = DEPTH*view.range;
      half = view.range/2;
      const eye = EYE_LIFT*view.range;
      const c = Math.cos(view.roll), s = Math.sin(view.roll);
      this.right.set(c, s, 0);
      this.upward.set(-s, c, 0);
      this.back.set(0, 0, 1);
      camera.matrix.makeBasis(this.right, this.upward, this.back)
        .setPosition(view.center.x + view.up.x*eye, view.center.y + view.up.y*eye, distance);
      x = -(view.up.x*c + view.up.y*s)*eye;
      y = -(view.up.y*c - view.up.x*s)*eye;
    }
    camera.matrixWorldNeedsUpdate = true;
    const near = distance*.1, far = distance*1400, k = near/distance;
    camera.projectionMatrix.makePerspective((x-half*aspect)*k, (x+half*aspect)*k, (y+half)*k, (y-half)*k, near, far);
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    u.near.value = near;
    u.far.value = far;
    u.plane.value = distance/MODEL_SCALE;
    u.lens.value.set(x/distance, y/distance, half*aspect/distance, half/distance);
    // 视线换到当地坐标，y 轴背离天体中心。
    const { x: ux, y: uy } = view.up;
    const local = (v: THREE.Vector3) => [v.x*uy - v.y*ux, v.x*ux + v.y*uy, v.z] as const;
    const a = local(this.right), b = local(this.upward), c = local(this.back);
    u.look.value.set(a[0],b[0],c[0], a[1],b[1],c[1], a[2],b[2],c[2]);
    // 灯光跟随当地水平，月面着陆时影子不会翻到地下。
    const angle = view.hero ? 0 : Math.atan2(-ux, uy) * (view.lunar ? 1 : 0);
    toonLight.sun.value.copy(LIGHT).applyAxisAngle(this.back.set(0, 0, 1), angle);
  }

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, view: Backdrop) {
    this.fit(view.width, view.height, view.ratio);
    this.aim(view);
    const u = this.uniforms;
    const solids = !view.map && view.local > 0;
    u.map.value = view.map;
    u.solids.value = solids ? 1 : 0;
    u.sky.value = view.sky;
    u.local.value = view.local;
    u.elapsed.value = toonLight.time.value = view.elapsed;
    u.lunar.value = view.lunar;
    u.eyeHeight.value = Math.max(.05, view.ground/MODEL_SCALE);
    u.radius.value = view.radius/MODEL_SCALE;
    u.longitude.value = view.longitude;
    const track = view.longitude*u.radius.value;
    u.fineTrack.value = ((track % FINE) + FINE) % FINE;
    u.coarseTrack.value = ((track % COARSE) + COARSE) % COARSE;
    u.wind.value.copy(view.wind);
    u.travelled.value = view.travelled;
    // 另一颗天体挂在画面右侧的远景里，大小按真实张角计算。
    const { z: w, w: h } = u.lens.value;
    u.companion.value.set(u.lens.value.x + w*(view.lunar ? .2 : .42), u.lens.value.y + h*(view.lunar ? .5 : .62),
      view.companionRadius, view.companion);
    if (solids) {
      renderer.setRenderTarget(this.target!);
      renderer.setClearColor(0x000000, 0);
      renderer.render(scene, this.camera);
      renderer.setRenderTarget(null);
    }
    renderer.render(this.scene, this.camera);
  }

  private release() {
    this.target?.depthTexture?.dispose();
    this.target?.dispose();
    this.target = undefined;
  }

  dispose() {
    this.release();
    this.page.geometry.dispose();
    this.page.material.dispose();
    this.scene.clear();
  }
}
