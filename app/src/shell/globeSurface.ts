// The Nodes globe's surface: a map of the land wrapped on a sphere by WebGL2 (ADR 0041). For each pixel of the disk the
// shader finds the point of the sphere under it, turns it by the globe's rotation into longitude and latitude and reads
// the map there, so the sphere has no polygons to clip at its edge. The graticule is worked out in the shader too.
// Points, lines and labels stay on the 2D canvas over it (NodesGlobe.tsx), placed by d3's geoOrthographic, which turns
// the globe the same way as `viewToGlobe`.
import { geoEquirectangular, geoPath } from "d3-geo";
import { feature } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import { reportCrash } from "../core/crashReports";
import { afterSlides } from "../ui/transitions";

// Land coverage (0 to 255) on an equirectangular map, north in the first row, longitude -180 at the left.
export interface LandMask {
  width: number;
  height: number;
  data: Uint8Array;
}

// Red, green, blue and alpha from 0 to 1, the colors multiplied by alpha.
export type Rgba = [number, number, number, number];

export interface SurfaceView {
  rotation: [number, number, number];
  // In CSS px on the canvas, like the projection's translate and scale.
  cx: number;
  cy: number;
  radius: number;
  // The canvas's CSS size (square) and the device pixel ratio.
  size: number;
  ratio: number;
  ocean: Rgba;
  land: Rgba;
}

export interface GlobeSurface {
  // Whether it drew: not while its context is lost.
  draw(view: SurfaceView): boolean;
  setLand(mask: LandMask): void;
  dispose(): void;
}

// About 20 km a pixel at the equator, finer than land-110m's outlines.
const maskWidth = 2048;
const maskHeight = 1024;
// Graticule lines, in CSS px.
const lineWidth = 0.5;

// Turns a point of the view (toward the viewer, right, up) into the globe's x (lon 0, lat 0), y (lon 90) and z
// (north). geoOrthographic's `rotate` turns by lambda about the pole, then by phi about the axis to the right, then by
// gamma about the axis toward the viewer; this is that undone. Column-major, for `uniformMatrix3fv`.
export function viewToGlobe([lambda, phi, gamma]: [number, number, number]): Float32Array {
  const l = (lambda * Math.PI) / 180;
  const p = (phi * Math.PI) / 180;
  const g = (gamma * Math.PI) / 180;
  const [cl, sl, cp, sp, cg, sg] = [Math.cos(l), Math.sin(l), Math.cos(p), Math.sin(p), Math.cos(g), Math.sin(g)];
  return new Float32Array([
    cl * cp, -sl * cp, -sp,
    sl * cg - cl * sp * sg, cl * cg + sl * sp * sg, -cp * sg,
    cl * sp * cg + sl * sg, cl * sg - sl * sp * cg, cp * cg,
  ]);
}

let mask: Promise<LandMask> | null = null;
// Drawn once, after any view sliding in: it takes tens of ms.
export function loadLandMask(): Promise<LandMask> {
  mask ??= Promise.all([import("world-atlas/land-110m.json"), afterSlides()]).then(([m]) => {
    const topology = m.default as unknown as Topology<{ land: GeometryCollection }>;
    const canvas = document.createElement("canvas");
    canvas.width = maskWidth;
    canvas.height = maskHeight;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    const projection = geoEquirectangular().scale(maskWidth / (2 * Math.PI)).translate([maskWidth / 2, maskHeight / 2]);
    context.beginPath();
    geoPath(projection, context)(feature(topology, topology.objects.land));
    context.fill();
    // Coverage is the alpha: getImageData gives colors unpremultiplied, full at every pixel touched.
    const rgba = context.getImageData(0, 0, maskWidth, maskHeight).data;
    const data = new Uint8Array(maskWidth * maskHeight);
    for (let i = 0; i < data.length; i++) data[i] = rgba[i * 4 + 3];
    return { width: maskWidth, height: maskHeight, data };
  });
  return mask;
}

let probe: CanvasRenderingContext2D | null = null;
// Any CSS color the theme allows (hex, functions, names), as the shader takes it.
export function glColor(value: string): Rgba {
  if (!probe) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    probe = canvas.getContext("2d", { willReadFrequently: true })!;
  }
  probe.clearRect(0, 0, 1, 1);
  // A value the canvas doesn't take leaves the last one: start from none.
  probe.fillStyle = "transparent";
  probe.fillStyle = value;
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
  const alpha = a / 255;
  return [(r / 255) * alpha, (g / 255) * alpha, (b / 255) * alpha, alpha];
}

// One triangle over the whole canvas, without buffers.
const vertexShader = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

