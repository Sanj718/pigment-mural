// Pigment wall: a picture made of hundreds of thousands of drifting grains of colour, drawn with WebGL 2.
// No libraries. Works from a web server or straight from disk.
//
//   <canvas id="c"></canvas>
//   <script src="pigment-wall.js"></script>
//   const wall = pigmentWall(document.getElementById('c'));      // null if the browser has no WebGL 2
//   const a = wall.picture(image);                               // an <img>, canvas, video frame or ImageBitmap, turned into grains
//   wall.show(a, { instant: true });                             // the wall opens on it, already formed
//   wall.show(wall.picture(other));                              // the grains travel to the next picture
//
// Options (all optional):   pigmentWall(canvas, { grains, area, morphSeconds, flowTexture, bench })
//   grains        how many grains (default 650,000; 200,000 on a small screen)
//   area          pixels a picture is sampled at (default 855,000), in the picture's own shape
//   morphSeconds  how long a change of picture takes (default 12)
//
// The wall:
//   picture(image, { crop: [x, y, w, h] })   -> a picture: { src (its canvas), pos, col, asp }
//   show(picture, { instant })               morph to it; while a morph runs, the newest request waits its turn
//   repaint(picture)                         call after drawing into picture.src: same grains, new colours at rest
//   whole  (true/false)                      true = the whole picture fits; false = it fills the canvas and leans towards the pointer
//   current, target, morphing, aspect        what is shown, where the wall is heading, and its shape now
//   point(event) -> [x, y]                   a pointer event in wall units: x from -aspect to aspect, y from -1 (bottom) to 1 (top)
//   onshow = picture => {}                   called when the wall sets off for a picture
//   stop()                                   stop drawing
//   stats, debug                             measurements, and switches used for checking
window.pigmentWall = function (canvas, options) {
'use strict';
const gl = canvas.getContext('webgl2', { antialias: false, alpha: false });
if (!gl) return null;
const SMALL = Math.min(innerWidth, innerHeight) < 600;
const opt = Object.assign({ grains: SMALL ? 200000 : 650000, area: 855000, morphSeconds: 12, flowTexture: true, bench: false }, options);

const stats = { frames: 0, frameMs: 0 };  // with bench: true, the time each frame takes is added up here
const benchPixel = new Uint8Array(4);

// The flow that moves the grains is worked out once per frame into a small texture, where the graphics card allows it,
// instead of once per grain: about a million noise sums a frame instead of twenty-five million.
const FLOW_TEX = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float')) && opt.flowTexture;
const FLOW_W = 576, FLOW_H = 320;        // covers x -4.5..4.5, y -2.5..2.5 in wall units, 64 texels per unit

// ---------- settings ----------
const AREA = opt.area;                  // pixels in a source picture; the wall takes each picture's own shape
const N = opt.grains;
const DEC_W = 256, DEC_H = 116;         // decay map
const REST = Math.fround(0.3);          // how loose the settled wall is: 0 = frozen, 1 = fully marbled
const HEAL_SECONDS = 18;                // a collapsed wall settles back in about this long
const CALM = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0.35 : 1;

// an image (or part of it: x, y, w, h) as a source picture, in its own shape
function fit(img, crop) {
  let [x, y, w, h] = crop || [0, 0, img.naturalWidth || img.videoWidth || img.width, img.naturalHeight || img.videoHeight || img.height];
  const asp = Math.min(3, Math.max(0.6, w / h));                      // very long or tall pictures are trimmed to fit a screen
  if (w / h > asp) { x += (w - h * asp) / 2; w = h * asp; } else { y += (h - w / asp) / 2; h = w / asp; }
  const c = document.createElement('canvas');
  c.width = Math.round(Math.sqrt(AREA * asp)); c.height = Math.round(Math.sqrt(AREA / asp));
  c.getContext('2d').drawImage(img, x, y, w, h, 0, 0, c.width, c.height);
  return c;
}

// ---------- turn a picture into grains ----------

// full = cover the whole wall evenly (a painted picture); otherwise dark areas stay bare wall
function sampleGrains(source, full) {
  const began = performance.now();
  const SRC_W = source.width, SRC_H = source.height, ASPECT = SRC_W / SRC_H;
  const data = source.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, SRC_W, SRC_H).data;
  const px = new Float32Array(N), py = new Float32Array(N), key = new Float32Array(N);
  const rgb = new Uint8Array(N * 3);
  const vary = full ? 0.2 : 0.36;                                     // mineral variation
  let n = 0;
  function put(fx, fy) {
    const o = (Math.min(SRC_H - 1, fy | 0) * SRC_W + Math.min(SRC_W - 1, fx | 0)) * 4;
    const R = data[o], G = data[o + 1], B = data[o + 2];
    if (!full && Math.random() > 0.05 + 0.95 * Math.pow(Math.max(R, G, B) / 255, 1.3)) return;
    px[n] = (fx / SRC_W * 2 - 1) * ASPECT;
    py[n] = 1 - fy / SRC_H * 2;
    key[n] = px[n] + (Math.random() - .5) * .5;
    const v = 1 - vary / 2 + Math.random() * vary;
    rgb[n * 3]     = Math.min(255, R * (v + (Math.random() - .5) * .08));
    rgb[n * 3 + 1] = Math.min(255, G * (v + (Math.random() - .5) * .08));
    rgb[n * 3 + 2] = Math.min(255, B * (v + (Math.random() - .5) * .08));
    n++;
  }
  if (full) {                                                         // jittered grid: even cover, no holes
    const cols = Math.round(Math.sqrt(N * SRC_W / SRC_H)), rows = Math.ceil(N / cols);
    for (let i = 0; i < N; i++) put((i % cols + Math.random()) / cols * SRC_W, (((i / cols) | 0) + Math.random()) / rows * SRC_H);
  } else {
    for (let tries = 0; n < N && tries < N * 60; tries++) put(Math.random() * SRC_W, Math.random() * SRC_H);
  }
  // order by x so a morph moves grains across short distances, in a sweep
  const idx = new Uint32Array(N);
  for (let i = 0; i < N; i++) idx[i] = i;
  idx.sort((a, b) => key[a] - key[b]);
  const pos = new Float32Array(N * 2), col = new Uint8Array(N * 3);
  for (let i = 0; i < N; i++) {
    const j = idx[i];
    pos[i * 2] = px[j]; pos[i * 2 + 1] = py[j];
    col[i * 3] = rgb[j * 3]; col[i * 3 + 1] = rgb[j * 3 + 1]; col[i * 3 + 2] = rgb[j * 3 + 2];
  }
  stats.sampleMs = performance.now() - began;
  return { pos, col, flat: full ? 1 : 0, asp: ASPECT };
}

