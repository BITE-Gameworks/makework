// PDF files, read by pdf.js in a worker. Everything it needs comes with the app: it works offline and nothing in a file is run.
import { AnnotationMode, getDocument, PDFWorker, TextLayer, type PDFDocumentProxy, type PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import PdfWorker from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker";

export { AnnotationMode, TextLayer, type PDFDocumentProxy, type PDFPageProxy };

// Character maps (Chinese, Japanese and Korean text), fonts for files that name one without bringing it, and decoders.
const parts: Record<string, string> = {
  ...import.meta.glob<string>("/node_modules/pdfjs-dist/cmaps/*.bcmap", { eager: true, query: "?url&no-inline", import: "default" }),
  ...import.meta.glob<string>("/node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}", { eager: true, query: "?url&no-inline", import: "default" }),
  ...import.meta.glob<string>("/node_modules/pdfjs-dist/wasm/{jbig2,openjpeg,qcms_bg}.wasm", { eager: true, query: "?url&no-inline", import: "default" }),
};
const urls = new Map(Object.entries(parts).map(([path, url]) => [path.slice(path.lastIndexOf("/") + 1), url]));

class BundledParts {
  async fetch({ filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const url = urls.get(filename);
    if (!url) throw new Error(`The PDF viewer has no ${filename}.`);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${filename} couldn't be read.`);
    return new Uint8Array(await response.arrayBuffer());
  }
}

export interface OpenPdf {
  document: Promise<PDFDocumentProxy>;
  close(): void;
}

// `askPassword` is called when the file needs one, again (`wrong`) when it wasn't right.
export function openPdf(data: ArrayBuffer, askPassword: (answer: (password: string) => void, wrong: boolean) => void): OpenPdf {
  const port = new PdfWorker();
  const worker = PDFWorker.create({ port });
  const task = getDocument({
    data: new Uint8Array(data), worker, BinaryDataFactory: BundledParts,
    // Drawn on the page itself; pdf.js's own drawing worker would be one more thing to ship.
    disableWorkerRendering: true,
  });
  let tried = false;
  task.onPassword = (answer: (password: string) => void) => {
    askPassword(answer, tried);
    tried = true;
  };
  return {
    document: task.promise,
    close: () => void task.destroy().catch(() => {}).finally(() => {
      worker.destroy();
      port.terminate();
    }),
  };
}
