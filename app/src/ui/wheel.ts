// The wheel's movement in pixels, as some mice report it in lines.
export const wheelPixels = (e: WheelEvent, delta: number) => (e.deltaMode === 1 ? delta * 33 : delta);

// What Ctrl + wheel multiplies a canvas's zoom by: smooth on a touchpad, at most a step a mouse notch.
export const wheelZoom = (e: WheelEvent) => Math.exp(-Math.max(-0.2, Math.min(0.2, wheelPixels(e, e.deltaY) * 0.01)));