// ---------- shaders ----------
const NOISE = `
vec4 permute(vec4 x){return mod(((x*34.0)+1.0)*x,289.0);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float snoise(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0); const vec4 D=vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy)); vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz); vec3 l=1.0-g; vec3 i1=min(g.xyz,l.zxy); vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx; vec3 x2=x0-i2+2.0*C.xxx; vec3 x3=x0-1.0+3.0*C.xxx;
  i=mod(i,289.0);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  float n_=1.0/7.0; vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z);
  vec4 x_=floor(j*ns.z); vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy; vec4 y=y_*ns.x+ns.yyyy; vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy); vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0; vec4 s1=floor(b1)*2.0+1.0; vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy; vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x); vec3 p1=vec3(a0.zw,h.y); vec3 p2=vec3(a1.xy,h.z); vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x; p1*=norm.y; p2*=norm.z; p3*=norm.w;
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0); m=m*m;
  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}`;

const FLOW_SRC = `
vec2 curl(vec2 p, float t, float f){
  float e = 0.03/f;
  float n0 = snoise(vec3(p*f, t));
  float nx = snoise(vec3((p+vec2(e,0.))*f, t));
  float ny = snoise(vec3((p+vec2(0.,e))*f, t));
  return vec2(ny-n0, n0-nx)/e;
}
// broad swirls plus finer folds: neighbours travel together, so colour pulls into marbled strands
vec2 flow(vec2 p, float t){ return curl(p, t, 1.5) + 0.25*curl(p + 3.7, t*1.3, 4.5); }`;

