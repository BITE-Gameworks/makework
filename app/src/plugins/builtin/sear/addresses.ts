// Web addresses as Sear shows them: the site's name first, and the rest in readable letters.
import { hostName } from "../../../core/text";

// Percent-encoded letters as themselves. Those that can't be seen, or that reorder the text around them, stay encoded.
const readable = (text: string) => text.replace(/(?:%[\da-f]{2})+/gi, (encoded) => {
  try {
    const plain = decodeURI(encoded);
    return /[^\S ]|\p{C}/u.test(plain) ? encoded : plain;
  } catch {
    return encoded;
  }
});

// An address in two parts, so the site can stand out.
export function addressParts(address: string): { site: string; rest: string } {
  const site = hostName(address);
  if (!site) return { site: address, rest: "" };
  const { port, pathname, search, hash } = new URL(address);
  const rest = readable(pathname + search + hash);
  return { site: port ? `${site}:${port}` : site, rest: rest === "/" ? "" : rest };
}

// Where a result is found: its site and the folders on the way to it.
export function placeOf(address: string): string {
  const site = hostName(address);
  return site ? [site, ...new URL(address).pathname.split("/").filter(Boolean).map(readable)].join(" › ") : address;
}

// Parts of a country's domains that name no site: bbc.co.uk.
const shared = /^(co|com|org|net|ac|gov|edu)$/;

// The first letter of a site's own name: W for en.wikipedia.org. "" when the name isn't in the letters it is read in.
export function letterOf(address: string): string {
  const parts = hostName(address).split(".");
  const country = parts.length > 2 && parts.at(-1)!.length === 2 && shared.test(parts.at(-2)!);
  const name = parts.at(country ? -3 : -2) ?? parts[0];
  return name.startsWith("xn--") ? "" : name.charAt(0).toUpperCase();
}
