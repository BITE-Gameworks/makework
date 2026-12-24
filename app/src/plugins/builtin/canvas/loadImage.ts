// Reading pictures into the page: from an address, or from a file.
import { makeCanvas } from "./makeCanvas";

export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The picture could not be read."));
    image.src = url;
  });
}

export async function readPicture(file: File): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    const image = await loadImage(url);
    const canvas = makeCanvas(image.naturalWidth, image.naturalHeight);
    canvas.getContext("2d")!.drawImage(image, 0, 0);
    return canvas;
  } catch (e) {
    throw new Error(`${file.name} could not be read as a picture.`, { cause: e });
  } finally {
    URL.revokeObjectURL(url);
  }
}
