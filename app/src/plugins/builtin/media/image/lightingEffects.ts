import { choice, clamp, color, effect, luma, number, rgb, shader, strength, type Settings } from "./effectTools";

const blur = shader + `
uniform float horizontal,radius,bloom,threshold;
void main(){
  ivec2 p=position(), axis=horizontal>0.?ivec2(1,0):ivec2(0,1);
  vec4 total=vec4(0.);
  float sum=0.;
  for(int i=-int(radius);i<=int(radius);i++){
    float d=float(i)/radius, w=floor(4096.*exp(-3.*d*d)+.5);
    vec4 c=sampleAt(p+axis*i);
    if(horizontal>0.){
      if(bloom>0.) c.a*=clamp((luma(c)*255.-threshold)/max(1.,255.-threshold),0.,1.);
      c.rgb*=c.a;
    }
    total+=w*c;
    sum+=w;
  }
  result=floor(total/sum*255.+.50001)/255.;
}`;
const composite = shader + `
uniform float dx,dy,inner,bloom,strength,tint;
void main(){
  ivec2 p=position();
  vec4 base=texelFetch(original,p,0), halo=sampleAt(p-ivec2(dx,dy));
  float k=strength/100.;
  if(inner>0.) result=vec4(mix(base.rgb,rgb(tint),k*(1.-halo.a)),base.a);
  else if(bloom>0.){
    float a=base.a+(1.-base.a)*halo.a*k;
    result=vec4((base.rgb*base.a+k*halo.rgb)/max(.00001,a),a);
  }else{
    float a=(1.-base.a)*halo.a*k;
    result=vec4((base.rgb*base.a+rgb(tint)*a)/max(.00001,base.a+a),base.a+a);
  }
}`;

function halo(shadow: boolean) {
  const modes = shadow ? ["Drop shadow", "Inner shadow"] : ["Outer glow", "Inner glow", "Bloom"];
  const flags = (v: Settings) => ({ ...v, dx: v.dx ?? 0, dy: v.dy ?? 0, inner: Number(v.mode === 1), bloom: Number(v.mode === 2) });
  return effect(shadow ? "Shadow" : "Glow", "Lighting", [
    choice("mode", "Mode", modes), number("radius", "Radius", 1, 96, 12, "px"), strength, color("tint", "Color", shadow ? "#000000" : "#ffd890"),
    ...(shadow ? [number("dx", "Offset X", -128, 128, 5, "px"), number("dy", "Offset Y", -128, 128, 5, "px")] : [number("threshold", "Bloom threshold", 0, 254, 170)]),
  ], function* ({ data, width, height }, v) {
    const { dx, dy, inner, bloom } = flags(v);
    const r = v.radius, tint = rgb(v.tint), k = v.strength / 100;
    const weights = Array.from({ length: 2 * r + 1 }, (_, i) => Math.round(4096 * Math.exp(-3 * ((i - r) / r) ** 2)));
    const sum = weights.reduce((a, b) => a + b);
    let src = data.slice(), out = new Uint8ClampedArray(data.length);
    const weightsByPixel = bloom ? new Float32Array(width * height) : null;
    if (weightsByPixel) for (let i = 0; i < src.length; i += 4)
      weightsByPixel[i / 4] = clamp((luma(src, i) - v.threshold) / (255 - v.threshold)) * src[i + 3] / 255;
    for (let axis = 0; axis < 2; axis++) {
      const step = axis ? 4 * width : 4;
      for (let y = 0, i = 0; y < height; y++) {
        if (y % 32 === 0) yield (axis + y / height) / 2;
        for (let x = 0; x < width; x++, i += 4) {
          const at = axis ? y : x, limit = axis ? height : width;
          for (let c = bloom ? 0 : 3; c < 4; c++) {
            let value = 0;
            for (let j = Math.max(-at, -r); j <= Math.min(limit - 1 - at, r); j++) {
              const p = i + j * step;
              const sample = axis || !weightsByPixel ? src[p + c] : (c === 3 ? 255 : src[p + c]) * weightsByPixel[p / 4];
              value += sample * weights[j + r];
            }
            out[i + c] = Math.floor(value / sum + 0.50001);
          }
        }
      }
      [src, out] = [out, src];
    }
    for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
      const p = 4 * ((y - dy) * width + x - dx);
      const a = data[i + 3] / 255, b = x >= dx && x < width + dx && y >= dy && y < height + dy ? src[p + 3] / 255 : 0;
      const alpha = a + (1 - a) * b * k;
      for (let c = 0; c < 3; c++) {
        if (inner) data[i + c] += (tint[c] - data[i + c]) * k * (1 - b);
        else data[i + c] = (data[i + c] * a + k * (bloom ? src[p + c] : tint[c] * b * (1 - a))) / (alpha || 1);
      }
      if (!inner) data[i + 3] = 255 * alpha;
    }
  }, (_, v) => ({ passes: [{ shader: blur, uniforms: { ...flags(v), horizontal: 1 } }, { shader: blur, uniforms: { ...flags(v), horizontal: 0 } },
  { shader: composite, uniforms: flags(v) }] }), 32);
}

