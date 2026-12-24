// Volume sliders follow perceived loudness: the gain is the slider's position cubed (about 60 dB from bottom to top),
// so the quiet end has room and 100% sits at about two thirds of a 300% slider.

export const maxVolume = 3;
export const positionSteps = 1000;

export const gainAt = (position: number, max: number) => max * Math.min(1, Math.max(0, position)) ** 3;
export const positionOf = (gain: number, max: number) => (max > 0 ? Math.min(1, Math.max(0, gain / max)) ** (1 / 3) : 0);

// "5%", "0.4%" below 10%, so the quiet end shows its steps.
export function volumeLabel(gain: number): string {
  const percent = gain * 100;
  return `${percent < 10 && percent > 0 ? Math.round(percent * 10) / 10 : Math.round(percent)}%`;
}
