// Registers the built-in plugins at start. The full list is a chunk of its own, which lightweight mode never fetches.
import { lightMode } from "../../core/lightMode";

let registering: Promise<void> | undefined;

let registeringAll: Promise<void> | undefined;

export function registerBuiltInPlugins(): Promise<void> {
  return registering ??= lightMode() ? import("./light").then(({ registerLight }) => registerLight()) : registerEveryBuiltIn();
}

// Also what lightweight mode leaves out, for making channels of those types (the Explore workspace, an import).
export function registerEveryBuiltIn(): Promise<void> {
  return registeringAll ??= import("./all").then(({ registerAll }) => registerAll());
}
