export interface ServiceAnswer { status: number; headers: Record<string, string>; body: string }
export function serviceRequest(
  via: { fetch: (url: string, init: RequestInit) => Promise<Response>; publicUrl: (url: string) => Promise<unknown> },
  address: string, init?: { method?: string; headers?: Record<string, string>; body?: string | Uint8Array<ArrayBuffer> },
): Promise<ServiceAnswer>;
export const servicePort: number;
export const servicePath: string;
export const serviceRedirect: string;
export function serviceSignIn(
  via: { loopbackOnce: typeof import("./loopback.js").loopbackOnce; openInBrowser: (url: string) => void },
  address: string, state: string,
): { promise: Promise<URL>; cancel: () => void };
