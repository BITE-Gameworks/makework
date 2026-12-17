// What kind of media a file is, by its extension, and its MIME type.
export type Media = "image" | "audio" | "video";
const mediaTypes: Record<string, { kind: Media; mime: string }> = {
  svg: { kind: "image", mime: "image/svg+xml" }, png: { kind: "image", mime: "image/png" }, jpg: { kind: "image", mime: "image/jpeg" },
  jpeg: { kind: "image", mime: "image/jpeg" }, gif: { kind: "image", mime: "image/gif" }, webp: { kind: "image", mime: "image/webp" },
  bmp: { kind: "image", mime: "image/bmp" }, ico: { kind: "image", mime: "image/x-icon" }, avif: { kind: "image", mime: "image/avif" },
  mp3: { kind: "audio", mime: "audio/mpeg" }, ogg: { kind: "audio", mime: "audio/ogg" }, oga: { kind: "audio", mime: "audio/ogg" },
  wav: { kind: "audio", mime: "audio/wav" }, flac: { kind: "audio", mime: "audio/flac" }, m4a: { kind: "audio", mime: "audio/mp4" },
  opus: { kind: "audio", mime: "audio/opus" }, aac: { kind: "audio", mime: "audio/aac" },
  mp4: { kind: "video", mime: "video/mp4" }, webm: { kind: "video", mime: "video/webm" }, mov: { kind: "video", mime: "video/quicktime" },
  mkv: { kind: "video", mime: "video/x-matroska" }, ogv: { kind: "video", mime: "video/ogg" }, m4v: { kind: "video", mime: "video/mp4" },
};
export const mediaType = (name: string) => mediaTypes[name.split(".").pop()?.toLowerCase() ?? ""] ?? null;
