import type { EffectInputs } from "../../../types";
import { pattern } from "./gradient";
import { extractPalette } from "./palettes";
import { colorDistance, keyOut } from "./keyout";
import { choice, clamp, color, effect, luma, number, random, rgb, shader, strength, type Settings } from "./effectTools";
import { needsPixels } from "./gpu";

function palette(image: ImageData | null, v: Settings, inputs?: EffectInputs) {
  return (inputs?.palettes.palette ?? extractPalette(image!.data, v.colors)).map((hex) => rgb(parseInt(hex.slice(1), 16)));
}

function threshold(x: number, y: number, mode: number) {
  if (mode === 1) return pattern[y & 7][x & 7] - 0.5;
  if (mode !== 3) return 0;
  return (random(x, y) - (random(x - 1, y) + random(x + 1, y) + random(x, y - 1) + random(x, y + 1)) / 4) * 0.85;
}

const reduction = effect("Palette reduction", "Pixel art", [
  choice("mode", "Mode", ["Palette", "Posterize"]), { type: "palette", key: "palette", label: "Palette", default: 0 },
  number("colors", "Extract colors", 2, 256, 16), number("levels", "Posterize levels", 2, 64, 6),
  choice("dither", "Dithering", ["None", "Ordered", "Floyd–Steinberg", "Blue noise"]), strength,
], function* (image, v, inputs) {
  const { data, width, height } = image;
  const colors = v.mode ? [] : palette(image, v, inputs);
  const errors = new Float32Array((width + 2) * 6);
  const stride = 3 * (width + 2), step = 255 / (v.levels - 1);
  let start = performance.now();
  for (let y = 0; y < height; y++) {
    if (performance.now() - start > 12) { yield y / height; start = performance.now(); }
    for (let x = 0; x < width; x++) {
      const p = 4 * (y * width + x), e = 3 * (x + 1);
      if (!data[p + 3]) continue;
      const delta = threshold(x, y, v.dither) * v.strength;
      const r = data[p] + delta + errors[e], g = data[p + 1] + delta + errors[e + 1], b = data[p + 2] + delta + errors[e + 2];
      let best = Infinity, nearest = 0;
      for (let k = 0; k < colors.length; k++) {
        const c = colors[k];
        const distance = (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2;
        if (distance < best) { best = distance; nearest = k; }
      }
      for (let c = 0; c < 3; c++) {
        const value = data[p + c] + delta + errors[e + c];
        data[p + c] = v.mode ? Math.round(value / step) * step : colors[nearest][c];
        if (v.dither !== 2) continue;
        const error = (value - data[p + c]) * v.strength / 1600;
        errors[e + c + 3] += error * 7;
        errors[stride + e + c - 3] += error * 3;
        errors[stride + e + c] += error * 5;
        errors[stride + e + c + 3] += error;
      }
    }
    errors.copyWithin(0, stride);
    errors.fill(0, stride);
  }
}, (image, v, inputs) => {
  if (v.dither === 2 || typeof OffscreenCanvas === "undefined") return;
  if (!v.mode && !image && !inputs?.palettes.palette) return needsPixels;
  const colors = v.mode ? [[0, 0, 0]] : palette(image, v, inputs);
  if (!colors.length) return;
  const data = new Uint8ClampedArray(colors.length * 4);
  colors.forEach((c, i) => data.set(c, i * 4));
  return { auxiliary: { data, width: colors.length, height: 1 }, passes: [{
    uniforms: v, shader: shader + `
uniform float mode, levels, dither, strength;
void main() {
  ivec2 p=position(); result=pixel(p);
  if (result.a==0.) return;
  float t=0.;
  if (dither==1.) {
    int n=0;
    for(int i=0;i<3;i++) {
      int x=(p.x>>i)&1, y=(p.y>>i)&1;
      n=n*4+2*(x^y)+y;
    }
    t=(float(n)+.5)/64.-.5;
  } else if(dither==3.) {
    ivec2 x=ivec2(1,0), y=x.yx;
    t=.85*(hashCell(p)-.25*(hashCell(p-x)+hashCell(p+x)+hashCell(p-y)+hashCell(p+y)));
  }
  vec3 value=round(result.rgb*255.)+t*strength;
  if(mode>0.) { result.rgb=floor(value*(levels-1.)/255.+.5)/(levels-1.); return; }
  float best=1e9;
  for(int i=0;i<textureSize(auxiliary,0).x;i++) {
    vec3 c=texelFetch(auxiliary,ivec2(i,0),0).rgb;
    vec3 diff=round(c*255.)-value;
    float d=dot(diff,diff);
    if(d<best) { best=d; result.rgb=c; }
  }
}` }] };
}, 64, [{ label: "Retro 16", values: { colors: 16, dither: "Ordered" } }, { label: "Poster", values: { mode: "Posterize", levels: 4 } }]);

const replace = effect("Replace color", "Utility", [
  color("fromColor", "From", "#ffffff"), color("toColor", "To", "#000000"),
  number("tolerance", "Tolerance", 0, 100, 10), number("softness", "Softness", 0, 100, 5),
], ({ data }, v) => {
  const from = rgb(v.fromColor) as [number, number, number], to = rgb(v.toColor);
  for (let i = 0; i < data.length; i += 4) {
    const t = 1 - clamp((colorDistance(data, i, from) - v.tolerance) / Math.max(0.001, v.softness));
    for (let c = 0; c < 3; c++) data[i + c] += (to[c] - data[i + c]) * t;
  }
}, shader + `
uniform float fromColor,toColor,tolerance,softness;
void main(){
  result=pixel(position()); vec3 a=rgb(fromColor), d=round(result.rgb*255.)-round(a*255.);
  float m=(result.r+a.r)*127.5/256.;
  float dist=sqrt(dot(d*d,vec3(2.+m,4.,2.+255./256.-m)))/7.65;
  result.rgb=mix(result.rgb,rgb(toColor),1.-clamp((dist-tolerance)/max(.001,softness),0.,1.));
}`);

const key = effect("Color to alpha", "Utility", [
  color("backdrop", "Color", "#ffffff"), number("tolerance", "Tolerance", 0, 100, 5),
  number("softness", "Softness", 0, 100, 20), choice("area", "Area", ["Everywhere", "Edges only"]),
], (image, v) => keyOut(image, {
  color: rgb(v.backdrop) as [number, number, number], tolerance: v.tolerance,
  softness: v.softness, fromEdges: !!v.area
}), (_, v) => v.area ? undefined : { passes: [{
  uniforms: v, shader: shader + `
uniform float backdrop,tolerance,softness;
void main(){
  result=pixel(position());
  vec3 a=rgb(backdrop),d=round(result.rgb*255.)-round(a*255.);
  float m=(result.r+a.r)*127.5/256.;
  float dist=sqrt(dot(d*d,vec3(2.+m,4.,2.+255./256.-m)))/7.65;
  float keep=clamp((dist-tolerance)/max(.5,softness),0.,1.);
  if(keep<=.004)result.a=0.;
  else result=vec4((result.rgb-(1.-keep)*a)/keep,result.a*keep);
}`}] });

const radius = number("radius", "Radius", 1, 12, 1, "px");
const shape = choice("shape", "Shape", ["Square", "Round", "Diamond"]);
const outline = effect("Outline", "Pixel art", [
  choice("mode", "Position", ["Outside", "Inside", "Selective"]), radius, shape,
  color("ink", "Color", "#181422"), number("threshold", "Alpha threshold", 1, 255, 128), strength,
], (image, v) => neighborhood(image, v, 0), neighborhoodShader(0), 64);
const morphology = effect("Morphology", "Utility", [
  choice("mode", "Operation", ["Dilate", "Erode", "Expand alpha", "Contract alpha"]), radius, shape,
], (image, v) => neighborhood(image, v, 1), neighborhoodShader(1), 64);
const cleanup = effect("Isolated pixel removal", "Pixel art", [
  choice("shape", "Neighbors", ["Eight", "Four"]), number("neighbors", "Minimum neighbors", 1, 4, 1),
  number("threshold", "Alpha threshold", 1, 255, 1),
], (image, v) => neighborhood(image, { ...v, radius: 1 }, 2), neighborhoodShader(2), 9);

function neighborhood({ data, width, height }: ImageData, v: Settings, kind: number) {
  const src = data.slice(), ink = rgb(v.ink), r = v.radius;
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
    let count = 0, total = 0, best = i, alpha = src[i + 3];
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (!dx && !dy) continue;
      if (v.shape === 1 && dx * dx + dy * dy > r * r || v.shape === 2 && Math.abs(dx) + Math.abs(dy) > r) continue;
      const p = 4 * ((y + dy) * width + x + dx);
      const inside = x + dx >= 0 && x + dx < width && y + dy >= 0 && y + dy < height;
      const a = inside ? src[p + 3] : 0;
      total++;
      if (a >= v.threshold) count++;
      if (kind !== 1) continue;
      if (v.mode < 2) {
        if (inside && a && (luma(src, p) - luma(src, best)) * (v.mode ? -1 : 1) > 0) best = p;
      } else if (v.mode === 2 ? a > alpha : a < alpha) {
        alpha = a;
        if (inside && !src[i + 3]) best = p;
      }
    }
    if (kind === 2) {
      if (count < v.neighbors) data[i + 3] = 0;
    } else if (kind === 1) {
      for (let c = 0; c < 3; c++) data[i + c] = src[best + c];
      data[i + 3] = alpha;
    } else if (!v.mode ? alpha < v.threshold && count : alpha >= v.threshold && count < total) {
      for (let c = 0; c < 3; c++) data[i + c] = v.mode === 2 ? src[i + c] * (1 - v.strength / 100) : ink[c];
      if (!v.mode) data[i + 3] = 255;
    }
  }
}

