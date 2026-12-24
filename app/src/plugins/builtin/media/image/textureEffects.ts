import { choice, clamp, color, effect, number, random, rgb, seamless, seed, shader, wrap } from "./effectTools";

const makeSeamless = effect("Make seamless", "Utility", [
  number("blend", "Blend width", 1, 50, 25, "%"), choice("axis", "Axis", ["Both", "Horizontal", "Vertical"]),
], ({ data, width, height }, v) => {
  const src = data.slice();
  const mix = (n: number, size: number) => 0.5 * clamp(1 - 100 * Math.min(n, size - 1 - n) / (size * v.blend)) ** 2;
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
    const a = v.axis === 2 ? 0 : mix(x, width), b = v.axis === 1 ? 0 : mix(y, height);
    if (!a && !b) continue;
    const dx = 4 * (width - 1 - 2 * x), dy = 4 * width * (height - 1 - 2 * y);
    const m = src[i + 3] * (1 - a) * (1 - b), n = src[i + dx + 3] * a * (1 - b), o = src[i + dy + 3] * (1 - a) * b, p = src[i + dx + dy + 3] * a * b;
    const alpha = m + n + o + p;
    for (let c = i; c < i + 3; c++) data[c] = (src[c] * m + src[c + dx] * n + src[c + dy] * o + src[c + dx + dy] * p) / (alpha || 1);
    data[i + 3] = alpha;
  }
}, shader + `
uniform float blend,axis;
vec4 premul(ivec2 p){vec4 c=pixel(p);return vec4(c.rgb*c.a,c.a);}
void main(){
  ivec2 p=position(), size=textureSize(source,0), q=size-1-p;
  vec2 t=clamp(1.-100.*vec2(min(p,q))/(vec2(size)*blend),0.,1.);
  t=.5*t*t;
  if(axis==2.)t.x=0.;
  if(axis==1.)t.y=0.;
  if(t.x==0. && t.y==0.) {result=pixel(p);return;}
  result=mix(mix(premul(p),premul(ivec2(q.x,p.y)),t.x),mix(premul(ivec2(p.x,q.y)),premul(q),t.x),t.y);
  result.rgb/=max(result.a,.000001);
}`);

const organic = effect("Organic texture", "Noise", [
  choice("mode", "Pattern", ["Wood grain", "Marble"]), number("scale", "Scale", 2, 256, 24, "px"),
  number("warp", "Turbulence", 0, 100, 50, "%"), seed, seamless, color("low", "Low color", "#512b1a"), color("high", "High color", "#d59657"),
], ({ data, width, height }, v) => {
  const low = rgb(v.low), high = rgb(v.high);
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
    const u = x / Math.max(1, width - 1) - 0.5, t = y / Math.max(1, height - 1) - 0.5;
    const a = (v.seamless ? Math.sin(Math.PI * u * 2) / 6.283185 : u) * width / v.scale;
    const b = (v.seamless ? Math.sin(Math.PI * t * 2) / 6.283185 : t) * height / v.scale;
    const n = Math.sin(a * 2 + Math.sin(b * 3 + v.seed)) + 0.4 * Math.cos(b * 5 + a * 2) + 0.15 * Math.sin(a * 9 - b * 13);
    const wave = v.mode ? a + b * 0.6 : Math.hypot(a, b * 0.35);
    const f = (0.5 + 0.5 * Math.sin(6.283185 * wave + n * v.warp * 0.04)) ** (v.mode ? 0.3 : 2);
    for (let c = 0; c < 3; c++) data[i + c] = low[c] + (high[c] - low[c]) * f;
    data[i + 3] = 255;
  }
}, shader + `
uniform float low,high,mode,scale,warp,seed,seamless;
void main(){
  vec2 size=vec2(textureSize(source,0)), p=vec2(position())/max(size-1.,vec2(1.))-.5;
  if(seamless>0.) p=sin(p*6.283185307)/6.283185;
  p*=size/scale;
  float a=p.x,b=p.y,n=sin(a*2.+sin(b*3.+seed))+.4*cos(b*5.+a*2.)+.15*sin(a*9.-b*13.);
  float wave=mode>0.?a+b*.6:length(vec2(a,b*.35));
  float f=pow(.5+.5*sin(6.283185*wave+n*warp*.04),mode>0.?.3:2.);
  result=vec4(mix(rgb(low),rgb(high),f),1.);
}`, 2, [{ label: "Walnut", values: {} }, { label: "Marble", values: { mode: "Marble", low: "#404450", high: "#ece9e1", warp: 90 } }]);

const tile = effect("Tile pattern", "Noise", [
  choice("mode", "Pattern", ["Bricks", "Tiles"]), number("columns", "Columns", 1, 64, 6), number("rows", "Rows", 1, 64, 8),
  number("gap", "Joint width", 0, 30, 6, "%"), color("face", "Face", "#b26043"), color("joint", "Joint", "#dec8a7"),
  number("variation", "Variation", 0, 100, 18, "%"), seed, seamless,
], ({ data, width, height }, v) => {
  const face = rgb(v.face), joint = rgb(v.joint);
  const rows = v.rows + Number(!!v.seamless && !v.mode && !!(v.rows % 2));
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
    const b = y * rows / Math.max(1, height - v.seamless), row = Math.floor(b) % rows;
    const a = x * v.columns / Math.max(1, width - v.seamless) + (v.mode ? 0 : (row % 2) * 0.5);
    const mortar = Math.min(a % 1, b % 1) < v.gap / 100;
    const tint = 1 + (random(Math.floor(a) % v.columns + v.seed, row) - 0.5) * v.variation / 100;
    for (let c = 0; c < 3; c++) data[i + c] = mortar ? joint[c] : face[c] * tint;
    data[i + 3] = 255;
  }
}, shader + `
uniform float mode,columns,rows,gap,face,joint,variation,seed,seamless;
void main(){
  float n=rows+(seamless>0. && mode==0.?mod(rows,2.):0.);
  vec2 p=vec2(position())*vec2(columns,n)/max(vec2(1.),vec2(textureSize(source,0))-seamless);
  float row=mod(floor(p.y),n);
  if(mode==0.) p.x+=mod(row,2.)*.5;
  float tint=1.+(hashCell(ivec2(mod(floor(p.x),columns)+seed,row))-.5)*variation/100.;
  result=vec4(min(fract(p.x),fract(p.y))<gap/100.?rgb(joint):rgb(face)*tint,1.);
}`);

