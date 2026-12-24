// Runs image effects as shaders on the graphics card. Effects that follow each other run as one chain: the picture goes
// to the card once and comes back once, however many there are.
import type { EffectInputs, EffectValues, ImageEffect } from "../../../types";

const vertex = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export const header = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D source;
out vec4 result;
`;

function program(gl: WebGL2RenderingContext, fragment: string) {
  const linked = gl.createProgram()!;
  for (const [type, text] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "Shader compile failed");
    gl.attachShader(linked, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(linked);
  if (!gl.getProgramParameter(linked, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(linked) ?? "Shader link failed");
  return linked;
}

export interface Pass {
  shader: string;
  uniforms: Record<string, number>;
  // Reads the effect's own input as `source` and the previous pass as `axes`.
  useAxes?: boolean;
}

// What one effect does on the graphics card. Its shaders read the previous pass as `source`, the effect's input as
// `original` and its extra picture as `auxiliary`.
export interface GpuWork {
  passes: Pass[];
  // About how many samples a pixel takes: costly passes are drawn in strips, so the computer stays responsive.
  cost?: number;
  auxiliary?: { width: number; height: number; data: Uint8ClampedArray };
}

export const needsPixels = "needs pixels";
export interface GpuEffect extends ImageEffect {
  // The work for these settings, or undefined when only the CPU can do them. `image` is null while the picture is still
  // on the graphics card: an effect whose settings depend on it answers `needsPixels` and is asked again with it.
  gpuWork?(image: ImageData | null, amount: number, values?: EffectValues, inputs?: EffectInputs): GpuWork | typeof needsPixels | undefined;
}

// An effect that runs on the graphics card where it can, and otherwise as it did.
export function onGpu(effect: ImageEffect, gpuWork: NonNullable<GpuEffect["gpuWork"]>): GpuEffect {
  return { ...effect, gpuWork, *previewSteps(image, amount, values, inputs) {
    const work = gpuWork(image, amount, values, inputs);
    if (work && work !== needsPixels && (yield* drawChain(image, [work]))) return;
    if (effect.previewSteps) yield* effect.previewSteps(image, amount, values, inputs);
    else effect.apply(image, amount, values, inputs);
  } };
}

function createDevice() {
  const gl = new OffscreenCanvas(1, 1).getContext("webgl2", { antialias: false, depth: false, stencil: false });
  if (!gl) return null;
  gl.disable(gl.DITHER);
  return { gl, programs: new Map<string, WebGLProgram>() };
}

const stripSamples = 8_000_000;
const sourceUnit = 0;
const originalUnit = 1;
const auxiliaryUnit = 2;

// Shaders this graphics card refused, so their effects run on the CPU instead of failing a whole chain each time.
const refused = new Set<string>();
export const runsOnGpu = (work: GpuWork) => work.passes.every((pass) => !refused.has(pass.shader));

let device: ReturnType<typeof createDevice> | undefined;
let busy = false;

// Runs the effects in order on `image` and yields how far it is. False, with the image as it was, when the graphics
// card can't do it.
export function* drawChain(image: ImageData, chain: GpuWork[]): Generator<number, boolean> {
  if (busy || typeof OffscreenCanvas === "undefined" || !chain.every(runsOnGpu)) return false;
  const { width, height, data } = image;
  const textures: WebGLTexture[] = [];
  let target: WebGLFramebuffer | null = null;
  busy = true;
  try {
    if (device === undefined || device?.gl.isContextLost()) device = createDevice();
    if (!device) return false;
    const { gl, programs } = device;
    if (Math.max(width, height) > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return false;
    const texture = (w: number, h: number, bytes: Uint8ClampedArray | null) => {
      const t = gl.createTexture()!;
      textures.push(t);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      return t;
    };
    const bind = (unit: number, t: WebGLTexture) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t);
    };
    const linkedProgram = (shader: string) => {
      let linked = programs.get(shader);
      if (linked) return linked;
      try {
        programs.set(shader, linked = program(gl, shader));
      } catch (error) {
        if (!gl.isContextLost()) {
          refused.add(shader);
          console.warn("The graphics card refused an image effect's shader; it runs on the CPU.", error);
        }
        throw error;
      }
      return linked;
    };

    target = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.viewport(0, 0, width, height);
    gl.enable(gl.SCISSOR_TEST);
    let input = texture(width, height, data);
    const free: WebGLTexture[] = [];
    const total = chain.reduce((sum, work) => sum + work.passes.length, 0);
    const pixel = new Uint8Array(4);
    let done = 0;
    for (const { passes, cost = 1, auxiliary } of chain) {
      const extra = auxiliary && texture(auxiliary.width, auxiliary.height, auxiliary.data);
      const strip = Math.min(height, Math.max(1, Math.floor(stripSamples / (width * cost))));
      let previous = input;
      for (const pass of passes) {
        const output = free.pop() ?? texture(width, height, null);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, output, 0);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return false;
        const linked = linkedProgram(pass.shader);
        gl.useProgram(linked);
        bind(sourceUnit, pass.useAxes ? input : previous);
        bind(originalUnit, pass.useAxes ? previous : input);
        bind(auxiliaryUnit, extra ?? input);
        gl.uniform1i(gl.getUniformLocation(linked, "source"), sourceUnit);
        gl.uniform1i(gl.getUniformLocation(linked, pass.useAxes ? "axes" : "original"), originalUnit);
        gl.uniform1i(gl.getUniformLocation(linked, "auxiliary"), auxiliaryUnit);
        for (const [key, value] of Object.entries(pass.uniforms)) gl.uniform1f(gl.getUniformLocation(linked, key), value);
        for (let y = 0; y < height; y += strip) {
          const h = Math.min(strip, height - y);
          gl.scissor(0, y, width, h);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          if (y + h >= height) break;
          // Reading a pixel waits for the strip, so strips don't pile up on the graphics card.
          gl.readPixels(0, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          if (gl.isContextLost()) return false;
          yield (done + (y + h) / height) / total;
        }
        if (previous !== input) free.push(previous);
        previous = output;
        done++;
        if (done < total && done % 4 === 0) {
          gl.flush();
          yield done / total;
        }
      }
      if (previous !== input) free.push(input);
      input = previous;
    }
    const output = new Uint8Array(data.length);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, output);
    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) return false;
    data.set(output);
    return true;
  } catch {
    if (!device) device = null;
    return false;
  } finally {
    for (const t of textures) device?.gl.deleteTexture(t);
    device?.gl.deleteFramebuffer(target);
    busy = false;
  }
}
