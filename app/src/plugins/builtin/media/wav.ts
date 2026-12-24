export type WavFormat = 16 | 24 | 32;

export function encodeWav(audio: Pick<AudioBuffer, "sampleRate" | "numberOfChannels" | "length" | "getChannelData">, bits: WavFormat = 16) {
  const { sampleRate, numberOfChannels, length } = audio;
  const bytes = bits / 8;
  const stride = numberOfChannels * bytes;
  const size = length * stride;
  const data = new DataView(new ArrayBuffer(44 + size));
  const tag = (offset: number, text: string) => { for (let i = 0; i < text.length; i++) data.setUint8(offset + i, text.charCodeAt(i)); };
  tag(0, "RIFF");
  data.setUint32(4, 36 + size, true);
  tag(8, "WAVEfmt ");
  data.setUint32(16, 16, true);
  data.setUint16(20, bits === 32 ? 3 : 1, true);
  data.setUint16(22, numberOfChannels, true);
  data.setUint32(24, sampleRate, true);
  data.setUint32(28, sampleRate * stride, true);
  data.setUint16(32, stride, true);
  data.setUint16(34, bits, true);
  tag(36, "data");
  data.setUint32(40, size, true);
  const channels = Array.from({ length: numberOfChannels }, (_, c) => audio.getChannelData(c));
  for (let i = 0; i < length; i++) {
    for (let c = 0; c < numberOfChannels; c++) {
      const x = Math.max(-1, Math.min(1, channels[c]![i] ?? 0));
      const at = 44 + i * stride + c * bytes;
      if (bits === 32) data.setFloat32(at, x, true);
      else if (bits === 16) data.setInt16(at, Math.round(x * 32767), true);
      else {
        const v = Math.round(x * 8388607);
        data.setUint8(at, v & 255);
        data.setUint8(at + 1, (v >> 8) & 255);
        data.setUint8(at + 2, (v >> 16) & 255);
      }
    }
  }
  return new Blob([data], { type: "audio/wav" });
}
