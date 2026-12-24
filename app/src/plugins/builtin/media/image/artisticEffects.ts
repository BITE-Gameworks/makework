import { choice, clamp, color, effect, luma, number, radians, random, rgb, seed, shader, strength } from "./effectTools";

const oil = effect("Oil painting", "Style", [
  number("radius", "Brush radius", 1, 10, 4, "px"), number("bins", "Tonal bands", 2, 16, 8), number("angle", "Brush angle", 0, 180, 35, "°"),
  number("textureAmount", "Bristle texture", 0, 100, 35, "%"), strength,
], function* ({ data, width, height }, v) {
  const src = data.slice(), r = v.radius, a = Math.cos(radians(v.angle)), b = Math.sin(radians(v.angle));
  const bins = new Float32Array(v.bins * 4);
  let start = performance.now();
  for (let y = 0, i = 0; y < height; y++) {
    if (performance.now() - start > 12) { yield y / height; start = performance.now(); }
    for (let x = 0; x < width; x++, i += 4) {
      if (!src[i + 3]) continue;
      bins.fill(0);
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
        if ((a * dx + b * dy) ** 2 + 4 * (a * dy - b * dx) ** 2 > r * r + 0.001) continue;
        const p = 4 * ((y + dy) * width + x + dx), k = 4 * Math.floor(luma(src, p) * v.bins / 256);
        bins[k + 3] += src[p + 3];
        for (let c = 0; c < 3; c++) bins[k + c] += src[p + c] * src[p + 3];
      }
      let best = 0;
      for (let j = 4; j < bins.length; j += 4) if (bins[j + 3] > bins[best + 3]) best = j;
      const ridge = (random(Math.floor((x * a + y * b) / (2 * r)), Math.floor(y * a - x * b)) - 0.5) * v.textureAmount * 0.6;
      for (let c = 0; c < 3; c++) data[i + c] += (bins[best + c] / bins[best + 3] + ridge - src[i + c]) * v.strength / 100;
    }
  }
}, shader + `
uniform float radius,bins,angle,textureAmount,strength;
void main(){
  ivec2 p=position();result=pixel(p);
  if(result.a==0.)return;
  vec2 axis=vec2(cos(radians(angle)),sin(radians(angle)));
  vec2 side=vec2(-axis.y,axis.x);
  vec4 sums[16];
  for(int i=0;i<16;i++)sums[i]=vec4(0.);
  int r=int(radius);
  for(int y=-r;y<=r;y++)for(int x=-r;x<=r;x++){
    vec2 d=vec2(x,y);
    vec2 uv=vec2(dot(axis,d),2.*dot(side,d));
    if(dot(uv,uv)>radius*radius+.001)continue;
    vec4 c=round(sampleAt(p+ivec2(x,y))*255.);
    int k=int(luma(c)*bins/256.);
    sums[k]+=vec4(c.rgb*c.a,c.a);
  }
  vec4 best=sums[0];
  for(int i=1;i<int(bins);i++)if(sums[i].a>best.a)best=sums[i];
  vec2 brush=vec2(dot(vec2(p),axis)/(2.*radius),dot(vec2(p),side));
  float ridge=(hashCell(ivec2(floor(brush)))-.5)*textureAmount*.6;
  result.rgb=mix(result.rgb,(best.rgb/best.a+ridge)/255.,strength/100.);
}`, 180);

const glass = effect("Stained glass", "Style", [
  number("size", "Cell size", 3, 128, 18, "px"), number("border", "Lead width", 0, 8, 1, "px", 0.25),
  number("jitter", "Irregularity", 0, 100, 90, "%"), seed, color("lead", "Lead color", "#171625"), number("shine", "Bevel", 0, 100, 40, "%"),
], function* ({ data, width, height }, v) {
  const src = data.slice(), ink = rgb(v.lead);
  let start = performance.now();
  for (let y = 0, i = 0; y < height; y++) {
    if (performance.now() - start > 12) { yield y / height; start = performance.now(); }
    for (let x = 0; x < width; x++, i += 4) {
      const u = x / v.size, w = y / v.size, cx = Math.floor(u), cy = Math.floor(w);
      let first = Infinity, second = Infinity, px = 0, py = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const a = cx + dx, b = cy + dy;
        const fx = a + 0.5 + (random(a + v.seed, b) - 0.5) * v.jitter / 100;
        const fy = b + 0.5 + (random(a, b + v.seed + 31) - 0.5) * v.jitter / 100;
        const d = (fx - u) ** 2 + (fy - w) ** 2;
        if (d < first) { second = first; first = d; px = fx; py = fy; }
        else if (d < second) second = d;
      }
      const edge = (Math.sqrt(second) - Math.sqrt(first)) * v.size;
      const p = 4 * (clamp(Math.round(py * v.size), height - 1) * width + clamp(Math.round(px * v.size), width - 1));
      const slope = px - u + py - w;
      const light = Math.abs(slope) < 0.00001 ? 0 : clamp(1 - (edge - v.border) / 2) * v.shine * Math.sign(slope);
      for (let c = 0; c < 3; c++) data[i + c] = edge < v.border ? ink[c] : src[(src[p + 3] ? p : i) + c] + light;
    }
  }
}, shader + `
uniform float size,border,jitter,seed,lead,shine;
void main(){
  ivec2 p=position();
  vec2 uv=vec2(p)/size,center=vec2(0.);
  float first=1e6,second=1e6;
  for(int y=-2;y<=2;y++)for(int x=-2;x<=2;x++){
    ivec2 cell=ivec2(floor(uv))+ivec2(x,y);
    vec2 rnd=vec2(hashCell(cell+ivec2(int(seed),0)),hashCell(cell+ivec2(0,int(seed)+31)));
    vec2 q=vec2(cell)+.5+(rnd-.5)*jitter/100.;
    float d=dot(q-uv,q-uv);
    if(d<first){second=first;first=d;center=q;}else second=min(second,d);
  }
  float edge=(sqrt(second)-sqrt(first))*size;
  vec4 pane=pixel(nearest(center*size));result=pixel(p);
  float slope=dot(center-uv,vec2(1.));
  float light=abs(slope)<.00001?0.:clamp(1.-(edge-border)/2.,0.,1.)*shine*sign(slope)/255.;
  result.rgb=edge<border?rgb(lead):(pane.a>0.?pane.rgb:result.rgb)+light;
}`, 28);