function neighborhoodShader(kind: number) {
  return shader + `
uniform float mode, radius, shape, ink, threshold, strength, neighbors;
void main(){
  ivec2 p=position(); vec4 base=pixel(p); result=base;
  int r=${kind === 2 ? "1" : "int(radius)"}, count=0, total=0;
  for(int y=-r;y<=r;y++) for(int x=-r;x<=r;x++){
    if(x==0 && y==0) continue;
    if((shape==1. && x*x+y*y>r*r)||(shape==2. && abs(x)+abs(y)>r)) continue;
    vec4 c=sampleAt(p+ivec2(x,y)); total++;
    if(round(c.a*255.)>=threshold) count++;
    if(${kind}==1){
      if(mode<2.){
        if(c.a>0. && (luma(c)-luma(result))*(mode==1.?-1.:1.)>0.) result.rgb=c.rgb;
      } else if(mode==2.?c.a>result.a:c.a<result.a){
        result.a=c.a;
        if(base.a==0.) result.rgb=c.rgb;
      }
    }
  }
  if(${kind}==2 && float(count)<neighbors) result.a=0.;
  if(${kind}==0 && (mode==0.?round(base.a*255.)<threshold && count>0:round(base.a*255.)>=threshold && count<total)){
    result.rgb=mode==2.?base.rgb*(1.-strength/100.):rgb(ink);
    if(mode==0.) result.a=1.;
  }
}`;
}

export const pixelEffects = [reduction, outline, cleanup, replace, morphology, key];
