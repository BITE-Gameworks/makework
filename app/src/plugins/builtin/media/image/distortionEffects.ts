import { rgbToHsv } from "../../../../ui/color";
import { choice, clamp, effect, luma, number, radians, random, seed, shader, strength, wrap } from "./effectTools";

function remap(kind: number) {
  const labels = ["Displacement map", "Kaleidoscope", "Polar coordinates", "Frosted glass"];
  const parameters = [
    [{ type: "layer" as const, key: "map", label: "Map", default: 0 as const }, choice("channels", "Channels", ["Red / green", "Luminance"]),
    number("dx", "Horizontal", -256, 256, 30, "px"), number("dy", "Vertical", -256, 256, 30, "px")],
    [number("segments", "Segments", 2, 32, 6), number("angle", "Angle", 0, 360, 0, "°")],
    [choice("mode", "Direction", ["To polar", "To rectangular"]), number("angle", "Angle", 0, 360, 0, "°")],
    [number("radius", "Radius", 1, 100, 5, "px"), seed],
  ];
  return effect(labels[kind], "Distortion", [...parameters[kind], choice("boundary", "Edges", ["Clamp", "Repeat", "Transparent"])],
    ({ data, width, height }, v, inputs) => {
      const src = data.slice(), map = inputs?.layers.map?.data ?? src;
      const cx = (width - 1) / 2, cy = (height - 1) / 2, extent = Math.max(0.5, Math.min(cx, cy)), turn = 2 * Math.PI;
      const rotation = radians(v.angle ?? 0);
      for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
        let u = x, w = y;
        if (kind === 0) {
          const a = map[i + 3] / 255;
          u += ((v.channels ? luma(map, i) : map[i]) - 128) / 128 * v.dx * a;
          w += ((v.channels ? luma(map, i) : map[i + 1]) - 128) / 128 * v.dy * a;
        } else if (kind === 3) {
          u += (random(x + v.seed, y) - 0.5) * v.radius * 2;
          w += (random(x, y + v.seed + 33) - 0.5) * v.radius * 2;
        } else {
          const distance = Math.hypot(x - cx, y - cy);
          const angle = Math.atan2(y - cy, x - cx) - rotation;
          if (kind === 1) {
            const sector = turn / v.segments;
            const a = Math.abs(wrap(angle, sector) - sector / 2) + rotation;
            u = cx + Math.cos(a) * distance;
            w = cy + Math.sin(a) * distance;
          } else if (!v.mode) {
            u = wrap(angle, turn) / turn * (width - 1);
            w = distance / extent * (height - 1);
          } else {
            const a = x / Math.max(1, width - 1) * turn + rotation;
            const d = y / Math.max(1, height - 1) * extent;
            u = cx + d * Math.cos(a);
            w = cy + d * Math.sin(a);
          }
        }
        u = Math.floor(u + 0.50001); w = Math.floor(w + 0.50001);
        if (v.boundary === 2 && (u < 0 || w < 0 || u >= width || w >= height)) { data.fill(0, i, i + 4); continue; }
        const p = v.boundary === 1 ? wrap(w, height) * width + wrap(u, width) : clamp(w, height - 1) * width + clamp(u, width - 1);
        for (let c = 0; c < 4; c++) data[i + c] = src[4 * p + c];
      }
    }, (_, v, inputs) => ({
      passes: [{ uniforms: { ...v, kind, useMap: Number(!!inputs?.layers.map) }, shader: remapShader }], auxiliary: inputs?.layers.map,
    }));
}

