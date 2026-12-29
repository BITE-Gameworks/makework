// Requests to outside services for MakeWork's own plugins (core/services.ts): a page can't send them, since the services
// allow no other origins. Only public https addresses, and redirects are never followed, so a token goes nowhere else.
const requestTimeoutMs = 120_000;
// Large files get longer: at least this many bytes go up in a millisecond.
const slowestUpload = 128;
const maxAnswerBytes = 32 * 1024 * 1024;
const headersKept = ["content-type", "location", "range", "retry-after"];

export async function serviceRequest({ fetch, publicUrl }, address, init = {}) {
  const url = new URL(address);
  if (url.protocol !== "https:" || url.username || url.password || !(await publicUrl(url.href))) throw new Error("Services are reached at public https addresses.");
  const response = await fetch(url.href, {
    method: init.method ?? "GET", headers: init.headers ?? {}, body: init.body ?? undefined, redirect: "manual", credentials: "omit",
    signal: AbortSignal.timeout(requestTimeoutMs + Math.ceil((init.body?.length ?? 0) / slowestUpload)),
  });
  if (Number(response.headers.get("content-length")) > maxAnswerBytes) {
    await response.body?.cancel();
    throw new Error("The service's answer is too large.");
  }
  return {
    status: response.status,
    headers: Object.fromEntries(headersKept.flatMap((name) => response.headers.has(name) ? [[name, response.headers.get(name)]] : [])),
    body: await response.text(),
  };
}

// Where a service's sign-in page comes back to. Fixed, since some services take only the exact address registered with them.
export const servicePort = 47616;
export const servicePath = "/callback";
export const serviceRedirect = `http://127.0.0.1:${servicePort}${servicePath}`;

// Opens a service's sign-in page in the system browser and resolves with the address it came back to.
export function serviceSignIn({ loopbackOnce, openInBrowser }, address, state) {
  const url = new URL(address);
  if (url.protocol !== "https:" || !state || url.searchParams.get("state") !== state || url.searchParams.get("redirect_uri") !== serviceRedirect)
    throw new Error("That sign-in page can't be opened.");
  return loopbackOnce({
    path: servicePath, port: servicePort, timeoutMs: 5 * 60_000,
    accept: (back) => back.searchParams.get("state") === state,
    page: (back) => back.searchParams.get("code")
      ? { ok: true, title: "Account connected", message: "You can close this tab and go back to MakeWork." }
      : { ok: false, title: "Sign-in cancelled", message: "Nothing changed. Go back to MakeWork to try again." },
    open: () => openInBrowser(url.href),
  });
}
