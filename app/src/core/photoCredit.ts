import type { Credit } from "./credits";
import type { FoundPicture } from "./userServer";
// A layer or file name for a picked photo, in Unsplash's credit wording, then what it shows.
export function photoName(picture: FoundPicture): string {
  const credit = picture.credit ? `Photo by ${picture.credit.name} on ${picture.credit.site}` : "Photo";
  const title = picture.title.trim().slice(0, 40);
  return title ? `${credit}: ${title}` : credit;
}

export function photoCredit(picture: FoundPicture): Credit {
  const { credit } = picture;
  const title = picture.title.trim() || "Photo";
  return credit ? { title, author: credit.name, license: credit.site === "Unsplash" ? "Unsplash License" : "", source: credit.link } : { title };
}