const FLOW_FS = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform float uTime;
${NOISE}
${FLOW_SRC}
void main(){ o = vec4(flow(vUv*vec2(4.5, 2.5), uTime), 0.0, 1.0); }`;

const GRAIN_VS = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 aA; in vec2 aB; in vec3 cA; in vec3 cB; in float aSeed;
uniform float uTime, uMorph, uSize, uAspect, uAspA, uAspB, uScale, uView, uCalm, uFlat, uRest;
uniform vec2 uPan;
uniform sampler2D uDecay, uPicA, uPicB;
out vec3 vCol; out float vSpark;
${NOISE}
${FLOW_TEX ? 'uniform sampler2D uFlow;\nvec2 flow(vec2 p, float t){ return texture(uFlow, p/vec2(4.5, 2.5)*0.5 + 0.5).xy; }' : FLOW_SRC}
void main(){
  // each grain leaves for the next picture at its own moment
  // broad patches, small patches and pure chance all decide when it goes
  float delay = 0.0;
  if (uMorph < 1.0) {                                             // only worked out while a morph is running
    float wave = 0.5 + 0.5*snoise(vec3(aA*0.6, 3.0));
    float fine = 0.5 + 0.5*snoise(vec3(aA*2.6, 9.0));
    delay = clamp(0.4*wave + 0.2*fine + 0.4*fract(aSeed*53.1), 0.0, 1.0);
  }
  float x = clamp((uMorph - delay*0.45)/0.55, 0.0, 1.0);          // each journey takes just over half the morph
  float m = x*x*x*(x*(x*6.0 - 15.0) + 10.0);                      // eases out of rest and into rest
  float fly = sin(3.14159*m); fly *= fly;

  // on the way it wanders on a path of its own
  float wt = uTime*0.12;
  float ang = 6.2832*fract(aSeed*37.7) + wt*6.0*(fract(aSeed*91.3) - 0.5);   // own direction, slowly turning
  vec2 wander = vec2(cos(ang), sin(ang))*(0.6 + 0.4*sin(wt*3.0 + aSeed*50.0));
  vec2 home = mix(aA, aB, m) + wander*fly*(0.12 + 0.3*fract(aSeed*7.13));

  float decay = texture(uDecay, home/vec2(uAspect,1.0)*0.5+0.5).r;
  float worn = min(decay, 0.7);                         // past this the strands tear into holes
  // carry = the grain keeps its own colour and drags the picture with it (collapse, or mid-morph).
  // At rest carry is 0: the grain takes the colour of wherever it is, so lines stay put while pigment flows inside them.
  float carry = max(smoothstep(uRest + 0.05, 0.7, decay), clamp(fly*4.0, 0.0, 1.0));
  float edge = smoothstep(0.0, 0.15, min(uAspect - abs(home.x), 1.0 - abs(home.y)));   // keeps the wall's border straight
  float amp = (0.0006 + worn*worn*0.016)*uCalm*mix(edge, 1.0, carry) + fly*0.03;
  float loose = 0.004 + 0.5*fly;                       // how differently neighbours move

  float t = uTime*0.08;
  vec2 p = home;
  vec2 own = vec2(aSeed, fract(aSeed*29.3))*loose;
  for(int i=0;i<6;i++) p += flow(p + own, t)*amp*0.667;   // small steps keep the cover even
  float ph = uTime*(0.5+aSeed) + aSeed*90.0;
  p += vec2(cos(ph), sin(ph))*(0.0008 + 0.0012*decay)*uCalm;

  gl_Position = vec4((p.x - uPan.x)*uScale/uView, (p.y - uPan.y)*uScale, 0.0, 1.0);
  gl_PointSize = uSize*(0.65 + 0.9*fract(aSeed*17.3));

  float light = mix(1.08 - 0.3*length((p-vec2(0.0,0.45))/vec2(uAspect,1.0)), 1.0, uFlat);
  vec2 uvA = vec2(p.x/uAspA*0.5 + 0.5, 0.5 - p.y*0.5), uvB = vec2(p.x/uAspB*0.5 + 0.5, uvA.y);
  vec3 here = mix(texture(uPicA, uvA).rgb, texture(uPicB, uvB).rgb, step(0.5, m))*(0.82 + 0.36*fract(aSeed*23.7));
  vCol = mix(here, mix(cA, cB, m), carry)*light*(1.0 - 0.1*decay);
  vSpark = (1.0 - 0.7*uFlat)*step(0.96, fract(aSeed*91.7))*pow(max(0.0, sin(uTime*1.3 + aSeed*400.0)), 24.0);
}`;

