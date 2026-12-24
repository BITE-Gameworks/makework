// How the AI Node runs llama.cpp and stable-diffusion.cpp (docs/ai.md, Docker): as programs on this computer, or in
// containers (docker.ts). Either way a started server is a `Launched`, reached over HTTP.
import { execFile, spawn } from "node:child_process";

export type RuntimeKind = "local" | "docker";

// A started server: where it answers, what it prints, and its end.
export interface Launched {
  // Its process on this computer, where known: graphics memory is told by it.
  pid: number | null;
  host: string;
  port: number;
  onOutput(listener: (text: string) => void): void;
  onExit(listener: (code: number | null, error?: string) => void): void;
  // Stops it; resolves once it's gone.
  stop(): Promise<void>;
}

// A program on this computer, listening on `port` on localhost.
export function launchProcess(binary: string, args: string[], port: number, options: { cwd?: string; env?: Record<string, string> } = {}): Launched {
  const child = spawn(binary, args, {
    cwd: options.cwd, env: options.env ? { ...process.env, ...options.env } : undefined, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  const exited = new Promise<void>((done) => child.once("close", () => done()));
  return {
    pid: child.pid ?? null,
    host: "127.0.0.1",
    port,
    onOutput: (listener) => {
      child.stdout?.on("data", (chunk: Buffer) => listener(String(chunk)));
      child.stderr?.on("data", (chunk: Buffer) => listener(String(chunk)));
    },
    onExit: (listener) => {
      child.on("error", (e) => listener(null, e.message));
      child.on("exit", (code, signal) => listener(code, signal === "SIGILL" ? "This build needs instructions this computer's processor doesn't have." : undefined));
    },
    stop: () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      return child.pid === undefined ? Promise.resolve() : exited;
    },
  };
}

// Runs a program to its end and gives what it printed (both streams), even when it fails.
export function runToEnd(binary: string, args: string[], timeoutMs = 60_000): Promise<string> {
  return new Promise((resolve) => {
    execFile(binary, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (_error, stdout, stderr) => resolve(`${stdout}\n${stderr}`));
  });
}