const remapShader = shader + `
uniform float kind,boundary,channels,dx,dy,segments,angle,mode,seed,radius,useMap;
void main(){
  ivec2 p=position();
  vec2 s=vec2(textureSize(source,0)),center=(s-1.)*.5,q=vec2(p);
  float rotation=radians(angle), turn=6.28318530718;
  if(kind==0.){
    vec4 c=useMap>0.?texelFetch(auxiliary,p,0):pixel(p);
    vec2 value=channels>0.?vec2(luma(c)):c.rg;
    q+=(value*255.-128.)/128.*vec2(dx,dy)*c.a;
  }else if(kind==3.){
    q+=(vec2(hashCell(p+ivec2(int(seed),0)),hashCell(p+ivec2(0,int(seed)+33)))-.5)*2.*radius;
  }else{
    vec2 d=q-center;
    float dist=length(d),a=(dist==0.?0.:atan(d.y,d.x))-rotation;
    float extent=max(.5,min(center.x,center.y));
    if(kind==1.){
      float sector=turn/segments;
      a=abs(mod(a,sector)-sector*.5)+rotation;
      q=center+dist*vec2(cos(a),sin(a));
    }else if(mode==0.){
      q=vec2(mod(a,turn)/turn,dist/extent)*(s-1.);
    }else{
      a=q.x/max(1.,s.x-1.)*turn+rotation;
      q=center+vec2(cos(a),sin(a))*q.y/max(1.,s.y-1.)*extent;
    }
  }
  q=floor(q+.50001);
  if(boundary==1.){
    ivec2 n=ivec2(q), size=ivec2(s);
    for(int i=0;i<2;i++) n[i]=n[i]<0?size[i]-1-((-n[i]-1)%size[i]):n[i]%size[i];
    q=vec2(n);
  }
  result=boundary==2.?sampleAt(ivec2(q)):pixel(ivec2(q));
}`;

const sorting = effect("Pixel sorting", "Distortion", [
  choice("axis", "Axis", ["Horizontal", "Vertical"]), choice("channel", "Sort by", ["Brightness", "Hue", "Saturation"]),
  number("low", "Lower limit", 0, 255, 50), number("high", "Upper limit", 0, 255, 220), choice("order", "Order", ["Ascending", "Descending"]),
], function* ({ data, width, height }, v) {
  const src = data.slice(), lines = v.axis ? width : height, length = v.axis ? height : width, step = v.axis ? width * 4 : 4;
  const keys = new Float32Array(length);
  for (let line = 0; line < lines; line++) {
    if (!(line % 32)) yield line / lines;
    const start = v.axis ? 4 * line : 4 * width * line;
    const run: number[] = [];
    for (let k = 0; k <= length; k++) {
      const i = start + k * step;
      if (k < length && src[i + 3] && luma(src, i) >= v.low && luma(src, i) <= v.high) {
        if (v.channel) {
          const hsv = rgbToHsv({ r: src[i], g: src[i + 1], b: src[i + 2] });
          keys[k] = v.channel === 1 ? hsv.h : hsv.s;
        } else keys[k] = luma(src, i);
        run.push(k);
      } else if (run.length) {
        run.sort((a, b) => (keys[a] - keys[b]) * (v.order ? -1 : 1));
        let out = start + (k - run.length) * step;
        for (const index of run) {
          for (let c = 0; c < 4; c++) data[out + c] = src[start + index * step + c];
          out += step;
        }
        run.length = 0;
      }
    }
  }
});