const GRAIN_FS = `#version 300 es
precision mediump float;
in vec3 vCol; in float vSpark;
out vec4 o;
void main(){
  vec2 q = gl_PointCoord*2.0-1.0;
  float r = dot(q,q);
  if(r > 1.0) discard;
  float shade = 0.8 + 0.3*dot(normalize(vec3(q.x,-q.y,0.8)), normalize(vec3(-0.4,0.6,0.7)));
  vec3 c = vCol*shade + vSpark*vec3(1.0,0.9,0.7)*0.55;
  o = vec4(c, smoothstep(1.0, 0.55, r));
}`;

const WALL_VS = `#version 300 es
layout(location=0) in vec2 aP; out vec2 vUv;
void main(){ vUv = aP; gl_Position = vec4(aP,0.,1.); }`;

const WALL_FS = `#version 300 es
precision mediump float;
in vec2 vUv; out vec4 o;
uniform float uAspect, uScale, uView;
uniform vec2 uPan;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
float vnoise(vec2 p){
  vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x), mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x), f.y);
}
void main(){
  vec2 m = vec2(vUv.x*uView, vUv.y)/uScale + uPan;               // mural coordinates
  float stone = vnoise(m*3.0)*0.5 + vnoise(m*11.0)*0.3 + hash(gl_FragCoord.xy)*0.2;
  vec3 c = vec3(0.085,0.074,0.066)*(0.7 + 0.6*stone);
  vec2 d = abs(m) - vec2(uAspect,1.0);
  float outside = max(d.x, d.y);
  c *= mix(0.62, 1.0, smoothstep(-0.01, 0.03, outside));  // recessed panel
  c += vec3(0.05,0.04,0.025)*smoothstep(0.03,0.0,abs(outside-0.02));
  c *= 1.0 - 0.55*dot(vUv*0.75, vUv*0.75);                // vignette
  c += vec3(0.03,0.024,0.016)*max(0.0, vUv.y);            // light from above
  o = vec4(c,1.0);
}`;

function program(vs, fs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}
const grainProg = program(GRAIN_VS, GRAIN_FS);
const wallProg = program(WALL_VS, WALL_FS);
const flowProg = FLOW_TEX ? program(WALL_VS, FLOW_FS) : null;
const places = new Map();                // uniform locations, looked up once
function U(prog, name) {
  let named = places.get(prog);
  if (!named) places.set(prog, named = {});
  return name in named ? named[name] : named[name] = gl.getUniformLocation(prog, name);
}

// ---------- buffers ----------
const grainVao = gl.createVertexArray();
gl.bindVertexArray(grainVao);
function attrib(name, size, type, normalized) {
  const buf = gl.createBuffer(), loc = gl.getAttribLocation(grainProg, name);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, size, type, normalized, 0, 0);
  return buf;
}
const bufPosA = attrib('aA', 2, gl.FLOAT, false);
const bufPosB = attrib('aB', 2, gl.FLOAT, false);
const bufColA = attrib('cA', 3, gl.UNSIGNED_BYTE, true);
const bufColB = attrib('cB', 3, gl.UNSIGNED_BYTE, true);
const bufSeed = attrib('aSeed', 1, gl.FLOAT, false);
const seeds = new Float32Array(N);
for (let i = 0; i < N; i++) seeds[i] = Math.random();
gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);