// Derivatives (fwidth) are taken before anything depends on being inside the disk: they are undefined in a branch only
// some pixels of a 2x2 block take.
const fragmentShader = `#version 300 es
precision highp float;
uniform vec2 center;
uniform float radius;
uniform mat3 turn;
uniform sampler2D landMap;
uniform vec4 oceanColor;
uniform vec4 landColor;
uniform float lineWidth;
out vec4 color;

const float PI = 3.141592653589793;

void main() {
  vec2 p = (gl_FragCoord.xy - center) / radius;
  float r = length(p);
  vec3 g = turn * vec3(sqrt(max(0.0, 1.0 - r * r)), p);
  float lat = asin(clamp(g.z, -1.0, 1.0));
  // Longitude jumps from 1 to 0 at the antimeridian (u1) or from 0.5 to -0.5 at lon 0 (u2), the same place on a
  // repeating map. u2 only where u1 jumps across this block (a change near 1): elsewhere both change alike, and
  // rounding must not pick one pixel by pixel.
  float u1 = atan(g.y, g.x) / (2.0 * PI) + 0.5;
  float u2 = fract(u1 + 0.5) - 0.5;
  float u = fwidth(u1) > fwidth(u2) + 0.5 ? u2 : u1;
  float coverage = texture(landMap, vec2(u, 0.5 - lat / PI)).r;
  float edge = max(0.7 * fwidth(coverage), 0.001);
  float isLand = smoothstep(0.5 - edge, 0.5 + edge, coverage);

  // The graticule of d3's geoGraticule10: meridians every 10 degrees up to 80 north and south, every 90 to the poles;
  // parallels every 10 degrees from 80 south to 80 north. Distances in pixels, so lines keep their width.
  float lon = u * 360.0;
  float latDeg = degrees(lat);
  float lonPx = max(fwidth(lon), 1e-6);
  float latPx = max(fwidth(latDeg), 1e-6);
  float every = abs(latDeg) <= 80.0 ? 10.0 : 90.0;
  float meridian = abs(fract(lon / every + 0.5) - 0.5) * every / lonPx;
  float parallel = abs(latDeg - clamp(round(latDeg / 10.0) * 10.0, -80.0, 80.0)) / latPx;
  float away = min(meridian, parallel) - max(lineWidth - 1.0, 0.0) * 0.5;
  float line = min(lineWidth, 1.0) * (1.0 - smoothstep(0.0, 1.0, away));

  float inside = clamp((1.0 - r) * radius + 0.5, 0.0, 1.0);
  color = mix(oceanColor, landColor, max(isLand, line)) * inside;
}`;

type Program = {
  program: WebGLProgram;
  texture: WebGLTexture;
  at: Record<"center" | "radius" | "turn" | "oceanColor" | "landColor" | "lineWidth", WebGLUniformLocation | null>;
};

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(`Globe shader: ${gl.getShaderInfoLog(shader)}`);
  return shader;
}

function build(gl: WebGL2RenderingContext): Program {
  const program = gl.createProgram()!;
  const shaders = [compile(gl, gl.VERTEX_SHADER, vertexShader), compile(gl, gl.FRAGMENT_SHADER, fragmentShader)];
  shaders.forEach((shader) => gl.attachShader(program, shader));
  gl.linkProgram(program);
  shaders.forEach((shader) => gl.deleteShader(shader));
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`Globe program: ${gl.getProgramInfoLog(program)}`);
  gl.useProgram(program);
  gl.uniform1i(gl.getUniformLocation(program, "landMap"), 0);
  const texture = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  // All sea until the map is there.
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([0]));
  const names = ["center", "radius", "turn", "oceanColor", "landColor", "lineWidth"] as const;
  const at = Object.fromEntries(names.map((name) => [name, gl.getUniformLocation(program, name)])) as Program["at"];
  return { program, texture, at };
}

// Null without WebGL2 or when the shaders fail: the globe is a plain disk then. `restored` asks for a frame once a lost
// context is back.
export function createGlobeSurface(canvas: HTMLCanvasElement, restored: () => void): GlobeSurface | null {
  const gl = canvas.getContext("webgl2", {
    alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power",
  });
  if (!gl) return null;
  let land: LandMask | null = null;
  let current: Program | null = null;
  const upload = () => {
    if (!current || !land) return;
    gl.bindTexture(gl.TEXTURE_2D, current.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, land.width, land.height, 0, gl.RED, gl.UNSIGNED_BYTE, land.data);
    gl.generateMipmap(gl.TEXTURE_2D);
  };
  const start = (): boolean => {
    try {
      current = build(gl);
      upload();
      return true;
    } catch (error) {
      current = null;
      reportCrash(error, "Nodes globe surface");
      return false;
    }
  };
  if (!start()) return null;
  const lost = (event: Event) => {
    event.preventDefault();
    current = null;
  };
  const back = () => {
    if (start()) restored();
  };
  canvas.addEventListener("webglcontextlost", lost);
  canvas.addEventListener("webglcontextrestored", back);

  return {
    draw(view) {
      if (!current || gl.isContextLost()) return false;
      const pixels = Math.round(view.size * view.ratio);
      if (canvas.width !== pixels) {
        canvas.width = pixels;
        canvas.height = pixels;
      }
      gl.viewport(0, 0, pixels, pixels);
      const { at } = current;
      // gl_FragCoord counts from the bottom left, in device pixels.
      gl.uniform2f(at.center, view.cx * view.ratio, pixels - view.cy * view.ratio);
      gl.uniform1f(at.radius, view.radius * view.ratio);
      gl.uniformMatrix3fv(at.turn, false, viewToGlobe(view.rotation));
      gl.uniform4fv(at.oceanColor, view.ocean);
      gl.uniform4fv(at.landColor, view.land);
      gl.uniform1f(at.lineWidth, lineWidth * view.ratio);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return true;
    },
    setLand(mask) {
      land = mask;
      upload();
    },
    dispose() {
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("webglcontextrestored", back);
      if (current) {
        gl.deleteTexture(current.texture);
        gl.deleteProgram(current.program);
      }
      current = null;
      // Browsers keep only so many contexts; this one is let go now, not when it is collected.
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
