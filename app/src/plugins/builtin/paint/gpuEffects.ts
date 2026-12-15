import type { EffectValues, ImageEffect } from "../../types";
import { drawPasses, header } from "./gpu";

export const common = header + `
uniform int rowOffset;
ivec2 position() { return ivec2(gl_FragCoord.xy) + ivec2(0, rowOffset); }
vec4 pixel(ivec2 p) { return texelFetch(source, clamp(p, ivec2(0), textureSize(source,0)-1), 0); }
float hashCell(ivec2 p) {
  uint n = uint(p.x) * 374761393u + uint(p.y) * 668265263u;
  n = (n ^ (n >> 13u)) * 1274126177u;
  return float(n ^ (n >> 16u)) / 4294967296.0;
}
`;

const noiseShader = common + `
uniform float cells, scale, contrast, seed, jitter, metric, mode, offsetX, offsetY, lowColor, highColor;
vec3 rgb(float f) {
  int v = int(f);
  return vec3(v >> 16, (v >> 8) & 255, v & 255) / 255.0;
}
float voronoi(vec2 p) {
  ivec2 origin = ivec2(floor(p));
  float first = 100.0, second = 100.0, value = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    ivec2 q = origin + ivec2(x,y);
    vec2 randomOffset = vec2(hashCell(q+ivec2(int(seed),0)), hashCell(q+ivec2(19,31+int(seed))));
    vec2 diff = abs(p - vec2(q) - 0.5 - jitter * (randomOffset - 0.5));
    float d = metric == 0.0 ? length(diff) : (metric == 1.0 ? diff.x + diff.y : max(diff.x,diff.y));
    if (d < first) {
      second = first;
      first = d;
      value = hashCell(q + ivec2(-int(seed),7));
    } else second = min(second,d);
  }
  return mode == 0.0 ? first : mode == 1.0 ? second : mode == 2.0 ? second - first : value;
}
float corner(vec2 p, ivec2 q) {
  vec2 v = p - vec2(q) + float(q.x + q.y) * 0.2113248654;
  float angle = hashCell(q) * 6.283185307;
  float w = max(0.0, 0.5 - dot(v,v));
  return w*w*w*w * dot(v,vec2(cos(angle),sin(angle)));
}
float simplex(vec2 p) {
  ivec2 q = ivec2(floor(p + (p.x+p.y)*0.3660254038));
  vec2 d = p - vec2(q);
  ivec2 mid = d.x > d.y ? ivec2(1,0) : ivec2(0,1);
  return 0.5 + 45.0 * (corner(p,q) + corner(p,q+mid) + corner(p,q+1));
}
uniform float warp, seamless, octaves, persistence, lacunarity, ridged;
float field(vec2 at) {
  vec2 p=(at+vec2(offsetX,offsetY))/scale;
  if(warp>0.) p+=warp*(vec2(simplex(p),simplex(p+vec2(31,-17)))-.5);
  if(cells>0.) return voronoi(p);
  float sum=0., total=0., w=1.;
  for(int i=0;i<int(octaves);i++){
    float n=simplex(p);
    sum+=w*(ridged>0.?1.-abs(n*2.-1.):n);
    total+=w;
    w*=persistence;
    p*=lacunarity;
  }
  return sum/total;
}
void main() {
  vec2 p=vec2(position());
  float t=field(p);
  if(seamless>0.){
    vec2 s=max(vec2(textureSize(source,0))-1.,vec2(1.));
    vec2 f=(1.-cos(3.14159265*p/s))*.5;
    t=mix(mix(t,field(p-vec2(s.x,0)),f.x),mix(field(p-vec2(0,s.y)),field(p-s),f.x),f.y);
  }
  result = vec4(mix(rgb(lowColor),rgb(highColor),clamp((t-0.5)*contrast+0.5,0.0,1.0)),1.0);
}`;