const analog = effect("Analog display", "Style", [
  choice("mode", "Display", ["CRT", "VHS"]), number("curve", "Curvature", 0, 50, 8, "%"),
  number("scan", "Scanlines", 0, 100, 24, "%"), number("bleed", "Color bleed", 0, 16, 2, "px"),
  number("noise", "Noise", 0, 100, 8, "%"), number("jitter", "Tracking", 0, 32, 3, "px"), seed,
], ({ data, width, height }, v) => {
  const src = data.slice();
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
    const a = (x + 0.5) / width - 0.5, b = (y + 0.5) / height - 0.5, f = (a * a + b * b) * v.curve / 25;
    const u = x + Math.round(a * f * width + (v.mode ? (random(y, v.seed) - 0.5) * v.jitter : 0)), w = y + Math.round(b * f * height);
    if (u < 0 || w < 0 || u >= width || w >= height) { data.fill(0, i, i + 4); continue; }
    const p = 4 * (w * width + u), noise = (random(x + v.seed, y) - 0.5) * v.noise * 2.55;
    for (let c = 0; c < 3; c++) {
      const value = src[4 * (w * width + clamp(u + (c - 1) * v.bleed, width - 1)) + c];
      const mask = !v.mode && x % 3 !== c ? 0.86 : 1;
      data[i + c] = (src[p + c] + value) * 0.5 * mask * (1 - (y % 2) * v.scan / 100) + noise;
    }
    data[i + 3] = src[p + 3];
  }
}, shader + `
uniform float mode,curve,scan,bleed,noise,jitter,seed;
void main(){
  ivec2 p=position();vec2 s=vec2(textureSize(source,0)),d=(vec2(p)+.5)/s-.5;
  float shift=mode>0.?(hashCell(ivec2(p.y,int(seed)))-.5)*jitter:0.;
  ivec2 q=p+nearest(d*dot(d,d)*curve/25.*s+vec2(shift,0.));
  if(outside(q)){result=vec4(0.);return;}
  vec4 value=pixel(q);
  for(int c=0;c<3;c++){
    float mask=mode==0. && p.x%3!=c?.86:1.;
    value[c]=.5*(value[c]+pixel(q+ivec2((c-1)*int(bleed),0))[c])*mask*(1.-float(p.y%2)*scan/100.)
      +(hashCell(p+ivec2(int(seed),0))-.5)*noise/100.;
  }
  result=value;
}`, 2, [{ label: "CRT", values: {} }, { label: "VHS", values: { mode: "VHS", curve: 0, scan: 8, noise: 16, bleed: 4, jitter: 6 } }]);

const mixer = effect("Channel mixer", "Utility",
  ["Red", "Green", "Blue"].flatMap((output, i) => ["R", "G", "B"].map((input, j) => number("m" + i + j, output + " from " + input, -200, 200, i === j ? 100 : 0, "%"))),
  ({ data }, v) => {
    const m = Array.from({ length: 9 }, (_, i) => v["m" + Math.floor(i / 3) + i % 3] / 100);
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      for (let c = 0; c < 3; c++) data[i + c] = r * m[3 * c] + g * m[3 * c + 1] + b * m[3 * c + 2];
    }
  }, shader + `
uniform float m00,m01,m02,m10,m11,m12,m20,m21,m22;
void main(){
  result=pixel(position());
  result.rgb=result.rgb*mat3(m00,m01,m02,m10,m11,m12,m20,m21,m22)/100.;
}`, 1, [{ label: "Swap red and blue", values: { m00: 0, m02: 100, m22: 0, m20: 100 } }]);

const equalize = effect("Histogram equalization", "Utility", [choice("mode", "Mode", ["Luminance", "RGB"]), strength],
  ({ data }, v) => {
    const passes = v.mode ? 3 : 1;
    for (let c = 0; c < passes; c++) {
      const histogram = new Uint32Array(256);
      let count = 0;
      const value = (i: number) => v.mode ? data[i + c] : Math.round(luma(data, i));
      for (let i = 0; i < data.length; i += 4) if (data[i + 3]) { histogram[value(i)]++; count++; }
      const first = histogram.find((n) => n > 0);
      if (!first || first === count) continue;
      let sum = 0;
      const offset = Float32Array.from(histogram, (n, k) => {
        sum += n;
        return ((sum - first) * 255 / (count - first) - k) * v.strength / 100;
      });
      for (let i = 0; i < data.length; i += 4) if (data[i + 3]) {
        const d = offset[value(i)];
        if (v.mode) data[i + c] += d;
        else for (let j = 0; j < 3; j++) data[i + j] += d;
      }
    }
  });

export const distortionEffects = [remap(0), remap(1), remap(2), remap(3), sorting, analog, mixer, equalize];
