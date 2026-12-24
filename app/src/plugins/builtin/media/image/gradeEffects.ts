import { choice, clamp, color, effect, number, radians, random, rgb, seed, shader, type Settings } from "./effectTools";

const percent = (key: string, label: string) => number(key, label, -100, 100, 0, "%");
const wheel = (key: string, label: string) => [
  percent(key, label + " brightness"), color(key + "Color", label + " color", "#808080"),
];

function balance(value: number, brightness: number) {
  return rgb(value).map(c => (c-128)/510 + brightness/200);
}

const grade = effect("Color grade", "Color", [
  number("exposure", "Exposure", -3, 3, 0, " stops", .01), percent("contrast", "Contrast"),
  percent("temperature", "Temperature"), percent("tint", "Tint"), percent("saturation", "Saturation"),
  percent("vibrance", "Vibrance"), number("hue", "Hue", -180, 180, 0, "°"),
  ...wheel("shadows", "Shadows"), ...wheel("midtones", "Midtones"), ...wheel("highlights", "Highlights"),
], ({ data }, v) => {
  const low = balance(v.shadowsColor!, v.shadows!), mid = balance(v.midtonesColor!, v.midtones!);
  const high = balance(v.highlightsColor!, v.highlights!);
  const gain = 2 ** v.exposure! * (1 + v.contrast!/100) / 255;
  const offset = -v.contrast!/200, temperature = v.temperature!/500, tint = v.tint!/500;
  const cos = Math.cos(radians(v.hue!)), sin = Math.sin(radians(v.hue!)) / Math.sqrt(3);
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]!*gain + offset + temperature;
    const g = data[i+1]!*gain + offset - tint;
    const b = data[i+2]!*gain + offset - temperature;
    const light = r*.2126 + g*.7152 + b*.0722;
    const x = clamp(light), dark = (1-x)**2, bright = x*x, center = 4*x*(1-x);
    const sat = (1+v.saturation!/100)*(1+v.vibrance!/100*(1-clamp(Math.max(r,g,b)-Math.min(r,g,b))));
    const mean = (r+g+b)/3;
    const base = light + sat*(mean*(1-cos)-light);
    data[i] = 255*(base + sat*(cos*r + sin*(b-g)) + dark*low[0]! + center*mid[0]! + bright*high[0]!);
    data[i+1] = 255*(base + sat*(cos*g + sin*(r-b)) + dark*low[1]! + center*mid[1]! + bright*high[1]!);
    data[i+2] = 255*(base + sat*(cos*b + sin*(g-r)) + dark*low[2]! + center*mid[2]! + bright*high[2]!);
  }
}, shader + `
uniform float exposure,contrast,temperature,tint,saturation,vibrance,hue;
uniform float shadows,midtones,highlights,shadowsColor,midtonesColor,highlightsColor;
vec3 balance(float c,float level) { return (rgb(c)*255.-128.)/510.+level/200.; }
void main() {
  vec4 p=pixel(position());
  vec3 c=p.rgb*exp2(exposure)*(1.+contrast/100.)-contrast/200.+vec3(temperature,-tint,-temperature)/500.;
  float light=dot(c,vec3(.2126,.7152,.0722)), x=clamp(light,0.,1.);
  float rangeValue=max(c.r,max(c.g,c.b))-min(c.r,min(c.g,c.b));
  float sat=(1.+saturation/100.)*(1.+vibrance/100.*(1.-clamp(rangeValue,0.,1.)));
  float angle=radians(hue), mean=(c.r+c.g+c.b)/3.;
  vec3 rotated=mean+(c-mean)*cos(angle)+(c.brg-c.gbr)*sin(angle)/sqrt(3.);
  result=vec4(mix(vec3(light),rotated,sat)+(1.-x)*(1.-x)*balance(shadowsColor,shadows)
    +4.*x*(1.-x)*balance(midtonesColor,midtones)+x*x*balance(highlightsColor,highlights),p.a);
}`, 1, [
  { label: "Warm", values: { temperature: 25 } },
  { label: "Cool", values: { temperature: -25 } },
  { label: "Teal and orange", values: { shadowsColor: "#409898", highlightsColor: "#c89050" } },
  { label: "Faded", values: { shadows: 20, contrast: -10, saturation: -20 } },
  { label: "High contrast", values: { contrast: 40 } },
  { label: "Black and white", values: { saturation: -100 } },
]);