const blurShader = common + `
uniform float radius, horizontal, gaussian;
void main() {
  ivec2 p = position(), axis = horizontal > 0.0 ? ivec2(1,0) : ivec2(0,1);
  vec4 sum = vec4(0.0);
  float total = 0.0;
  for (int i = -int(radius); i <= int(radius); ++i) {
    vec4 c = pixel(p + i * axis);
    float d = float(i) / radius;
    float w = gaussian > 0.0 ? exp(-3.0*d*d) : 1.0;
    sum += w * c.a * vec4(c.rgb,1.0);
    total += w;
  }
  result = vec4(sum.rgb / max(sum.a,1e-12),sum.a/total);
}`;

const smoothShader = common + `
uniform float radius, strength, kuwahara;
void main() {
  ivec2 p = position();
  vec4 original = pixel(p);
  result = original;
  int r = int(radius);
  float best = 1e20;
  for (int q = 0; q < (kuwahara > 0.0 ? 4 : 1); ++q) {
    ivec2 low = ivec2((q & 1) != 0 ? 0 : -r, (q & 2) != 0 ? 0 : -r);
    ivec2 high = min(p + low + (kuwahara > 0.0 ? r : 2*r),textureSize(source,0)-1);
    low = max(p + low,ivec2(0));
    vec3 sum = vec3(0.0);
    float squares = 0.0, n = 0.0;
    for (int y = low.y; y <= high.y; y++) for (int x = low.x; x <= high.x; x++) {
      vec4 c = pixel(ivec2(x,y));
      vec3 delta = round(c.rgb * 255.0) - round(original.rgb * 255.0);
      if (c.a == 0.0 || (kuwahara == 0.0 && dot(abs(delta),vec3(1.0)) > strength * 384.0)) continue;
      sum += delta;
      squares += dot(delta,delta);
      n += 1.0;
    }
    if (n == 0.0) continue;
    vec3 mean = sum/n;
    float variance = squares/n - dot(mean,mean);
    if (variance < best) {
      best = variance;
      result.rgb = original.rgb + mean * (kuwahara > 0.0 ? strength : 1.0) / 255.0;
    }
  }
}`;

const edgeShader = common + `
uniform float mode, strength, distancePx, angle, alphaHeight, lighting, altitude;
float elevation(ivec2 p) {
  vec4 c = pixel(p);
  float luma = dot(c.rgb,vec3(0.25,0.5,0.25));
  if (mode != 3.0) return luma;
  if (any(lessThan(p,ivec2(0))) || any(greaterThanEqual(p,textureSize(source,0)))) return 0.0;
  return c.a * (alphaHeight > 0.0 ? 1.0 : 0.25 + 0.75*luma);
}
void main() {
  ivec2 p = position();
  result = pixel(p);
  vec2 slope = vec2(0.0);
  for (int d = mode == 3.0 ? 1 : int(distancePx); d <= int(distancePx); d++) {
    slope.x += elevation(p-ivec2(d,0))-elevation(p+ivec2(d,0));
    slope.y += elevation(p-ivec2(0,d))-elevation(p+ivec2(0,d));
  }
  if (mode == 3.0) {
    float light = clamp(dot(slope,vec2(cos(angle),sin(angle))) * strength / distancePx,-1.0,1.0);
    if (result.a > 0.0) result.rgb = mix(result.rgb,vec3(light > 0.0 ? 1.0 : 0.0),abs(light));
  } else if (mode == 2.0) {
    vec3 normal=normalize(lighting==2.?result.rgb-.5:vec3(slope.x,-slope.y,32.0/(255.0*strength)));
    vec3 light=vec3(cos(angle)*cos(altitude),-sin(angle)*cos(altitude),sin(altitude));
    result.rgb=lighting>0.?vec3(dot(normal,light)):.5+.5*normal;
  } else result.rgb = (mode == 0.0 ? vec3(128.0/255.0) : result.rgb) + (slope.x+slope.y)*strength;
}`;

