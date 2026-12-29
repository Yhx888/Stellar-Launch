import { Vector3 } from "three";

// 自南向北记录纵坐标和每一层的西、东岸。手绘轮廓以圆盘半径的百分之一为单位。
export const landmasses = [
  [
    [-7, -31, -23], [0, -39, -34], [12, -53, -46], [20, -62, -42], [24, -67, -33],
    [36, -76, -27], [39, -81, -16], [51, -83, -24], [64, -94, -19], [83, -52, -37]
  ],
  [
    [-78, -22, -19], [-73, -24, -21], [-58, -27, -16], [-44, -31, -13], [-35, -43, 2],
    [-26, -41, 7], [-22, -39, 9], [-16, -38, -3], [-8, -34, -12], [-3, -29, -19]
  ],
  [
    [28, 22, 38], [33, 14, 42], [38, 21, 78], [43, 34, 110], [48, 28, 97],
    [51, 37, 104], [59, 37, 93], [63, 50, 112], [77, 41, 86], [83, 55, 66]
  ],
  [
    [-51, 51, 56], [-39, 46, 64], [-27, 42, 63], [-21, 43, 71], [-8, 42, 83],
    [-4, 27, 79], [4, 16, 78], [11, 21, 68], [18, 26, 63], [24, 37, 46]
  ],
  [
    [54, -1, 4], [58, -4, 8], [67, -7, 14], [72, -13, 15], [75, -17, 19],
    [81, -15, 18], [85, -12, 21], [90, -8, 20], [92, -1, 16], [95, 7, 11]
  ]
] as const;

const coast = landmasses.map(rows => {
  const vertices = rows.map(row => `vec3(${row.join(",")})`);
  return `paperLand(100.*p,vec3[${rows.length}](${vertices.join(",")}))`;
}).reduce((a, b) => `max(${a},${b})`);

// 盆地按月盘半径归一化。最宽的一处叠在浅色月海上。
export const moonSeaReach = 1.79;
export const moonBasins = [
  new Vector3(-0.4, 0.256, 0.215), new Vector3(0.083, 0.604, 0.061),
  new Vector3(0.498, 0.414, 0.094), new Vector3(0.365, -0.33, 0.154),
  new Vector3(0.195, -0.533, 0.045), new Vector3(-0.44, -0.267, 0.086)
];

