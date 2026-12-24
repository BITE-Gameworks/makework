// Sound as a small Opus file.
export async function encodeOpus(sound: AudioBuffer): Promise<Blob> {
  const { AudioBufferSource, BufferTarget, Output, Quality, WebMOutputFormat } = await import("mediabunny");
  const target = new BufferTarget();
  const output = new Output({ format: new WebMOutputFormat(), target });
  const source = new AudioBufferSource({ codec: "opus", quality: new Quality({ bitrate: 192_000 }) });
  output.addAudioTrack(source);
  await output.start();
  await source.add(sound);
  source.close();
  await output.finalize();
  return new Blob([target.buffer!], { type: "audio/webm" });
}
