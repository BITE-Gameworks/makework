// The ESRGAN upscalers the AI Node offers (docs/ai.md, Image models), downloaded from their makers' releases on first
// use into <data>/images/upscale_models. sd.cpp reads these .pth files with its own reader, which runs no code.
export interface Upscaler { id: string; label: string; file: string; url: string; sha256: string; size: number; scale: number }

export const upscalers: Upscaler[] = [
  {
    id: "upscale-photo", label: "Photos and paintings (Real-ESRGAN x4)", file: "RealESRGAN_x4plus.pth", scale: 4, size: 67_040_989,
    url: "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth",
    sha256: "4fa0d38905f75ac06eb49a7951b426670021be3018265fd191d2125df9d682f1",
  },
  {
    id: "upscale-anime", label: "Drawings and anime (Real-ESRGAN x4 anime)", file: "RealESRGAN_x4plus_anime_6B.pth", scale: 4, size: 17_938_799,
    url: "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.2.4/RealESRGAN_x4plus_anime_6B.pth",
    sha256: "f872d837d3c90ed2e05227bed711af5671a6fd1c9f7d7e91c911a61f155e99da",
  },
];
