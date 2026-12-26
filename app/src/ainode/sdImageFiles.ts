// stable-diffusion.cpp's CUDA build for Linux (docs/ai.md, Image models). It is published only as a container image, so
// its program and CUDA libraries are taken out of the image's layers. They run without a container.
import { execFile } from "node:child_process";
import { chmod, link, mkdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { registryToken, sdRepo } from "./containers";
import { download, sha256Of } from "./huggingface";
import { runToEnd } from "./runtime";

const repo = sdRepo.replace(/^ghcr\.io\//, "");
const registry = `https://ghcr.io/v2/${repo}`;
const manifestTypes = ["application/vnd.oci.image.index.v1+json", "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json", "application/vnd.docker.distribution.manifest.v2+json"].join(",");
// In the installed folder: the files each layer gave, so an update downloads only the layers that changed.
const layersFile = "layers.json";

type Layers = Record<string, string[]>;
type Progress = (text: string, done: number, total: number | null) => void;

// The image can't be used on this computer, or isn't laid out as expected. A failed download is another error.
export class UnusableImage extends Error {}

// Whether a layer's file belongs beside the program: the program's own folder, and the libraries it is linked with.
export const wantedFile = (path: string) => /^(\.\/)?sd\.cpp\/bin\/[^/]+$/.test(path)
  || /^(\.\/)?usr\/(.+\/)?lib(cudart|cublas|cublasLt|nccl|gomp)\.so\.[\d.]+$/.test(path);

// "master-0bd8aa9", as its releases name their files, from the commit the image was made of.
export function imageBuildName(labels: Record<string, string> | undefined): string {
  const commit = /^[0-9a-f]{40}$/.exec(labels?.["org.opencontainers.image.revision"] ?? "")?.[0];
  if (!commit) throw new UnusableImage("stable-diffusion.cpp's CUDA image doesn't say which build it is.");
  return `master-${commit.slice(0, 7)}`;
}

function tar(args: string[], signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("tar", args, { signal, maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => (error ? reject(new Error(`Could not unpack stable-diffusion.cpp's CUDA image: ${error.message}`)) : resolve(stdout)));
  });
}

// Puts a layer's wanted files straight into `target`, without their folders. A link's target loses its folders too.
export async function unpackLayer(archive: string, target: string, signal: AbortSignal): Promise<string[]> {
  const paths = (await tar(["-tzf", archive], signal)).split("\n").filter(wantedFile);
  if (paths.length) await tar(["-xzf", archive, "-C", target, "--no-same-owner", "--transform", "s|.*/||", "--", ...paths], signal);
  return [...new Set(paths.map((p) => basename(p)))];
}

async function registryJson(path: string, signal: AbortSignal): Promise<any> {
  const response = await fetch(`${registry}/${path}`, {
    headers: { Authorization: `Bearer ${await registryToken(repo)}`, Accept: manifestTypes }, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  });
  if (!response.ok) throw new Error(`The image registry answered ${response.status} for stable-diffusion.cpp.`);
  return response.json();
}

async function imageOf(tag: string, signal: AbortSignal): Promise<{ build: string; layers: { digest: string; size: number }[] }> {
  const index = await registryJson(`manifests/${tag}`, signal);
  const own = index.manifests?.find((m: any) => m.platform?.os === "linux" && m.platform?.architecture === "amd64");
  if (index.manifests && !own) throw new UnusableImage("stable-diffusion.cpp has no CUDA image for this computer.");
  const manifest = own ? await registryJson(`manifests/${own.digest}`, signal) : index;
  const config = await registryJson(`blobs/${manifest.config.digest}`, signal);
  return { build: imageBuildName(config.config?.Labels), layers: manifest.layers };
}

const layersIn = async (folder: string): Promise<Layers> => JSON.parse(await readFile(join(folder, layersFile), "utf8").catch(() => "{}")) as Layers;

// `current`: the server installed now, whose unchanged layers are used again.
export async function installSdImage(dir: string, backend: string, program: string, current: string | null, onProgress: Progress,
  signal: AbortSignal): Promise<{ build: string; server: string }> {
  const { build, layers } = await imageOf("master-cuda", signal);
  const target = join(dir, "sd.cpp", `${build}-${backend}`);
  const server = join(target, program);
  if (current === server && await stat(server).catch(() => null)) return { build, server };

  const folder = `${target}.new`;
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
  try {
    const had = current ? await layersIn(dirname(current)) : {};
    const got: Layers = {};
    const missing = layers.filter((l) => !had[l.digest]);
    const total = missing.reduce((sum, l) => sum + l.size, 0);
    let before = 0;
    for (const { digest, size } of layers) {
      if (had[digest]) {
        for (const file of had[digest]) {
          await unlink(join(folder, file)).catch(() => {});
          await link(join(dirname(current!), file), join(folder, file));
        }
        got[digest] = had[digest];
        continue;
      }
      const archive = join(dir, "sd.cpp", `${digest.replace("sha256:", "")}.tar.gz`);
      await download(`${registry}/blobs/${digest}`, archive, (done) => onProgress("stable-diffusion.cpp with CUDA", before + done, total), signal,
        await registryToken(repo), "The image registry refused the download.");
      onProgress("Unpacking stable-diffusion.cpp with CUDA", 0, null);
      if (`sha256:${await sha256Of(archive)}` !== digest) {
        await rm(archive, { force: true });
        throw new Error("The download of stable-diffusion.cpp was damaged. Try again.");
      }
      got[digest] = await unpackLayer(archive, folder, signal);
      await rm(archive, { force: true });
      before += size;
    }
    const placed = join(folder, program);
    if (!(await stat(placed).catch(() => null))?.isFile()) throw new UnusableImage(`stable-diffusion.cpp's CUDA image has no ${program}.`);
    await chmod(placed, 0o755);
    const devices = await runToEnd(placed, ["--list-devices"]);
    if (!/^CUDA\d+\s/m.test(devices)) throw new UnusableImage(`stable-diffusion.cpp's CUDA build doesn't work here: ${devices.trim().split("\n").pop()}`);
    await writeFile(join(folder, layersFile), JSON.stringify(got));
    await rm(target, { recursive: true, force: true });
    await rename(folder, target);
    return { build, server };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
