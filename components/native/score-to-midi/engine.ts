// engine.ts — the converter's orchestration. One call, convertScore(), turns
// a PDF, a photo or a ready canvas into pages, recognized systems and a timed
// two-hand note list; the MIDI and MusicXML writers in writers.ts are pure
// functions of that list, so a corrected note flows into playback and into
// both downloads the same way. Everything runs on the visitor's device.
//
// Free pages: a small monthly allowance is kept in localStorage. It is the
// free tier's "5 pages a month" made real; the paid tier's numbers live on
// the pricing page, not here.

import { recognizeCanvas } from "./recognize";
import type { CanvasRecognition } from "./recognize";
import { timeRecognition } from "./timing";
import type { TimedNote, TimedSystem } from "./timing";

export type { TimedNote, TimedSystem } from "./timing";
export { noteParts, stepPitch } from "./timing";

export const MAX_FILE_BYTES = 12 * 1024 * 1024;
export const MAX_PAGES = 3;

export type ConvertErrorCode =
  | "unsupported"
  | "too_large"
  | "no_staves"
  | "no_notes"
  | "pdf_corrupt"
  | "stopped"
  | "generic";

export class ConvertFailure extends Error {
  readonly code: ConvertErrorCode;
  constructor(code: ConvertErrorCode) {
    super(code);
    this.name = "ConvertFailure";
    this.code = code;
  }
}

export type ScorePage = { canvas: HTMLCanvasElement; width: number; height: number };

export type ConvertedScore = {
  pages: ScorePage[];
  notes: TimedNote[];
  systems: TimedSystem[];
  measureStarts: number[];
  totalBeats: number;
  beatsPerMeasure: number;
  measures: number;
  keyName: string;
  twoHands: boolean;
  keySharps: number;
  keyFlats: number;
  fileName: string;
};

export type ConvertOptions = {
  input: File | HTMLCanvasElement;
  name?: string;
  onStage?: (stage: number, pagesDone: number, pagesTotal: number) => void;
  shouldStop?: () => boolean;
};

function baseName(name: string): string {
  const stem = name.replace(/\.[^.]+$/, "").replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "");
  return (stem || "score").slice(0, 60);
}

function classifyFile(file: File): "pdf" | "image" | "other" {
  const n = file.name.toLowerCase();
  if (file.type === "application/pdf" || n.endsWith(".pdf")) return "pdf";
  if (file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp|avif)$/.test(n)) return "image";
  return "other";
}

/** Decode an image file into one page canvas, downscaled for recognition. */
async function renderImage(file: File, onStage: ConvertOptions["onStage"]): Promise<ScorePage[]> {
  onStage?.(1, 0, 1);
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new ConvertFailure("unsupported");
  }
  const scale = Math.min(1, 1900 / bitmap.width, 2600 / bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new ConvertFailure("generic");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return [{ canvas, width: canvas.width, height: canvas.height }];
}

/** Render up to three pages of a PDF into page canvases. */
async function renderPdf(
  file: File,
  onStage: ConvertOptions["onStage"],
  shouldStop?: () => boolean,
): Promise<ScorePage[]> {
  onStage?.(1, 0, MAX_PAGES);
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.mjs";
  let doc: Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]>;
  try {
    doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  } catch {
    throw new ConvertFailure("pdf_corrupt");
  }
  const count = Math.min(MAX_PAGES, doc.numPages);
  const pages: ScorePage[] = [];
  try {
    for (let p = 1; p <= count; p += 1) {
      if (shouldStop?.()) throw new ConvertFailure("stopped");
      onStage?.(1, p - 1, count);
      const page = await doc.getPage(p);
      const vp1 = page.getViewport({ scale: 1 });
      const scale = Math.max(1, Math.min(2.2, 1700 / vp1.width, 2300 / vp1.height));
      const vp = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(vp.width);
      canvas.height = Math.ceil(vp.height);
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new ConvertFailure("generic");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
      pages.push({ canvas, width: canvas.width, height: canvas.height });
    }
  } finally {
    await (doc as unknown as { destroy?: () => Promise<void> }).destroy?.();
  }
  return pages;
}

/**
 * Convert a score file (or a ready canvas, for the in-tool sample) into a
 * ConvertedScore. Throws ConvertFailure with a code the component maps to
 * one of its strings.
 */
export async function convertScore(opts: ConvertOptions): Promise<ConvertedScore> {
  const { input, onStage, shouldStop } = opts;
  let pages: ScorePage[];
  let name: string;
  if (input instanceof File) {
    name = opts.name ?? input.name;
    if (input.size > MAX_FILE_BYTES) throw new ConvertFailure("too_large");
    const kind = classifyFile(input);
    if (kind === "pdf") pages = await renderPdf(input, onStage, shouldStop);
    else if (kind === "image") pages = await renderImage(input, onStage);
    else throw new ConvertFailure("unsupported");
  } else {
    name = opts.name ?? "score";
    pages = [{ canvas: input, width: input.width, height: input.height }];
  }

  const recs: CanvasRecognition[] = [];
  for (let i = 0; i < pages.length; i += 1) {
    if (shouldStop?.()) throw new ConvertFailure("stopped");
    onStage?.(2, i, pages.length);
    recs.push(recognizeCanvas(pages[i].canvas));
  }

  const staves = recs.reduce((s, r) => s + r.staves.length, 0);
  if (!staves) throw new ConvertFailure("no_staves");
  const heads = recs.reduce((s, r) => s + r.notes.filter((n) => !n.rest).length, 0);
  if (!heads) throw new ConvertFailure("no_notes");

  onStage?.(3, pages.length, pages.length);
  const timing = timeRecognition(recs);
  onStage?.(4, pages.length, pages.length);

  const top = recs[0]?.staves[0];
  return {
    pages,
    notes: timing.notes,
    systems: timing.systems,
    measureStarts: timing.measureStarts,
    totalBeats: timing.totalBeats,
    beatsPerMeasure: timing.beatsPerMeasure,
    measures: timing.measures,
    keyName: timing.keyName,
    twoHands: timing.twoHands,
    keySharps: top?.sharps ?? 0,
    keyFlats: top?.flats ?? 0,
    fileName: baseName(name),
  };
}

// ----- free pages (the free tier's 5 pages a month) -----

const QUOTA_KEY = "smtm_quota_v1";
export const QUOTA_LIMIT = 5;

export type Quota = { period: string; used: number; limit: number };

export function readQuota(): Quota {
  const period = new Date().toISOString().slice(0, 7);
  try {
    const raw = JSON.parse(localStorage.getItem(QUOTA_KEY) ?? "null") as { period?: string; n?: number } | null;
    if (raw && raw.period === period && typeof raw.n === "number") {
      return { period, used: Math.min(QUOTA_LIMIT, Math.max(0, raw.n)), limit: QUOTA_LIMIT };
    }
  } catch {
    /* private mode */
  }
  return { period, used: 0, limit: QUOTA_LIMIT };
}

export function consumeQuota(count = 1): Quota {
  const next = readQuota();
  next.used = Math.min(QUOTA_LIMIT, next.used + Math.max(1, Math.round(count)));
  try {
    localStorage.setItem(QUOTA_KEY, JSON.stringify({ period: next.period, n: next.used }));
  } catch {
    /* private mode */
  }
  return next;
}