// for slow machines only: the grains in eight passes, each an even spread over the wall, so a first part of the list still covers it
const spread = new Uint32Array(N);
{ let n = 0; for (let k = 0; k < 8; k++) for (let i = k; i < N; i += 8) spread[n++] = i; }
gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());             // stays with grainVao
gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, spread, gl.STATIC_DRAW);
const wallVao = gl.createVertexArray();
gl.bindVertexArray(wallVao);
gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
const wallLoc = gl.getAttribLocation(wallProg, 'aP');
gl.enableVertexAttribArray(wallLoc);
gl.vertexAttribPointer(wallLoc, 2, gl.FLOAT, false, 0, 0);

// the texture the flow is drawn into
let flowFbo = null;
if (FLOW_TEX) {
  gl.activeTexture(gl.TEXTURE3);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, FLOW_W, FLOW_H, 0, gl.RGBA, gl.HALF_FLOAT, null);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  flowFbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, flowFbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, gl.getParameter(gl.TEXTURE_BINDING_2D), 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.activeTexture(gl.TEXTURE0);
}

function upload(buf, data) {
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
}

// ---------- decay map: 0 = freshly tended, 1 = fallen apart ----------
const decay = new Float32Array(DEC_W * DEC_H).fill(0.12);
const decayBytes = new Uint8Array(DEC_W * DEC_H);
const decayTex = gl.createTexture();
gl.bindTexture(gl.TEXTURE_2D, decayTex);
gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, DEC_W, DEC_H, 0, gl.RED, gl.UNSIGNED_BYTE, decayBytes);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

// mx,my in mural coordinates; lowers decay inside a soft brush
function tend(mx, my, radius, amount) {
  const cx = (mx / aspect * .5 + .5) * DEC_W, cy = (my * .5 + .5) * DEC_H;
  const rad = radius * .5 * DEC_H;
  const x0 = Math.max(0, Math.floor(cx - rad)), x1 = Math.min(DEC_W - 1, Math.ceil(cx + rad));
  const y0 = Math.max(0, Math.floor(cy - rad)), y1 = Math.min(DEC_H - 1, Math.ceil(cy + rad));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x - cx, y - cy) / rad;
      if (d >= 1) continue;
      const fall = (1 - d * d) * (1 - d * d), i = y * DEC_W + x;
      decay[i] = Math.max(0, decay[i] - fall * amount);
    }
  }
}

// ---------- pictures and morphing ----------
function picture(image, how) {
  const source = fit(image, how && how.crop), made = sampleGrains(source, true);
  made.src = source;
  return made;
}
let current = null, queued = null, morph = 1, morphing = false;
let aspFrom = 1.6, aspTo = aspFrom, aspect = aspFrom;      // the wall's shape, on its way from one picture's to the next
upload(bufPosA, new Float32Array(N * 2)); upload(bufColA, new Uint8Array(N * 3));   // bare wall until the first picture arrives
upload(bufPosB, new Float32Array(N * 2)); upload(bufColB, new Uint8Array(N * 3));

// the two pictures a grain can take its colour from: where the morph starts and where it ends
const picA = gl.createTexture(), picB = gl.createTexture();
function setPic(tex, unit, source) {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.activeTexture(gl.TEXTURE0);
}

let flatFrom = 0, flatTo = 0, frozen = false, frozenAt = null;

function show(to, how) {
  const instant = how && how.instant;
  if (!to || (to === current && !instant)) return;
  if (morphing && !instant) { queued = to; return; }                  // wait for the wall to arrive, then go
  const from = instant ? to : current || to;
  upload(bufPosA, from.pos); upload(bufColA, from.col);
  upload(bufPosB, to.pos);   upload(bufColB, to.col);
  setPic(picA, 1, from.src); setPic(picB, 2, to.src);
  flatFrom = from.flat; flatTo = to.flat;
  aspFrom = from.asp; aspTo = to.asp;
  if (instant && !current) { decay.fill(REST); decayChanged = true; } // a wall that opens formed opens settled
  current = to; queued = null;
  morph = instant ? 1 : 0; morphing = !instant;
  if (frozenAt !== null && !instant) { morph = frozenAt; frozen = true; }
  if (wall.onshow) wall.onshow(to);
}
function repaint(pic) { if (pic === current) setPic(picB, 2, pic.src); }

