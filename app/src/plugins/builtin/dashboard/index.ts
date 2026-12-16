export { default as dashboardPlugin } from "./package";

export async function dashboardPackage(): Promise<Uint8Array> {
  const { default: url } = await import("virtual:mwp/dashboard");
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}