const knots = ["black", "shadows", "midtones", "highlights", "white"];

function spline(v: Settings) {
  const points = knots.map(key => v[key]!);
  const slopes = points.map((p, i) => {
    if (!i) return points[1]! - p;
    if (i === 4) return p - points[3]!;
    const left = p - points[i-1]!, right = points[i+1]! - p;
    return left*right > 0 ? 2*left*right/(left+right) : 0;
  });
  return { points, slopes };
}

const curves = effect("Curves", "Color", [
  choice("channel", "Channel", ["All", "Red", "Green", "Blue"]),
  ...knots.map((key, i) => number(key, key[0]!.toUpperCase()+key.slice(1), 0, 1, i/4, "", .01)),
], ({ data }, v) => {
  const { points, slopes } = spline(v);
  const table = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) {
    const x = 4*i/255, k = Math.min(3, Math.floor(x)), t = x-k;
    const a = points[k]!, delta = points[k+1]!-a;
    table[i] = 255*(a + t*t*(3-2*t)*delta + t*(1-t)*((1-t)*slopes[k]!-t*slopes[k+1]!));
  }
  if (v.channel) {
    for (let i = v.channel-1; i < data.length; i += 4) data[i] = table[data[i]!]!;
  } else for (let i = 0; i < data.length; i += 4) {
    data[i] = table[data[i]!]!;
    data[i+1] = table[data[i+1]!]!;
    data[i+2] = table[data[i+2]!]!;
  }
}, (_, v) => {
  spline(v).slopes.forEach((s, i) => v["s"+i] = s);
  return { passes: [{ uniforms: v, shader: shader + `
uniform float channel,black,shadows,midtones,highlights,white,s0,s1,s2,s3,s4;
float curve(float x) {
  float y[5]=float[5](black,shadows,midtones,highlights,white);
  float s[5]=float[5](s0,s1,s2,s3,s4);
  int k=min(3,int(x*4.));
  float t=x*4.-float(k);
  return mix(y[k],y[k+1],t*t*(3.-2.*t))+t*(1.-t)*((1.-t)*s[k]-t*s[k+1]);
}
void main() {
  vec4 p=pixel(position());
  result=vec4(channel==0.||channel==1.?curve(p.r):p.r,channel==0.||channel==2.?curve(p.g):p.g,
    channel==0.||channel==3.?curve(p.b):p.b,p.a);
}` }] };
});

const vignette = effect("Vignette", "Color", [
  number("strength", "Strength", 0, 100, 50, "%"), number("radius", "Radius", 0, 100, 40, "%"),
], ({ data, width, height }, v) => {
  const radius = v.radius!/100;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = 4*(y*width+x);
    const t = clamp((((2*x+1)/width-1)**2 + ((2*y+1)/height-1)**2 - radius)/ (2-radius));
    const gain = 1-v.strength!/100*t*t*(3-2*t);
    for (let c = 0; c < 3; c++) data[i+c] = data[i+c]!*gain;
  }
}, shader + `
uniform float strength,radius;
void main() {
  vec2 uv=2.*gl_FragCoord.xy/vec2(textureSize(source,0))-1.;
  vec4 p=pixel(position());
  result=vec4(p.rgb*(1.-strength/100.*smoothstep(radius/100.,2.,dot(uv,uv))),p.a);
}`);

const grain = effect("Film grain", "Color", [number("strength", "Strength", 0, 100, 10, "%"), seed],
  ({ data, width, height }, v) => {
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = 4*(y*width+x), noise = (random(x+v.seed!, y)-.5)*v.strength!*2.55;
      for (let c = 0; c < 3; c++) data[i+c] = data[i+c]!+noise;
    }
  }, shader + `
uniform float strength,seed;
void main() {
  vec4 p=pixel(position());
  result=vec4(p.rgb+(hashCell(position()+ivec2(int(seed),0))-.5)*strength/100.,p.a);
}`);

export const gradeEffects = [grade, curves, vignette, grain];
