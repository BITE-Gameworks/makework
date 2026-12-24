export function loudness(samples: Float32Array, rate: number, perSecond = 100): Float32Array {
  const block = rate / perSecond;
  const result = new Float32Array(Math.ceil(samples.length / block));
  let start = 0;
  for (let i = 0; i < result.length; i++) {
    const end = Math.min(samples.length, Math.round((i + 1) * block));
    let energy = 0;
    for (let j = start; j < end; j++) energy += samples[j]! ** 2;
    result[i] = Math.sqrt(energy / Math.max(1, end - start));
    start = end;
  }
  return result;
}

function fft(real: Float64Array, imag: Float64Array, inverse = false) {
  const n = real.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const r = real[i]!, t = imag[i]!;
      real[i] = real[j]!;
      imag[i] = imag[j]!;
      real[j] = r;
      imag[j] = t;
    }
  }
  for (let span = 2; span <= n; span *= 2) {
    const angle = (inverse ? 2 : -2) * Math.PI / span;
    const c = Math.cos(angle), s = Math.sin(angle);
    for (let base = 0; base < n; base += span) {
      let x = 1, y = 0;
      for (let i = base; i < base + span / 2; i++) {
        const j = i + span / 2;
        const r = real[j]! * x - imag[j]! * y, t = real[j]! * y + imag[j]! * x;
        real[j] = real[i]! - r;
        imag[j] = imag[i]! - t;
        real[i] = real[i]! + r;
        imag[i] = imag[i]! + t;
        const next = x * c - y * s;
        y = x * s + y * c;
        x = next;
      }
    }
  }
}

function spectrum(input: Float32Array, n: number) {
  const real = new Float64Array(n), imag = new Float64Array(n);
  let mean = 0, energy = 0;
  for (let i = 0; i < input.length; i++) mean += input[i]!;
  mean /= input.length;
  for (let i = 0; i < input.length; i++) {
    const value = input[i]! - mean;
    real[i] = value;
    energy += value * value;
  }
  fft(real, imag);
  return { real, imag, energy };
}

function correlate(a: Float32Array, b: Float32Array, reach: number) {
  const n = 2 ** Math.ceil(Math.log2(a.length + b.length));
  const left = spectrum(a, n), right = spectrum(b, n);
  const { real, imag } = left;
  for (let i = 0; i < n; i++) {
    const x = real[i]!, y = imag[i]!;
    real[i] = x * right.real[i]! + y * right.imag[i]!;
    imag[i] = y * right.real[i]! - x * right.imag[i]!;
  }
  fft(real, imag, true);
  let lag = 0, best = 0;
  for (let i = Math.max(1 - b.length, -reach); i <= Math.min(a.length - 1, reach); i++) {
    const value = real[i < 0 ? n + i : i]!;
    if (value > best) {
      lag = i;
      best = value;
    }
  }
  const norm = n * Math.sqrt(left.energy * right.energy);
  return { lag, score: norm ? Math.min(1, best / norm) : 0 };
}

export function soundOffset(a: Float32Array, b: Float32Array, rate: number): { seconds: number; confidence: number } {
  if (!a.length || !b.length || rate <= 0) return { seconds: 0, confidence: 0 };
  const first = loudness(a, rate), second = loudness(b, rate);
  const coarse = correlate(first, second, Infinity);
  const offset = Math.round(coarse.lag * rate / 100);
  const startA = Math.max(0, offset), startB = Math.max(0, -offset);
  const overlap = Math.min(a.length - startA, b.length - startB);
  const length = Math.min(overlap, Math.round(rate), 65536);
  if (length < 2) return { seconds: offset / rate, confidence: 0 };

  let strongest = 0, center = 0;
  for (let i = Math.max(0, coarse.lag); i < Math.min(first.length, second.length + coarse.lag); i++) {
    const strength = first[i]! * second[i - coarse.lag]!;
    if (strength > strongest) {
      strongest = strength;
      center = Math.round(i * rate / 100) - startA;
    }
  }
  const start = Math.max(0, Math.min(overlap - length, center - Math.floor(length / 2)));
  const fine = correlate(a.subarray(startA + start, startA + start + length),
    b.subarray(startB + start, startB + start + length), Math.ceil(rate * 0.03));
  const adjustment = fine.score > 0.1 ? fine.lag : 0;
  return { seconds: (offset + adjustment) / rate, confidence: Math.sqrt(coarse.score * fine.score) };
}
