export { default as videoPlugin } from "./package";

export async function videoPackage(): Promise<Uint8Array> {
  const { default: url } = await import("virtual:mwp/video");
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}
