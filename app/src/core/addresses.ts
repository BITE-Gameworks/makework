// Web addresses as views show them: the site's name first, and the rest in readable letters.
import { hostName } from "./text";

// Percent-encoded letters as themselves. Those that can't be seen, or that reorder the text around them, stay encoded.
export const readableAddress = (text: string) => text.replace(/(?:%[\da-f]{2})+/gi, (encoded) => {
  try {
    const plain = decodeURI(encoded);
    return /[^\S ]|\p{C}/u.test(plain) ? encoded : plain;
  } catch {
    return encoded;
  }
});

// Whether an address leads to the web. One that members stored could be anything, also a script.
export const isWebAddress = (address: string) => /^https?:\/\//i.test(address);

// An address in two parts, so the site can stand out.
export function addressParts(address: string): { site: string; rest: string } {
  const site = hostName(address);
  if (!site) return { site: address, rest: "" };
  const { port, pathname, search, hash } = new URL(address);
  const rest = readableAddress(pathname + search + hash);
  return { site: port ? `${site}:${port}` : site, rest: rest === "/" ? "" : rest };
}