// 地图与水面倒影共享图案。输入是圆盘局部坐标，输出为 0–1 的 sRGB 颜色，裁切由调用方负责。
export const globeArt = `
  uniform vec3 basins[${moonBasins.length}];
  const vec3 paperWhite=vec3(255.,244.,219.);
  // 纸片厚度沿统一的日光方向投影，和天体受光面一致。
  const vec2 paperSun=vec2(5.,12.)/13.;
  float paperInk(float d) {
    float aa=clamp(.64*fwidth(d),.000001,.092);
    return smoothstep(-aa,aa,d);
  }
  // 在相邻的顶点之间线性插值，两岸相接的位置就是海湾的折点。
  float paperLand(vec2 p, vec3 edge[10]) {
    vec2 span=edge[0].yz;
    for(int i=1;i<10;i++){
      vec3 a=edge[i-1], v=edge[i]-a;
      span+=v.yz*clamp((p.y-a.x)/v.x,0.,1.);
    }
    // 南北端用更陡的距离，向外描浅滩时不会顶出一块方角。零线位置不变。
    return min(min(p.x-span.x,span.y-p.x),8.*min(p.y-edge[0].x,edge[9].x-p.y))*.01;
  }
  float coastline(vec2 p) { return ${coast}; }
  vec3 earthGlobe(vec2 p) {
    float d=coastline(p);
    float shelf=abs(p.y+.17*p.x+.42)+.23*abs(p.x-.74);
    vec3 sea=mix(vec3(48.,132.,170.),vec3(66.,158.,182.),paperInk(.18-shelf));
    sea=mix(sea,vec3(38.,84.,136.),.52*paperInk(coastline(p+.019*paperSun)));
    // 近岸浅滩和内陆台地各叠一张纸，低轨放大时也能读出层次。
    sea=mix(sea,vec3(96.,184.,192.),.62*paperInk(d+.013)*(1.-paperInk(coastline(p+.019*paperSun))));
    float cap=p.y+.18*abs(p.x-.06)-.536;
    vec3 land=mix(vec3(156.,218.,190.),vec3(112.,180.,170.),paperInk(cap+.026));
    land=mix(land,vec3(186.,229.,196.),.75*paperInk(d-.03));
    land=mix(land,mix(vec3(228.,232.,232.),paperWhite,paperInk(d-.018)),paperInk(cap));
    vec3 c=mix(sea,land,paperInk(d));
    float haze=max(.018-abs(p.y-.116)-.044*abs(p.x-.286),
                   .014-abs(p.y+.238)-.049*abs(p.x+.579));
    return mix(c,paperWhite,paperInk(haze))/255.;
  }

  float paperShelf(vec2 p) {
    return paperLand(p*100.,vec3[10](vec3(-79,-18,24),vec3(-67,-54,32),vec3(-39,-78,68),vec3(-31,-87,66),
      vec3(-4,-77,89),vec3(15,-78,80),vec3(27,-61,87),vec3(49,-58,54),vec3(68,-29,41),vec3(77,-9,4)));
  }
  vec3 moonGlobe(vec2 p) {
    vec3 color=paperWhite;
    for(int i=0;i<${moonBasins.length};i++) {
      vec3 pit=basins[i];
      vec2 q=(p-pit.xy)/pit.z;
      q=vec2(q.x+(.09*float(i)-.19)*q.y,q.y-.113*q.x);
      if(i==0){
        float shelf=paperShelf(vec2(-q.x,q.y)/${moonSeaReach});
        color=mix(color,vec3(255.,222.,185.),paperInk(shelf));
        color=mix(color,vec3(255.,176.,127.),paperInk(paperShelf(q)));
        color=mix(color,vec3(222.,122.,116.),paperInk(min(paperShelf(q),-paperShelf(q+.15*paperSun))));
      }else if(i==3){
        float ragged=max(paperShelf(q*vec2(1.,.867)),paperShelf((q-vec2(.44,.439))/.687));
        color=mix(color,vec3(255.,190.,142.),paperInk(ragged));
        color=mix(color,vec3(228.,136.,124.),paperInk(min(ragged,-max(paperShelf((q+.17*paperSun)*vec2(1.,.867)),
          paperShelf((q+.17*paperSun-vec2(.44,.439))/.687)))));
      }else{
        vec2 cut=i>2?vec2(-q.y,q.x):q;
        float mark=paperShelf(cut*vec2(.836,1.242));
        color=mix(color,vec3(255.,207.,157.),paperInk(mark));
        vec2 lip=q+.24*paperSun;
        lip=i>2?vec2(-lip.y,lip.x):lip;
        color=mix(color,vec3(234.,152.,134.),paperInk(min(mark,-paperShelf(lip*vec2(.836,1.242)))));
      }
    }
    return color/255.;
  }
`;

export const earthShore = `
  vec3 shore(float y,vec3 h,float rise,vec2 cut) {
    float ridge=ridgeInk(y+.062*rise,h.y,cut,.112);
    vec3 c=mix(vec3(158.,205.,206.),vec3(88.,172.,180.),ridge);
    c=mix(c,vec3(48.,126.,154.),paperInk(y+.014*rise-.119*h.z));
    float level=.102+.003*h.y;
    vec3 sea=mix(vec3(150.,206.,204.),vec3(38.,100.,140.),smoothstep(level,level+.16,y));
    return mix(c,sea,paperInk(y-level));
  }
`;

export const moonShore = `
  uniform vec2 lander;
  uniform float footprint;
  vec3 shore(float y,vec3 h,float rise,vec2 cut) {
    float ridge=ridgeInk(y-.007+.064*rise,h.y,cut,.119);
    float valley=.028+.17*h.z-.033*rise;
    vec3 c=mix(paperWhite,vec3(255.,188.,140.),ridge);
    c=mix(c,vec3(253.,125.,91.),paperInk(y-valley));
    return mix(c,vec3(186.,74.,98.),paperInk(y-.161-.087*h.x));
  }
`;
