// Line drawings to color in.
import { makeCanvas } from "./raster";

export const doodleSize = { w: 1024, h: 1024 };

// Paths on a 1024 by 1024 page.
export const doodles: { name: string; lines: string[] }[] = [
  { name: "Cat", lines: [
    "M300 360 L270 190 L400 285 Q512 250 624 285 L754 190 L724 360 Q770 450 740 545 Q690 660 512 665 Q334 660 284 545 Q254 450 300 360 Z",
    "M405 430 a34 44 0 1 0 0.1 0 Z", "M619 430 a34 44 0 1 0 0.1 0 Z", "M490 540 L534 540 L512 566 Z", "M512 566 Q505 605 465 600 M512 566 Q519 605 559 600",
    "M330 540 L190 515 M332 565 L185 580 M694 540 L834 515 M692 565 L839 580",
    "M370 640 Q290 760 310 900 L714 900 Q734 760 654 640", "M440 900 Q430 820 470 790 M584 900 Q594 820 554 790", "M712 880 Q860 890 850 760 Q840 690 790 710 Q800 800 710 810",
  ] },
  { name: "Rocket", lines: [
    "M512 120 Q670 270 650 560 L640 690 L384 690 L374 560 Q354 270 512 120 Z", "M425 245 Q512 285 599 245", "M512 340 a72 72 0 1 0 0.1 0 Z", "M512 368 a44 44 0 1 0 0.1 0 Z",
    "M374 540 Q250 620 250 780 L384 690 M650 540 Q774 620 774 780 L640 690", "M430 690 L420 740 L604 740 L594 690",
    "M440 740 Q420 850 512 930 Q604 850 584 740", "M480 740 Q475 810 512 850 Q549 810 544 740",
    "M180 250 L195 290 L235 295 L205 320 L215 360 L180 338 L145 360 L155 320 L125 295 L165 290 Z", "M830 380 L842 412 L875 416 L850 437 L858 470 L830 452 L802 470 L810 437 L785 416 L818 412 Z", "M850 170 a46 46 0 1 0 0.1 0 Z",
  ] },
  { name: "Whale", lines: [
    "M150 560 Q170 380 400 370 Q620 365 720 520 Q770 590 850 560 Q800 470 830 390 Q880 420 905 470 Q945 430 985 430 Q990 530 915 590 Q870 760 640 790 Q380 815 240 730 Q150 670 150 560 Z",
    "M165 600 Q300 690 470 650 Q600 620 700 690", "M300 505 a22 22 0 1 0 0.1 0 Z", "M480 640 Q520 740 620 750 Q610 670 560 625", "M240 685 L260 742 M320 700 L335 775 M400 690 L415 792",
    "M400 370 Q395 290 330 270 Q300 330 370 335 M400 370 Q405 290 470 270 Q500 330 430 335", "M90 880 Q170 840 250 880 T410 880 T570 880 T730 880 T890 880",
  ] },
];

export function drawDoodle({ lines }: (typeof doodles)[number]): HTMLCanvasElement {
  const canvas = makeCanvas(doodleSize.w, doodleSize.h);
  const c = canvas.getContext("2d")!;
  c.fillStyle = "#ffffff"; /* lint-allow: the paper */
  c.fillRect(0, 0, canvas.width, canvas.height);
  c.strokeStyle = "#1c1c24"; /* lint-allow: the ink */
  c.lineWidth = 11;
  c.lineCap = c.lineJoin = "round";
  for (const line of lines) c.stroke(new Path2D(line));
  return canvas;
}