const halftone = effect("Halftone", "Style", [
  choice("mode", "Mode", ["Monochrome", "Comic dots", "Color"]), number("size", "Spacing", 2, 48, 7, "px"),
  number("angle", "Angle", 0, 180, 15, "°"), color("ink", "Ink", "#14111d"), color("paper", "Paper", "#fff8e6"),
], ({ data, width, height }, v) => {
  const ink = rgb(v.ink), paper = rgb(v.paper);
  const angles = Array.from({ length: 3 }, (_, i) => radians(v.angle + (v.mode === 2 ? i * 30 : 0)));
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
    const gray = luma(data, i) / 255;
    for (let c = 0; c < 3; c++) {
      const a = Math.cos(angles[c]), b = Math.sin(angles[c]);
      const f = (Math.cos((x * a - y * b) * 2 * Math.PI / v.size) + Math.cos((x * b + y * a) * 2 * Math.PI / v.size)) * 0.25 + 0.5;
      const t = v.mode === 2 ? data[i + c] / 255 : gray;
      const dot = clamp((f - t) * v.size + 0.5);
      const bg = v.mode === 1 ? data[i + c] : v.mode === 2 ? 255 : paper[c];
      data[i + c] = bg + (v.mode === 2 ? -255 : ink[c] - bg) * dot;
    }
  }
}, shader + `
uniform float mode,size,angle,ink,paper;
void main(){
  ivec2 p=position();vec4 value=pixel(p);float gray=luma(value);
  for(int c=0;c<3;c++){
    float a=radians(angle+(mode==2.?float(c)*30.:0.));
    vec2 d=mat2(cos(a),sin(a),-sin(a),cos(a))*vec2(p);
    float f=dot(cos(d*6.283185307/size),vec2(.25))+.5;
    float t=mode==2.?value[c]:gray;
    float bg=mode==1.?value[c]:mode==2.?1.:rgb(paper)[c];
    value[c]=mix(bg,mode==2.?0.:rgb(ink)[c],clamp((f-t)*size+.5,0.,1.));
  }
  result=value;
}`, 4);

const sketch = effect("Sketch", "Style", [
  choice("mode", "Mode", ["Pencil", "Cross-hatching"]), number("spacing", "Spacing", 2, 16, 5, "px"),
  number("detail", "Line weight", 1, 5, 1, "px"), strength, color("ink", "Ink", "#241e1c"), color("paper", "Paper", "#fffdf4"),
], ({ data, width, height }, v) => {
  const src = data.slice(), ink = rgb(v.ink), paper = rgb(v.paper);
  const gray = (x: number, y: number) => luma(src, 4 * (clamp(y, height - 1) * width + clamp(x, width - 1))) / 255;
  const d = v.detail;
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
    const edge = Math.hypot(gray(x - d, y) - gray(x + d, y), gray(x, y - d) - gray(x, y + d));
    const shade = 1 - gray(x, y);
    const hatch = Number((x + y) % v.spacing === 0 && shade > 0.2) + Number(Math.abs(x - y) % v.spacing === 0 && shade > 0.5) + Number(y % v.spacing === 0 && shade > 0.75);
    const t = clamp(edge * 2 + (v.mode ? hatch : shade * (0.35 + random(x, y) * 0.5)) * v.strength / 100);
    for (let c = 0; c < 3; c++) data[i + c] = paper[c] + (ink[c] - paper[c]) * t;
  }
}, shader + `
uniform float mode,detail,spacing,strength,ink,paper;
void main(){
  ivec2 p=position(),x=ivec2(int(detail),0),y=x.yx;
  result=pixel(p);
  float edge=length(vec2(luma(pixel(p-x))-luma(pixel(p+x)),luma(pixel(p-y))-luma(pixel(p+y))));
  float shade=1.-luma(result);int s=int(spacing);
  float hatch=float((p.x+p.y)%s==0 && shade>.2)+float(abs(p.x-p.y)%s==0 && shade>.5)+float(p.y%s==0 && shade>.75);
  float t=clamp(edge*2.+(mode>0.?hatch:shade*(.35+hashCell(p)*.5))*strength/100.,0.,1.);
  result.rgb=mix(rgb(paper),rgb(ink),t);
}`, 6);

export const artisticEffects = [oil, glass, halftone, sketch];