const glitchShader = common + `
uniform float seed, band, displacement, red, green, blue, radial;
void main() {
  ivec2 p = position();
  int w = textureSize(source,0).x;
  int shift = int(floor((hashCell(ivec2(int(seed),p.y/int(band))) - 0.5) * displacement * float(w) / 3.0 + 0.5));
  result = pixel(p);
  ivec2 s=textureSize(source,0);
  ivec2 d=ivec2(floor(radial*vec2(2*p+1-s)/vec2(s)+.5))+ivec2(shift,0);
  for(int c=0;c<3;c++){
    ivec2 q=p+(1-c)*d+ivec2(int(vec3(red,green,blue)[c]),0);
    q.x=q.x<0?w-1-((-q.x-1)%w):q.x%w;
    result[c]=pixel(q)[c];
  }
}`;

export function* gpuEffect(effect: ImageEffect, image: ImageData, v: EffectValues) {
  const label = effect.label;
  if (label === "Box blur" || label === "Gaussian blur") {
    const axes = v.axis === "Both" ? [1, 0] : [Number(v.axis === "Horizontal")];
    return yield* drawPasses(image, axes.map((horizontal) => ({
      shader: blurShader, uniforms: { horizontal, radius: Number(v.radius), gaussian: Number(label === "Gaussian blur") },
    })), Number(v.radius));
  }
  if (label === "Denoise" || label === "Kuwahara") {
    return yield* drawPasses(image, [{ shader: smoothShader, uniforms: {
      radius: Number(v.radius), strength: Number(v.strength) / 100, kuwahara: Number(label === "Kuwahara"),
    } }], Number(v.radius) ** 2);
  }
  if (label === "Glitch") {
    return yield* drawPasses(image, [{ shader: glitchShader, uniforms: {
      red: Number(v.red ?? 0), green: Number(v.green ?? 0), blue: Number(v.blue ?? 0), radial: Number(v.radial ?? 0),
      seed: Number(v.seed), band: Number(v.band), displacement: Number(v.shift) / 100,
    } }]);
  }
  if (label === "Voronoi noise" || label === "Simplex noise") {
    return yield* drawPasses(image, [{ shader: noiseShader, uniforms: {
      warp: Number(v.warp ?? 0)/100, seamless: Number(v.seamless === "On"), ridged: Number(v.fractal === "Ridged"),
      octaves: Number(v.octaves ?? 1), persistence: Number(v.persistence ?? 50)/100, lacunarity: Number(v.lacunarity ?? 2),
      cells: Number(label === "Voronoi noise"), seed: Number(v.seed ?? 0), jitter: Number(v.jitter ?? 100) / 100,
      scale: Number(v.scale), contrast: Number(v.contrast) / 100, offsetX: Number(v.offsetX), offsetY: Number(v.offsetY),
      lowColor: parseInt(String(v.low).slice(1), 16), highColor: parseInt(String(v.high).slice(1), 16),
      metric: ["Euclidean", "Manhattan", "Chebyshev"].indexOf(String(v.metric)),
      mode: ["F1", "F2", "F2 - F1", "Cell value"].indexOf(String(v.mode)),
    } }], 8);
  }
  const mode = ["Emboss", "Relief", "Depth to normal map", "Bevel"].indexOf(label);
  if (mode < 0) return false;
  const alpha = v.source === "Alpha" || (v.source === "Auto" && image.data.some((a, i) => i % 4 === 3 && a < 255));
  return yield* drawPasses(image, [{ shader: edgeShader, uniforms: {
    lighting: v.output === "Light normal map" ? 2 : Number(v.output === "Lit height"), altitude: Number(v.elevation ?? 45)*Math.PI/180,
    mode, strength: Number(v.strength) / 100, distancePx: Number(v.step),
    angle: Number(v.angle ?? 225) * Math.PI / 180, alphaHeight: Number(alpha),
  } }], mode === 3 ? Number(v.step) : 1);
}

export function accelerated(effect: ImageEffect): ImageEffect {
  return { ...effect, *previewSteps(image, amount, values, inputs) {
    if (values && (yield* gpuEffect(effect, image, values))) return;
    if (effect.previewSteps) yield* effect.previewSteps(image, amount, values, inputs);
    else effect.apply(image, amount, values, inputs);
  } };
}
