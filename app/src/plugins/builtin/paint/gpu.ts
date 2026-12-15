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
    gl.attachShader(linked, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(linked);
  if (!gl.getProgramParameter(linked, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(linked) ?? "Shader link failed");
  return linked;
}

export interface Pass {
  auxiliary?: { width: number; height: number; data: Uint8ClampedArray };
  shader: string;
  uniforms: Record<string, number>;
  useAxes?: boolean;
}

function createDevice() {
  const gl = new OffscreenCanvas(1, 1).getContext("webgl2", { antialias: false, depth: false, stencil: false });
  if (!gl) return null;
  gl.disable(gl.DITHER);
  return { gl, programs: new Map<string, WebGLProgram>() };
}

let device: ReturnType<typeof createDevice> | undefined;
let busy = false;

export function* drawPasses(image: ImageData, passes: Pass[], cost = 1): Generator<number, boolean> {
  if (busy || typeof OffscreenCanvas === "undefined") return false;
  const { width, height, data } = image;
  const textures: WebGLTexture[] = [];
  let target: WebGLFramebuffer | null = null;
  busy = true;
  try {
    if (device === undefined || device?.gl.isContextLost()) device = createDevice();
    if (!device) return false;
    const { gl, programs } = device;
    if (Math.max(width, height) > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return false;
    const rows = Math.min(height, Math.max(1, Math.floor(8000000 / (width * cost))));
    const texture = (unit: number, h: number, bytes: Uint8ClampedArray | null, w = width) => {
      const t = gl.createTexture()!;
      textures.push(t);
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      return t;
    };
    target = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    texture(0, height, data);
    const auxiliary = passes[0]?.auxiliary;
    if (auxiliary) texture(3, auxiliary.height, auxiliary.data, auxiliary.width);
    const targets: WebGLTexture[] = [];
    const output = new Uint8Array(data.length);
    for (const [i, pass] of passes.entries()) {
      const last = i === passes.length - 1;
      const batch = last ? rows : height;
      const slot = i % 2;
      const t = targets[slot] ??= texture(slot + 1, batch, null);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return false;
      let linked = programs.get(pass.shader);
      if (!linked) programs.set(pass.shader, linked = program(gl, pass.shader));
      gl.useProgram(linked);
      gl.uniform1i(gl.getUniformLocation(linked, "source"), pass.useAxes || !i ? 0 : 2 - slot);
      gl.uniform1i(gl.getUniformLocation(linked, "auxiliary"), auxiliary ? 3 : 0);
      gl.uniform1i(gl.getUniformLocation(linked, "original"), 0);
      if (pass.useAxes) gl.uniform1i(gl.getUniformLocation(linked, "axes"), 1);
      for (const [key, value] of Object.entries(pass.uniforms)) gl.uniform1f(gl.getUniformLocation(linked, key), value);
      const offset = gl.getUniformLocation(linked, "rowOffset");
      for (let y = 0; y < height; y += batch) {
        const h = Math.min(batch, height - y);
        if (offset) gl.uniform1i(offset, y);
        gl.viewport(0, 0, width, h);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        if (last) gl.readPixels(0, 0, width, h, gl.RGBA, gl.UNSIGNED_BYTE, output, y * width * 4);
        if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) return false;
        if (last && y + h < height) yield (i + (y + h) / height) / passes.length;
      }
      if (!last && passes.length > 3 && i % 4 === 0) {
        gl.flush();
        yield (i + 1) / passes.length;
      }
    }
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
