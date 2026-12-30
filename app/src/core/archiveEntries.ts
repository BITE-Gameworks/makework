// The channel and category exporters write standard ZIP entries with data descriptors. A stored file can
// itself be a ZIP, so its end must come from the central directory, never a signature in its data.
const endSize = 22;
const directoryHeader = 46;
const localHeader = 30;
const maxComment = 65535;

export async function* archiveEntries(file: Blob) {
  const invalid = () => new Error("The .zip could not be read.");
  const tail = new DataView(await file.slice(-endSize - maxComment).arrayBuffer());
  let end = tail.byteLength - endSize;
  while (end >= 0 && (tail.getUint32(end, true) !== 0x06054b50 || end + endSize + tail.getUint16(end + 20, true) !== tail.byteLength)) end--;
  if (end < 0) throw invalid();
  const count = tail.getUint16(end + 10, true);
  const offset = tail.getUint32(end + 16, true);
  const size = tail.getUint32(end + 12, true);
  if (offset + size !== file.size - tail.byteLength + end) throw invalid();
  const directory = new DataView(await file.slice(offset, offset + size).arrayBuffer());
  const decoder = new TextDecoder();
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (at + directoryHeader > size || directory.getUint32(at, true) !== 0x02014b50) throw invalid();
    const method = directory.getUint16(at + 10, true);
    const length = directory.getUint32(at + 20, true);
    const nameLength = directory.getUint16(at + 28, true);
    const local = directory.getUint32(at + 42, true);
    const nameAt = at + directoryHeader;
    at = nameAt + nameLength + directory.getUint16(at + 30, true) + directory.getUint16(at + 32, true);
    if (at > size || local + localHeader > offset) throw invalid();
    const name = decoder.decode(new Uint8Array(directory.buffer, nameAt, nameLength));
    const header = new DataView(await file.slice(local, local + localHeader).arrayBuffer());
    if (header.getUint32(0, true) !== 0x04034b50 || header.getUint16(8, true) !== method) throw invalid();
    const start = local + localHeader + header.getUint16(26, true) + header.getUint16(28, true);
    if (start + length > offset || (method !== 0 && method !== 8)) throw invalid();
    const data = file.slice(start, start + length);
    const stream = () => method === 0 ? data.stream() : data.stream().pipeThrough(new DecompressionStream("deflate-raw"));
    yield { name, stream, blob: async () => method === 0 ? data : new Response(stream()).blob() };
  }
}