const material = effect("Material maps", "Lighting", [
  choice("mode", "Output", ["Ambient occlusion", "Curvature"]), choice("channel", "Height", ["Luminance", "Alpha"]),
  number("radius", "Radius", 1, 32, 5, "px"), strength,
], ({ data, width, height }, v) => {
  const src = data.slice();
  const depth = (i: number) => v.channel ? src[i + 3] : luma(src, i);
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
    const z = depth(i);
    let total = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      let horizon = 0;
      for (let d = 1; d <= v.radius; d++) {
        const delta = depth(4 * (clamp(y + dy * d, height - 1) * width + clamp(x + dx * d, width - 1))) - z;
        if (v.mode) total += delta / v.radius;
        else horizon = Math.max(horizon, delta / d);
      }
      total += horizon;
    }
    const shade = total * v.strength / 200;
    data[i] = data[i + 1] = data[i + 2] = v.mode ? 127.5 + shade : 255 - shade;
  }
}, shader + `
uniform float channel,mode,radius,strength;
float z(ivec2 p){vec4 c=pixel(p);return channel>0.?c.a:luma(c);}
void main(){
  ivec2 p=position();result=pixel(p);
  float total=0.,center=z(p);
  for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
    if(x==0&&y==0)continue;
    float horizon=0.;
    for(int d=1;d<=int(radius);d++){
      float delta=z(p+ivec2(x,y)*d)-center;
      if(mode>0.)total+=delta/radius;
      else horizon=max(horizon,delta/float(d));
    }
    total+=horizon;
  }
  result.rgb=vec3(mode>0.?.5+total*strength/200.:1.-total*strength/200.);
}`, 80);

const rays = effect("Light rays", "Lighting", [
  number("cx", "Source X", 0, 100, 50, "%"), number("cy", "Source Y", 0, 100, 20, "%"),
  number("lengthPct", "Length", 1, 100, 65, "%"), number("threshold", "Threshold", 0, 254, 140), strength,
], function* ({ data, width, height }, v) {
  const src = data.slice();
  for (let y = 0, i = 0; y < height; y++) {
    if (!(y % 32)) yield y / height;
    for (let x = 0; x < width; x++, i += 4) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let n = 1; n <= 32; n++) {
        const t = n * v.lengthPct / 3200;
        const u = Math.round(x + ((width - 1) * v.cx / 100 - x) * t), w = Math.round(y + ((height - 1) * v.cy / 100 - y) * t);
        const p = 4 * (w * width + u);
        const weight = clamp((luma(src, p) - v.threshold) / (255 - v.threshold)) * src[p + 3] / 255 * (33 - n) * v.strength / 52800;
        r += src[p] * weight; g += src[p + 1] * weight; b += src[p + 2] * weight; a += weight;
      }
      const base = src[i + 3] / 255, alpha = base + (1 - base) * a;
      data[i] = (src[i] * base + r) / (alpha || 1); data[i + 1] = (src[i + 1] * base + g) / (alpha || 1); data[i + 2] = (src[i + 2] * base + b) / (alpha || 1);
      data[i + 3] = alpha * 255;
    }
  }
}, shader + `
uniform float cx,cy,lengthPct,threshold,strength;
void main(){
  ivec2 p=position();vec4 base=pixel(p),acc=vec4(0.);
  vec2 origin=vec2(textureSize(source,0)-1)*vec2(cx,cy)/100.;
  for(int i=1;i<=32;i++){
    vec4 c=pixel(nearest(vec2(p)+(origin-vec2(p))*float(i)*lengthPct/3200.));
    acc+=vec4(c.rgb,1.)*clamp((luma(c)*255.-threshold)/(255.-threshold),0.,1.)*c.a*float(33-i)*strength/52800.;
  }
  float a=base.a+(1.-base.a)*acc.a;
  result=vec4((base.rgb*base.a+acc.rgb)/max(a,.00001),a);
}`, 32);

