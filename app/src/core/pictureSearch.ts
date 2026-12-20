// GIFs and photos found on the web through the user server (KLIPY and Unsplash), for message boxes and channel views.
import { createResource } from "solid-js";
import { account, accountKey } from "./account";
import { pictureUsed, searchPictures, suggestPictureTerms, serverFeatures, userServer, type FoundPicture, type PictureSource } from "./userServer";

export type { FoundPicture, PictureSource };

const [offered] = createResource(userServer, () => serverFeatures().then((f) => f.media).catch(() => ({ gifs: false, photos: false })));

// Reactive: false until the user server says the source is on, and while signed out.
export function pictureSearchOn(source: PictureSource): boolean {
  return !!account() && !!offered()?.[source];
}

function signer() {
  const current = account();
  if (!current) throw new Error("Sign in to MakeWork to search pictures.");
  return { id: current.id, key: accountKey() };
}

// Photos found lately by id, so agents can name one from their search when adding it.
const foundPhotos = new Map<string, FoundPicture>();
const keptPhotos = 500;

export async function findPictures(source: PictureSource, query: string, page: number) {
  const found = await searchPictures(signer(), source, query, page);
  if (source === "photos") for (const picture of found.results) {
    foundPhotos.delete(picture.id);
    foundPhotos.set(picture.id, picture);
    if (foundPhotos.size > keptPhotos) foundPhotos.delete(foundPhotos.keys().next().value!);
  }
  return found;
}

export function foundPhoto(id: string): FoundPicture | null {
  return foundPhotos.get(id.trim()) ?? null;
}

// A layer or file name for a picked photo, in Unsplash's credit wording, then what it shows.
export function photoName(picture: FoundPicture): string {
  const credit = picture.credit ? `Photo by ${picture.credit.name} on ${picture.credit.site}` : "Photo";
  const title = picture.title.trim().slice(0, 40);
  return title ? `${credit}: ${title}` : credit;
}

export async function suggestGifTerms(query: string, kind: "complete" | "related"): Promise<string[]> {
  return (await suggestPictureTerms(signer(), query, kind)).terms;
}

// The picture as a file, ready to attach or place; tells the source it was used.
export async function fetchPicture(source: PictureSource, picture: FoundPicture): Promise<File> {
  const response = await fetch(picture.full.url);
  if (!response.ok) throw new Error("The picture couldn't be downloaded. Try another one.");
  const blob = await response.blob();
  if (picture.track) void pictureUsed(signer(), source, picture.track).catch(() => undefined);
  const extension = blob.type.split("/")[1]?.replace("jpeg", "jpg") || (source === "gifs" ? "gif" : "jpg");
  const name = (picture.title.trim().slice(0, 60).replace(/[\\/:*?"<>|]+/g, "-") || picture.id) + "." + extension;
  return new File([blob], name, { type: blob.type });
}