// ---------- view ----------
let scale = 1, view = 1, dpr = 1;
let whole = true, out = 1;               // zoomed out to the whole picture, and how far that zoom has got (0..1)
function shape() {                                                    // the wall reshapes itself as the grains travel
  const e = morph * morph * (3 - 2 * morph);
  aspect = aspFrom + (aspTo - aspFrom) * e;
  const cover = Math.max(1, view / aspect) * 1.004;                   // fills the screen; what does not fit runs off the edges
  const fitAll = Math.min(0.9, 0.96 * view / aspect);                  // the whole picture, with bare wall around it
  const z = out * out * (3 - 2 * out);
  scale = cover * Math.pow(fitAll / cover, z);
}
function resize() {
  dpr = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr));
  canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr));
  view = canvas.width / canvas.height;
  gl.viewport(0, 0, canvas.width, canvas.height);
  shape();
}
addEventListener('resize', resize);
if (window.ResizeObserver) new ResizeObserver(resize).observe(canvas);
resize();

// ---------- input ----------
let lastTouch = -1e9, pointer = null;
let look = [0, 0];                     // where the pointer is on the canvas, -1..1: the view leans that way over a picture bigger than the canvas
const pan = [0, 0], aim = [0, 0];
let snap = false;                       // checking only: jump straight to where the view leans
function place(e) {
  const r = canvas.getBoundingClientRect();
  return [(e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2];
}
function point(e) {
  const [nx, ny] = place(e);
  return [nx * view / scale + pan[0], ny / scale + pan[1]];
}
function touch(e) { look = place(e); pointer = point(e); lastTouch = performance.now(); }
canvas.addEventListener('pointermove', touch);
canvas.addEventListener('pointerdown', touch);
canvas.addEventListener('pointerleave', () => { pointer = null; });
canvas.addEventListener('pointerup', e => { if (e.pointerType !== 'mouse') pointer = null; });

// ---------- frame loop ----------
gl.enable(gl.BLEND);
gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
let decayChanged = true, running = true;
let drawn = N, slowFrames = 0, timedFrames = 0;   // grains drawn; fewer only on a machine that cannot keep up
stats.grains = N;
let last = performance.now();

function frame(now) {
  const began = performance.now();
  const dt = Math.min(0.05, (now - last) / 1000), time = now / 1000;
  // if the machine cannot keep up (under about 40 frames a second for a second), draw fewer, larger grains
  const gap = now - last;
  if (now > 3000 && gap < 200 && drawn > N * 0.25) {
    if (gap > 25) slowFrames++;
    if (++timedFrames === 60) {
      if (slowFrames > 40) stats.grains = drawn = Math.round(drawn * 0.7);
      slowFrames = timedFrames = 0;
    }
  }
  last = now;

  if (morphing) {
    if (!frozen) morph = Math.min(1, morph + dt / opt.morphSeconds);
    if (morph === 1) morphing = false;
  }
  out = Math.max(0, Math.min(1, out + (whole ? dt : -dt) / 1.4));
  shape();
  if (!morphing && queued) { const q = queued; queued = null; show(q); }

  // glide towards the part of the picture the pointer leans to
  const roomX = Math.max(0, aspect - view / scale), roomY = Math.max(0, 1 - 1 / scale), ease = snap ? 1 : 1 - Math.exp(-dt * 1.6);
  const reach = v => Math.max(-1, Math.min(1, v * 1.25));             // the far end is reached a little before the screen edge
  // eased twice: the view starts gently, glides, and settles gently, however the pointer jumps
  aim[0] += (reach(look[0]) * roomX - aim[0]) * ease; pan[0] += (aim[0] - pan[0]) * ease;
  aim[1] += (reach(look[1]) * roomY - aim[1]) * ease; pan[1] += (aim[1] - pan[1]) * ease;

  // the wall slowly falls apart; a hand restores it
  // the wall always settles to REST: readable, but still gently flowing.
  // Fresh-tended spots loosen up to it, and a collapsed wall heals back down to it.
  const up = dt * REST / 12, down = dt / HEAL_SECONDS;
  for (let i = 0; i < decay.length; i++) {
    const d = decay[i];
    if (d === REST) continue;
    decay[i] = d < REST ? Math.min(REST, d + up) : Math.max(REST, d - down);
    decayChanged = true;
  }
  if (pointer && now - lastTouch < 400) { tend(pointer[0], pointer[1], 0.42, dt * 5); decayChanged = true; }
  if (decayChanged) {
    for (let i = 0; i < decay.length; i++) decayBytes[i] = decay[i] * 255;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, decayTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, DEC_W, DEC_H, gl.RED, gl.UNSIGNED_BYTE, decayBytes);
    decayChanged = false;
  }

  if (flowFbo) {                                                      // this frame's flow, drawn once for every grain to read
    gl.bindFramebuffer(gl.FRAMEBUFFER, flowFbo);
    gl.viewport(0, 0, FLOW_W, FLOW_H);
    gl.disable(gl.BLEND);
    gl.useProgram(flowProg);
    gl.bindVertexArray(wallVao);
    gl.uniform1f(U(flowProg, 'uTime'), time * 0.08);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.enable(gl.BLEND);
  }

  gl.useProgram(wallProg);
  gl.bindVertexArray(wallVao);
  gl.uniform1f(U(wallProg, 'uAspect'), aspect);
  gl.uniform1f(U(wallProg, 'uScale'), scale);
  gl.uniform2f(U(wallProg, 'uPan'), pan[0], pan[1]);
  gl.uniform1f(U(wallProg, 'uView'), view);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  gl.useProgram(grainProg);
  gl.bindVertexArray(grainVao);
  gl.uniform1f(U(grainProg, 'uTime'), time);
  gl.uniform1f(U(grainProg, 'uMorph'), morph);
  gl.uniform1f(U(grainProg, 'uAspect'), aspect);
  gl.uniform1f(U(grainProg, 'uAspA'), aspFrom);
  gl.uniform1f(U(grainProg, 'uAspB'), aspTo);
  gl.uniform1f(U(grainProg, 'uScale'), scale);
  gl.uniform2f(U(grainProg, 'uPan'), pan[0], pan[1]);
  gl.uniform1f(U(grainProg, 'uView'), view);
  gl.uniform1f(U(grainProg, 'uCalm'), CALM);
  gl.uniform1f(U(grainProg, 'uFlat'), flatFrom + (flatTo - flatFrom) * morph);
  // grain diameter follows grain spacing, so the wall is covered at any grain count
  gl.uniform1f(U(grainProg, 'uSize'), Math.max(1.5, canvas.height * scale * Math.sqrt(aspect / drawn) * 1.75));
  gl.uniform1i(U(grainProg, 'uDecay'), 0);
  gl.uniform1i(U(grainProg, 'uPicA'), 1);
  gl.uniform1i(U(grainProg, 'uPicB'), 2);
  if (flowFbo) gl.uniform1i(U(grainProg, 'uFlow'), 3);
  gl.uniform1f(U(grainProg, 'uRest'), REST);
  if (drawn === N) gl.drawArrays(gl.POINTS, 0, N);                    // every grain, painted left to right
  else gl.drawElements(gl.POINTS, drawn, gl.UNSIGNED_INT, 0);
  if (opt.bench) {                                                        // reading a pixel back waits for the graphics card to finish the frame
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, benchPixel);
    if (++stats.frames > 30) stats.frameMs += performance.now() - began;
  }

  if (running) requestAnimationFrame(frame);
}

const wall = {
  picture, show, repaint, point, stats, onshow: null,
  get current() { return current; },
  get target() { return queued || current; },
  get morphing() { return morphing; },
  get aspect() { return aspect; },
  get grains() { return N; },
  get whole() { return whole; },
  set whole(v) { whole = !!v; },
  stop() { running = false; },
  debug: {                                                            // switches for checking, not for normal use
    decay(v) { decay.fill(v); decayChanged = true; lastTouch = performance.now() + 1e9; },
    look(x, y) { look = [x, y]; snap = true; },
    fill() { whole = false; out = 0; },
    freezeAt(m) { frozenAt = m; },
    finish() { morph = 1; },
  },
};
requestAnimationFrame(frame);
return wall;
};
