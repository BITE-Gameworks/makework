import { drawPasses, header } from "./gpu";
import type { EffectValues } from "../../types";
import { filterRadius } from "./kuwahara";

// Encode the same orientation and elongation bins used by the CPU in two 8-bit channels.
const orientation = header + `
uniform float anisotropy;
vec3 colorAt(ivec2 p) {
  vec4 c = texelFetch(source, clamp(p, ivec2(0), textureSize(source, 0) - 1), 0);
  return c.rgb * c.a;
}
void main() {
  ivec2 center = ivec2(gl_FragCoord.xy);
  vec3 tensor = vec3(0.0);
  const float weights[5] = float[5](1.0, 4.0, 6.0, 4.0, 1.0);
  for (int y = -2; y <= 2; ++y) for (int x = -2; x <= 2; ++x) {
    ivec2 p = clamp(center + ivec2(x,y), ivec2(0), textureSize(source, 0) - 1);
    vec3 dx = colorAt(p + ivec2(1,0)) - colorAt(p - ivec2(1,0));
    vec3 dy = colorAt(p + ivec2(0,1)) - colorAt(p - ivec2(0,1));
    tensor += vec3(dot(dx,dx), dot(dx,dy), dot(dy,dy)) * weights[x+2] * weights[y+2];
  }
  vec2 axis = vec2(tensor.x - tensor.z, 2.0 * tensor.y);
  float level = floor(0.5 + 8.0 * anisotropy * length(axis) / max(1e-20, tensor.x + tensor.z));
  float direction = level > 0.0 ? floor(0.5 + (atan(axis.y, axis.x) / 3.14159265 + 1.0) * 16.0) : 0.0;
  result = vec4(mod(direction, 32.0), level, 0.0, 255.0) / 255.0;
}`;

const sectorFilter = header + `
uniform sampler2D axes;
uniform float radius, threshold, blend;
uniform int rowOffset;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) + ivec2(0, rowOffset);
  vec4 original = texelFetch(source, p, 0);
  if (original.a == 0.0) { result = original; return; }
  vec2 shape = floor(texelFetch(axes, p, 0).rg * 255.0 + 0.5);
  float angle = shape.x * 3.14159265 / 32.0;
  float stretch = 1.0 + shape.y / 8.0;
  vec2 size = vec2(radius * stretch, radius / stretch);
  vec2 axis = vec2(cos(angle), sin(angle));
  vec2 normal = vec2(-axis.y, axis.x);
  ivec2 reach = ivec2(ceil(abs(axis) * size.x + abs(normal) * size.y));
  float zeta = 2.0 / radius;
  float eta = (zeta + 0.8314696123) / 0.3086582838;
  vec4 means[8];
  float squares[8];
  for (int i = 0; i < 8; ++i) { means[i] = vec4(0.0); squares[i] = 0.0; }
  for (int y = -reach.y; y <= reach.y; ++y) for (int x = -reach.x; x <= reach.x; ++x) {
    ivec2 q = p + ivec2(x,y);
    if (any(lessThan(q, ivec2(0))) || any(greaterThanEqual(q, textureSize(source,0)))) continue;
    vec2 offset = vec2(x,y);
    vec2 v = vec2(dot(axis,offset), dot(normal,offset)) / size;
    float d = dot(v,v);
    if (d > 1.000001) continue;
    vec4 pixel = texelFetch(source,q,0);
    vec3 delta = (pixel.rgb - original.rgb) * 255.0;
    float square = dot(delta,delta);
    vec4 u = vec4(v.x, (v.x + v.y) * 0.70710678, v.y, (v.y - v.x) * 0.70710678);
    vec4 base = zeta - eta * u.zwxy * u.zwxy;
    vec4 pos = max(base + u, 0.0), neg = max(base - u, 0.0);
    pos *= pos;
    neg *= neg;
    float radial = pixel.a * exp(-3.125 * d) / dot(pos + neg, vec4(1.0));
    for (int i = 0; i < 4; ++i) {
      float a = pos[i] * radial, b = neg[i] * radial;
      means[i] += a * vec4(delta,1.0);
      means[i+4] += b * vec4(delta,1.0);
      squares[i] += a * square;
      squares[i+4] += b * square;
    }
  }
  vec4 total = vec4(0.0);
  for (int i = 0; i < 8; ++i) {
    vec3 mean = means[i].rgb / means[i].a;
    float variance = max(0.0, squares[i] / means[i].a - dot(mean,mean));
    float ratio = variance / (threshold * threshold);
    float weight = 1.0 / (1.0 + ratio * ratio * ratio * ratio);
    total += weight * vec4(mean,1.0);
  }
  result = vec4(original.rgb + blend * total.rgb / (255.0 * total.a), original.a);
}`;

export function* gpuKuwahara(image: ImageData, amount: number, values?: EffectValues) {
  const radius = filterRadius(amount, values);
  return yield* drawPasses(image, [
    { shader: orientation, uniforms: { anisotropy: Number(values?.anisotropy ?? 100) / 100 } },
    { shader: sectorFilter, uniforms: {
      radius, threshold: Number(values?.sharpness ?? 20), blend: Number(values?.blend ?? 100) / 100,
    }, useAxes: true },
  ], radius * radius);
}
