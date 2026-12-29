// Web addresses as Sear shows them in its results.
import { readableAddress } from "../../../core/addresses";
import { hostName } from "../../../core/text";

// Where a result is found: its site and the folders on the way to it.
export function placeOf(address: string): string {
  const site = hostName(address);
  return site ? [site, ...new URL(address).pathname.split("/").filter(Boolean).map(readableAddress)].join(" › ") : address;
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
