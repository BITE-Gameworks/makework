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

export function findPictures(source: PictureSource, query: string, page: number) {
  return searchPictures(signer(), source, query, page);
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
