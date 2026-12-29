/**
 * 地月的固有色。输入是天体坐标系里的单位方向，近景地面、地图圆盘和天上的伴星取自同一张球面，
 * 拉近拉远时大陆和月海不会换位置。detail 为一个像素对应的弧度，小于两像素的花纹自动隐去。
 */
export const globeArt = `
  float hash3(vec3 p) {
    p=fract(p*.1031);
    p+=dot(p,p.zyx+31.32);
    return fract((p.x+p.y)*p.z);
  }
  float noise3(vec3 p) {
    vec3 i=floor(p), f=fract(p);
    f=f*f*(3.-2.*f);
    vec2 e=vec2(0.,1.);
    return mix(
      mix(mix(hash3(i),hash3(i+e.yxx),f.x),mix(hash3(i+e.xyx),hash3(i+e.yyx),f.x),f.y),
      mix(mix(hash3(i+e.xxy),hash3(i+e.yxy),f.x),mix(hash3(i+e.xyy),hash3(i+e.yyy),f.x),f.y),f.z);
  }
  // 频率逐级翻倍，看不清的一级退回均值，不会在远处闪烁。
  float relief(vec3 n,float first,float gain,float detail,int octaves) {
    float sum=0., weight=0., k=1., f=first;
    vec3 shift=vec3(17.3,5.1,41.7);
    for(int i=0;i<octaves;i++) {
      float seen=smoothstep(4.,11.,1./(f*detail));
      if(seen<=0.) break;
      sum+=k*seen*(noise3(n*f+shift*(float(i)+1.))-.5);
      weight+=k;
      k*=gain;
      f*=2.13;
    }
    return sum/max(weight,.0001);
  }
  vec3 ink8(float r,float g,float b) { return vec3(r,g,b)/255.; }
  float contour(float field,float width) {
    return 1.-smoothstep(width*.55,width*1.1,abs(field)/max(1e-7,fwidth(field)));
  }
  // 发射场在正上方。那片海域留白，陆地从地平线外进入画面。
  float landHeight(vec3 n,float detail) {
    float home=length(n-vec3(0.,1.,0.));
    return relief(n,1.9,.56,detail,8)+.018-.5*exp(-home*home*90.);
  }
  vec3 earthSkin(vec3 n,float pixel,float clouds) {
    // 漫画里的大陆只留大块轮廓，比屏幕分辨率粗两档。
    float detail=pixel*2.6;
    float land=landHeight(n,detail);
    vec3 c=mix(ink8(24.,104.,186.),ink8(44.,142.,208.),step(-.075,land));
    c=mix(c,ink8(92.,206.,216.),step(-.022,land));
    float high=relief(n+3.7,5.3,.6,detail,5);
    float cold=abs(n.z*.35+n.x*.94);
    vec3 soil=mix(ink8(112.,190.,92.),ink8(56.,142.,92.),step(.04,high));
    soil=mix(soil,ink8(246.,206.,112.),step(high,-.055));
    soil=mix(soil,ink8(252.,250.,240.),step(.93,cold+.35*high));
    c=mix(c,soil,step(0.,land));
    vec3 line=ink8(16.,24.,66.);
    c=mix(c,line,max(contour(land,1.5),step(0.,land)*.55*contour(high-.04,.9)));
    if(clouds>0.) {
      // 云是压在上面的另一层，影子向左下错开。
      vec3 w=n*vec3(1.,1.25,1.7);
      vec3 swirl=w+.05*vec3(noise3(n*9.)-.5,noise3(n*9.+7.)-.5,noise3(n*9.+13.)-.5);
      float wide=relief(swirl,3.1,.5,detail,2);
      float puff=relief(swirl+1.3,21.,.66,detail,7);
      float cover=.8*wide+.8*puff-.07-.16*(1.-clouds);
      float shade=.8*wide+.8*relief(swirl+1.3+vec3(.0025,.0025,0.),21.,.66,detail,4)-.07-.16*(1.-clouds);
      c=mix(c,c*ink8(126.,134.,204.),step(0.,shade));
      c=mix(c,mix(ink8(208.,222.,250.),ink8(255.,253.,244.),step(.034,cover)),step(0.,cover));
      c=mix(c,line,contour(cover,1.35));
    }
    return c;
  }
  // 月海是大块的冷灰，月陆接近纸白。
  vec3 moonSkin(vec3 n,float detail) {
    float sea=relief(n+2.4,1.7,.52,detail,6);
    vec3 c=mix(ink8(240.,236.,224.),ink8(190.,192.,212.),step(.035,sea));
    c=mix(c,ink8(158.,162.,194.),step(.12,sea));
    return mix(c,ink8(40.,42.,86.),.5*contour(sea-.035,1.1));
  }
  // 圆盘上的陨石坑按格子散布，一层比一层小。
  vec3 moonPits(vec3 c,vec2 p,float detail) {
    for(int k=0;k<2;k++) {
      float size=k==0?.7:.33;
      float seen=smoothstep(5.,13.,size/detail);
      if(seen<=0.) break;
      vec2 id=floor(p/size), f=fract(p/size)-.5;
      float h=hash3(vec3(id,float(k)*7.+3.));
      if(h>(k==0?.62:.42)) continue;
      float r=.1+.24*fract(h*13.);
      vec2 q=(f-(vec2(fract(h*37.),fract(h*91.))-.5)*(.9-2.*r))/r;
      float d=length(q);
      if(d>1.4) continue;
      float side=dot(q/max(d,.001),vec2(.55,.83));
      c=mix(c,ink8(255.,252.,240.),smoothstep(1.3,1.22,d)*step(1.,d)*step(side,-.1)*seen);
      c=mix(c,ink8(204.,204.,220.),step(d,1.)*seen);
      c=mix(c,ink8(116.,118.,168.),step(d,1.)*step(1.,length(q+.42*vec2(.55,.83)))*seen);
      c=mix(c,ink8(32.,32.,72.),(1.-smoothstep(1.,2.1,abs(d-1.)*r*size/detail))*mix(.45,1.,step(-.2,side))*seen);
    }
    return c;
  }
`;
