// A page of a saved site as a normal page of the channel, with its pictures as the channel's content.
import { mimeOfName } from "../../../core/fileNames";
import type { ChannelContext } from "../../types";
import type { SiteArchive, SitePage } from "./clone/archive";
import { addPage } from "./data";
import { withImages } from "./transfer";

export async function copySitePage(ctx: Pick<ChannelContext, "api" | "channel" | "files">, me: number | null, archive: SiteArchive, page: SitePage): Promise<number> {
  const file = `${page.file}.md`;
  const text = archive.text(file) ?? "";
  const names = [...text.matchAll(/\]\((?:\.\.\/)*(assets\/[^)\s]+)\)/g)].map((m) => m[1]);
  const pictures = new Map([...archive.files(names)].map(([name, bytes]) =>
    [name.toLowerCase(), new File([bytes as BlobPart], name.split("/").at(-1)!, { type: mimeOfName(name) })]));
  const body = await withImages(text, file.split("/"), pictures, async (picture) => (await ctx.files!.store(picture)).url);
  return addPage(ctx.api, me, ctx.channel.id, null, page.title.slice(0, 200).trim() || "Untitled", `${body}\n\nCopied from ${page.url}\n`);
}
