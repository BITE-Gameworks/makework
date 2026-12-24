import type { Server } from "node:net";

export function publicProxy(onRefused?: (host: string) => void): Server;
