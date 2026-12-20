// Photos from Unsplash for a channel's view (ChannelContext.pictures): the search, a fit choice the view applies, and
// the credit Unsplash asks for. Picking one hands the view the photo as a file.
import { Show, createSignal, type JSX } from "solid-js";
import type { ChannelContext } from "../plugins/types";
import type { FoundPicture } from "../core/userServer";
import { readJson, writeJson } from "../core/storage";
import PictureSearch from "./PictureSearch";
import Select from "./Select";
import { photoFits, type PhotoFit } from "./photoFit";

export default function PhotoSearch(props: {
  pictures: NonNullable<ChannelContext["pictures"]>;
  onPick(file: File, picture: FoundPicture, fit: PhotoFit): Promise<void>;
  // Shows the fit choice; `fitKey` keeps it on this device.
  fitKey?: string;
  // More choices above the search (where the photo goes), as `PhotoOption` rows.
  options?: JSX.Element;
  disabled?: boolean;
  focus?: boolean;
  fail(e: unknown): void;
}) {
  const [fit, setFit] = createSignal<PhotoFit>(props.fitKey ? readJson<PhotoFit>(props.fitKey, "contain") : "contain");
  const [busy, setBusy] = createSignal(false);
  const pick = async (picture: FoundPicture) => {
    setBusy(true);
    try {
      await props.onPick(await props.pictures.fetch("photos", picture), picture, fit());
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="mw-photo-search">
      {props.options}
      <Show when={props.fitKey}>
        <PhotoOption label="Fit">
          <Select class="mw-photo-option-value" label="Fit" value={fit()} options={photoFits} onChange={(v) => {
            setFit(v);
            writeJson(props.fitKey!, v);
          }} />
        </PhotoOption>
      </Show>
      <PictureSearch placeholder="Search Unsplash" focus={props.focus} disabled={props.disabled || busy()}
        search={(q, page) => props.pictures.search("photos", q, page)} onPick={(p) => void pick(p).catch(props.fail)} fail={props.fail} />
      <p class="mw-picture-hint">Photos are from <a href="https://unsplash.com/?utm_source=makework&utm_medium=referral" target="_blank" rel="noreferrer">Unsplash</a>: free to use, credit the photographer where you can.</p>
    </div>
  );
}

// A labelled choice above the search; give its control the class `mw-photo-option-value` to fill the row.
export function PhotoOption(props: { label: string; children: JSX.Element }) {
  return <div class="mw-photo-option"><span>{props.label}</span>{props.children}</div>;
}

// A layer or file name for a picked photo, in Unsplash's credit wording, then what it shows.
export function photoName(picture: FoundPicture): string {
  const credit = picture.credit ? `Photo by ${picture.credit.name} on ${picture.credit.site}` : "Photo";
  const title = picture.title.trim().slice(0, 40);
  return title ? `${credit}: ${title}` : credit;
}