const horizontalDistance = shader + `
uniform float radius,threshold;
void main(){
  ivec2 p=position();
  vec2 d=vec2(radius);
  for(int i=-int(radius);i<=int(radius);i++){
    int side=int(round(sampleAt(p+ivec2(i,0)).a*255.)>=threshold);
    d[side]=min(d[side],float(abs(i)));
  }
  result=vec4(d/255.,0.,1.);
}`;
const verticalDistance = shader + `
uniform float radius,threshold;
void main(){
  ivec2 p=position();
  bool solid=round(texelFetch(original,p,0).a*255.)>=threshold;
  float d=radius*radius;
  for(int i=-int(radius);i<=int(radius);i++){
    ivec2 q=p+ivec2(0,i);
    float dx=outside(q)?(solid?0.:radius):round(pixel(q)[solid?0:1]*255.);
    d=min(d,dx*dx+float(i*i));
  }
  result=vec4(vec3(.5+(solid?1.:-1.)*(sqrt(d)-.5)/max(1.,2.*radius-1.)),1.);
}`;
const distance = effect("Distance field", "Utility", [
  number("radius", "Spread", 1, 128, 16, "px"), number("threshold", "Alpha threshold", 1, 255, 128),
], function* ({ data, width, height }, v) {
  const size = width * height, r = v.radius, field = new Uint8Array(size * 2).fill(r);
  for (let y = 0; y < height; y++) for (const step of [1, -1]) {
    let empty = 0, solid = r;
    for (let x = step === 1 ? 0 : width - 1; x >= 0 && x < width; x += step) {
      const p = y * width + x;
      if (data[p * 4 + 3] >= v.threshold) { solid = 0; empty++; } else { empty = 0; solid++; }
      field[2 * p] = Math.min(field[2 * p], empty);
      field[2 * p + 1] = Math.min(field[2 * p + 1], solid);
    }
  }
  for (let y = 0, p = 0; y < height; y++) {
    if (!(y % 32)) yield y / height;
    for (let x = 0; x < width; x++, p++) {
      const solid = data[4 * p + 3] >= v.threshold;
      let d = solid ? Math.min(r, y + 1, height - y) ** 2 : r * r;
      for (let j = Math.max(-y, -r); j <= Math.min(height - y - 1, r); j++) d = Math.min(d, j * j + field[2 * (p + j * width) + Number(!solid)] ** 2);
      const n = 255 * (0.5 + (solid ? 1 : -1) * (Math.sqrt(d) - 0.5) / (2 * r - 1));
      data[4 * p] = data[4 * p + 1] = data[4 * p + 2] = n;
      data[4 * p + 3] = 255;
    }
  }
}, (_, v) => ({ passes: [{ shader: horizontalDistance, uniforms: v }, { shader: verticalDistance, uniforms: v }] }), 64);

export const lightingEffects = [halo(false), halo(true), material, rays, distance];