const reaction = effect("Reaction-diffusion", "Noise", [
  seed, number("feed", "Feed", 0.001, 0.1, 0.036, "", 0.001), number("kill", "Kill", 0.001, 0.1, 0.062, "", 0.001),
  number("da", "Diffusion A", 0.01, 1, 1, "", 0.01), number("db", "Diffusion B", 0.01, 1, 0.5, "", 0.01),
  number("iterations", "Iterations", 1, 500, 100), seamless, color("low", "Low color", "#141122"), color("high", "High color", "#efc370"),
], function* ({ data, width, height }, v) {
  const size = width * height, low = rgb(v.low), high = rgb(v.high);
  let a = new Float32Array(size).fill(1), b = new Float32Array(size), na = a.slice(), nb = b.slice();
  for (let i = 0; i < size; i++) {
    if (random(Math.floor(i % width / 4) + v.seed, Math.floor(i / width / 4)) < 0.13 ||
      i === Math.floor(height / 2) * width + Math.floor(width / 2)) a[i] = b[i] = 0.5;
  }
  // A full time step at maximum diffusion amplifies alternating cells.
  const dt = 0.65;
  const at = (x: number, y: number) => v.seamless ? wrap(x, width) + wrap(y, height) * width : clamp(x, width - 1) + clamp(y, height - 1) * width;
  let start = performance.now();
  for (let t = 0; t < v.iterations; t++) {
    for (let y = 0, i = 0; y < height; y++) {
      if (performance.now() - start > 12) { yield (t + y / height) / v.iterations; start = performance.now(); }
      for (let x = 0; x < width; x++, i++) {
        const l = at(x - 1, y), r = at(x + 1, y), u = at(x, y - 1), d = at(x, y + 1);
        const ab = a[i] * b[i] * b[i];
        na[i] = clamp(a[i] + dt * (v.da * ((a[l] + a[r] + a[u] + a[d]) * 0.25 - a[i]) - ab + v.feed * (1 - a[i])));
        nb[i] = clamp(b[i] + dt * (v.db * ((b[l] + b[r] + b[u] + b[d]) * 0.25 - b[i]) + ab - (v.kill + v.feed) * b[i]));
      }
    }
    [a, na] = [na, a];
    [b, nb] = [nb, b];
  }
  for (let i = 0; i < size; i++) {
    for (let c = 0; c < 3; c++) data[4 * i + c] = low[c] + (high[c] - low[c]) * clamp(b[i] * 2.5);
    data[4 * i + 3] = 255;
  }
}, (_, v) => ({ passes: [
  { shader: initialize, uniforms: v },
  ...Array.from({ length: v.iterations }, () => ({ shader: diffuse, uniforms: v })),
  { shader: develop, uniforms: v },
] }), 4, [{ label: "Coral", values: { feed: 0.054, kill: 0.062, iterations: 200 } }, { label: "Spots", values: { feed: 0.037, kill: 0.065, db: 0.36, iterations: 400 } }]);

// Two 16-bit concentrations share one RGBA8 texture.
const chemicals = shader + `
uniform float seamless;
vec4 encodePair(vec2 ab){
  vec2 q=floor(clamp(ab,0.,1.)*65535.+.5);
  return vec4(floor(q/256.),mod(q,256.))/255.;
}
vec2 pairAt(ivec2 p){
  ivec2 s=textureSize(source,0);
  if(seamless>0.) p=(p+s)%s;
  vec4 c=pixel(p);
  return (c.rg*256.+c.ba)/257.;
}`;
const initialize = chemicals + `
uniform float seed;
void main(){
  ivec2 p=position();
  bool spot=hashCell(p/4+ivec2(int(seed),0))<.13 || all(equal(p,textureSize(source,0)/2));
  result=encodePair(spot ? vec2(.5) : vec2(1.,0.));
}`;
const diffuse = chemicals + `
uniform float da,db,feed,kill;
void main(){
  ivec2 p=position(),x=ivec2(1,0),y=x.yx;
  vec2 c=pairAt(p);
  vec2 lap=.25*(pairAt(p-x)+pairAt(p+x)+pairAt(p-y)+pairAt(p+y))-c;
  float ab=c.x*c.y*c.y;
  result=encodePair(c+.65*(lap*vec2(da,db)+vec2(feed*(1.-c.x)-ab,ab-(kill+feed)*c.y)));
}`;
const develop = chemicals + `
uniform float low,high;
void main(){ result=vec4(mix(rgb(low),rgb(high),clamp(pairAt(position()).y*2.5,0.,1.)),1.); }`;

export const textureEffects = [makeSeamless, organic, tile, reaction];
