// score-to-midi engine: optical music recognition on one page of printed
// sheet music, in the browser, plus the MIDI and MusicXML writers.
// Pure functions over canvas pixels — no React, no network. Ported from the
// plan's approved prototype (threshold = mean + 0.1σ, staff rows >35% dark
// grouped into 5-line staves, noteheads 0.5–1.9×ls wide, hollow when sparse,
// duration from the median note gap, treble clef, fixed 120 BPM playback).

export type Note = {
  /** MIDI note number, 48–84. */
  pitch: number;
  /** Beats at the fixed 120 BPM read tempo. */
  beats: number;
  hollow: boolean;
  /** Position on the page, for drawing and ordering. */
  x: number;
  y: number;
  staff: number;
  /** Hollow noteheads are half notes; wide ones whole notes. */
  wide?: boolean;
};

export type Staff = { top: number; bottom: number; lines: number[]; ls: number; runs: Array<{ y0: number; y1: number }> };

export type RecognizeResult = {
  notes: Note[];
  staves: Staff[];
  width: number;
  height: number;
  previewUrl?: string;
};

export type RecognizeOutcome =
  | { ok: true; result: RecognizeResult }
  | { ok: false; reason: "no_staves" | "no_notes" };

export const MAX_FILE_BYTES = 12 * 1024 * 1024;
export const FREE_PAGES_LIMIT = 5;
const QUOTA_KEY = "smtm_u";

/* ------------------------------------------------------------------ */
/* Input: any image or a PDF's first page, onto a canvas ≤1200px wide. */
/* ------------------------------------------------------------------ */

async function pdfToCanvas(file: Blob, maxW: number): Promise<HTMLCanvasElement> {
  const pdfjs = await import("pdfjs-dist");
  const workerUrl = new URL("/pdfjs/pdf.worker.min.mjs", window.location.origin);
  try {
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl.toString();
  } catch {
    /* fake worker fallback */
  }
  const data = await file.arrayBuffer();
  const loading = pdfjs.getDocument({ data });
  const doc = await loading.promise;
  const page = await doc.getPage(1);
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(3, Math.max(1, (maxW * 1.4) / base.width));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport, canvas }).promise;
  await loading.destroy();
  return canvas;
}

async function imageToCanvas(file: Blob, maxW: number): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, maxW / bitmap.width);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
  // A canvas starts transparent black; recognize reads RGB only, so alpha-0
  // pixels would read as ink. Composite the image over white first.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas;
}

export async function fileToCanvas(
  file: Blob,
  kind: "image" | "pdf",
  maxW = 1200,
): Promise<HTMLCanvasElement> {
  return kind === "pdf" ? pdfToCanvas(file, maxW) : imageToCanvas(file, maxW);
}

/* --------------------------------------------------------------- */
/* Recognition: binarize, find staves, remove lines, find noteheads. */
/* --------------------------------------------------------------- */

type Blob2 = { x0: number; y0: number; x1: number; y1: number; fill: number; pixels: number };

const DIATONIC_DOWN_FROM_F5 = [77, 76, 74, 72, 71, 69, 67, 65, 64, 62, 60, 59, 57, 55, 53, 52, 50, 48];
const DIATONIC_UP_FROM_F5 = [79, 81, 83, 84];

function pitchForPosition(position: number): number {
  if (position < 0) {
    const up = DIATONIC_UP_FROM_F5[Math.min(DIATONIC_UP_FROM_F5.length - 1, -1 - position)];
    return Math.min(84, up);
  }
  if (position >= DIATONIC_DOWN_FROM_F5.length) return DIATONIC_DOWN_FROM_F5[DIATONIC_DOWN_FROM_F5.length - 1];
  return DIATONIC_DOWN_FROM_F5[position];
}

export type RecognizeDebug = {
  /** Skew the page was rotated by to straighten it, radians. */
  skew: number;
  /** Skew estimate of every pass (the deskew loop re-runs recognize). */
  skews: number[];
  /** Projection-profile scores of the last pass: flat vs best angle found. */
  skewScores?: { base: number; best: number; bestAngle: number };
  /** Score at probe angles (degrees) of the last pass. */
  skewCurve?: { angle: number; score: number }[];
  /** Largest dark-pixel share of any row at the failing pass. */
  maxRowShare: number;
  /** Staff-line row runs and the spacing grouped from them. */
  nLineRows: number;
  nRuns: number;
  spacing: number;
  centers: number[];
  gaps: number[];
};

/**
 * Skew of the page in radians, from the projection profile of the binarized
 * ink: at the page's true tilt, staff lines collapse onto single rows and
 * the row histogram is at its sharpest (largest sum of squared counts).
 * Scans ±6° coarse, then ±0.5° fine; 0 when there is too little ink to judge.
 */
function estimateSkew(dark: Uint8Array, w: number, h: number, debug?: RecognizeDebug): number {
  const px: number[] = [];
  const stride = 3;
  for (let y = 0; y < h; y += stride) {
    const base = y * w;
    for (let x = 0; x < w; x += stride) if (dark[base + x] === 1) px.push(x, y);
  }
  if (px.length < 400) return 0;
  const score = (rad: number): number => {
    const s = Math.sin(rad);
    const c = Math.cos(rad);
    // Rotate about the page centre and give every projection its own bin.
    // The earlier version clamped out-of-range projections into bin 0, so any
    // large angle piled the top of the page into one giant bin and won on
    // every page — straight pages included — and the deskew loop rotated the
    // image further and further until the staff lines were destroyed.
    const span = Math.ceil(h / 2 + (w * Math.abs(s)) / 2) + 2;
    const bins = 2 * span + 2;
    const hist = new Int32Array(bins);
    for (let i = 0; i < px.length; i += 2) {
      const r = Math.round((px[i + 1] - h / 2) * c - (px[i] - w / 2) * s) + span;
      hist[r] += 1;
    }
    let total = 0;
    for (let i = 0; i < bins; i += 1) total += hist[i] * hist[i];
    return total;
  };
  const deg = Math.PI / 180;
  const base = score(0);
  if (debug) debug.skewCurve = [-2, -1, -0.75, -0.5, -0.25, 0.25, 0.5, 0.75, 1, 1.5, 2].map((a) => ({ angle: a, score: score(a * deg) }));
  let best = 0;
  let bestScore = base;
  for (let a = -6; a <= 6.001; a += 0.5) {
    const sc = score(a * deg);
    if (sc > bestScore) {
      bestScore = sc;
      best = a * deg;
    }
  }
  for (let a = -0.5; a <= 0.5001; a += 0.1) {
    const sc = score(best + a * deg);
    if (sc > bestScore) {
      bestScore = sc;
      best = best + a * deg;
    }
  }
  // A page of printed music is nearly flat. Accept the winner only when it
  // beats the flat profile by a clear margin and stays inside the tilt a
  // photo of sheet music can carry; otherwise the page is straight enough
  // already and rotating it only blurs the lines.
  if (bestScore < 1.4 * base) {
    if (debug) debug.skewScores = { base, best: bestScore, bestAngle: best };
    return 0;
  }
  if (Math.abs(best) > 6 * deg) {
    if (debug) debug.skewScores = { base, best: bestScore, bestAngle: best };
    return 0;
  }
  if (debug) debug.skewScores = { base, best: bestScore, bestAngle: best };
  return best;
}

export function recognize(canvas: HTMLCanvasElement, onStage?: (stage: number) => void, debug?: RecognizeDebug, depth = 0): RecognizeOutcome {
  const ctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
  const { width: w, height: h } = canvas;
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const gray = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < d.length; i += 4, p += 1) {
    gray[p] = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
  }
  // Binarize against each pixel's local background (Bradley/Wellner adaptive
  // threshold over an integral image), not against one global level. A phone
  // photo carries an illumination gradient — one part of the page in shade —
  // and a single global threshold turns the whole shaded half of the page
  // "dark", merging every staff line into a few giant runs until no staff can
  // be grouped. A pixel is ink when it is at least 12% darker than its
  // surroundings; window ~1/12 of the smaller side keeps noteheads dark too
  // while the background estimate stays clear of the thin staff lines.
  const integral = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y += 1) {
    let rowSum = 0;
    for (let x = 0; x < w; x += 1) {
      rowSum += gray[y * w + x];
      integral[(y + 1) * (w + 1) + (x + 1)] = integral[y * (w + 1) + (x + 1)] + rowSum;
    }
  }
  const win = Math.max(12, Math.round(Math.min(w, h) / 12));
  const dark = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const y0 = Math.max(0, y - win);
    const y1 = Math.min(h - 1, y + win);
    for (let x = 0; x < w; x += 1) {
      const x0 = Math.max(0, x - win);
      const x1 = Math.min(w - 1, x + win);
      const area = (y1 - y0 + 1) * (x1 - x0 + 1);
      const localMean =
        (integral[(y1 + 1) * (w + 1) + (x1 + 1)] -
          integral[y0 * (w + 1) + (x1 + 1)] -
          integral[(y1 + 1) * (w + 1) + x0] +
          integral[y0 * (w + 1) + x0]) /
        area;
      dark[y * w + x] = gray[y * w + x] < localMean * 0.88 ? 1 : 0;
    }
  }

  onStage?.(1);

  // Deskew: a phone photo is almost never taken perfectly square to the
  // page, and even 0.5° of tilt drifts a staff line more than a line-spacing
  // across the 1200px working view — the line's ink spreads over many rows,
  // no row reaches the 35% share below, and the page came back "no staves".
  // Straighten the page first: the projection profile of the binarized ink
  // peaks when the rotation cancels the page's tilt (staff lines and the
  // text block all fall onto single rows), so scan small angles for the
  // sharpest profile and rotate the source by the negative of the winner.
  const skew = depth < 3 ? estimateSkew(dark, w, h, debug) : 0;
  if (debug) {
    (debug.skews ??= []).push(skew);
    debug.skew = skew;
  }
  if (Math.abs(skew) > 0.003) {
    const straight = document.createElement("canvas");
    straight.width = w;
    straight.height = h;
    const rc = straight.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
    rc.fillStyle = "#ffffff";
    rc.fillRect(0, 0, w, h);
    rc.save();
    rc.translate(w / 2, h / 2);
    rc.rotate(-skew);
    rc.translate(-w / 2, -h / 2);
    rc.drawImage(canvas, 0, 0);
    rc.restore();
    return recognize(straight, onStage, debug, depth + 1);
  }

  // A staff-line row is a row with one long contiguous dark run: a printed
  // line spans most of the page width. A dark-share cut alone (the older
  // 0.30·w) also passes the rows of a noisy photo whose blobs carry plenty of
  // ink in no long run, so a junk page grouped into fake staves and came back
  // "recognized" with nonsense notes. Measuring the longest run keeps the
  // thin, spread-out lines of a downscaled photo (their share can sit well
  // under 35%) while rejecting blob noise; the tiered fallback catches a page
  // whose lines stop just short of half the width.
  const rowDark = new Int32Array(h);
  const rowRun = new Int32Array(h);
  for (let y = 0; y < h; y += 1) {
    let count = 0;
    let best = 0;
    let cur = 0;
    const base = y * w;
    for (let x = 0; x < w; x += 1) {
      if (dark[base + x] === 1) {
        count += 1;
        cur += 1;
        if (cur > best) best = cur;
      } else {
        cur = 0;
      }
    }
    rowDark[y] = count;
    rowRun[y] = best;
  }
  if (debug) {
    let mx = 0;
    for (let y = 0; y < h; y += 1) if (rowDark[y] > mx) mx = rowDark[y];
    debug.maxRowShare = Math.round((mx / w) * 1000) / 1000;
  }
  let lineRows: number[] = [];
  for (const frac of [0.5, 0.35]) {
    lineRows = [];
    for (let y = 0; y < h; y += 1) if (rowRun[y] > frac * w) lineRows.push(y);
    if (lineRows.length >= 5) break;
  }
  if (debug) debug.nLineRows = lineRows.length;
  const runs: Array<{ y0: number; y1: number }> = [];
  for (const y of lineRows) {
    const last = runs[runs.length - 1];
    if (last && y - last.y1 <= 3) last.y1 = y;
    else runs.push({ y0: y, y1: y });
  }
  const centers = runs.map((r) => (r.y0 + r.y1) / 2);
  // The prototype grouped runs into staves by comparing each gap with fixed
  // fractions of the image width (0.008w–0.035w). That holds only at one scan
  // resolution: a phone photo of the same page, resized to the tool's 1200px
  // working width, has staff-line gaps far below 0.008w, so every large image
  // came back "no staves". Line spacing is a fact of the printed page, not of
  // the pixel width, so estimate it first: each staff of five lines
  // contributes the same gap four times, so the smallest gap that repeats at
  // least three times on the page is the spacing, and runs group on it.
  const gapCounts = new Map<number, number>();
  for (let i = 1; i < centers.length; i += 1) {
    const g = Math.round(centers[i] - centers[i - 1]);
    if (g < 3) continue;
    gapCounts.set(g, (gapCounts.get(g) ?? 0) + 1);
  }
  // Group runs into 5-line staves under a candidate spacing and keep the
  // spacing that forms the most staves, not simply the smallest repeated gap:
  // rounding can repeat a sub-line gap (the ink spread of one thick printed
  // line) more often than the true line spacing, and grouping on it leaves
  // every staff one line short, or with a line spacing far below the page's,
  // so the notehead pass finds nothing.
  const groupStaves = (accept: (gap: number) => boolean): Array<Staff & { runs: Run[] }> => {
    const found: Array<Staff & { runs: Run[] }> = [];
    let group: number[] = [];
    for (let i = 0; i < centers.length; i += 1) {
      if (group.length > 0) {
        const gap = centers[i] - centers[group[group.length - 1]];
        if (!accept(gap)) {
          group = [i];
          continue;
        }
      }
      group.push(i);
      if (group.length === 5) {
        found.push(makeStaff(group, centers, runs));
        group = [];
      }
    }
    if (group.length === 5) found.push(makeStaff(group, centers, runs));
    return found;
  };
  let staves: Array<Staff & { runs: Run[] }> = [];
  let spacing = 0;
  const candidates = [...gapCounts.keys()].sort((a, b) => a - b);
  for (const g of candidates) {
    if (g > 0.06 * h) break;
    const near = (gapCounts.get(g) ?? 0) + (g > 3 ? (gapCounts.get(g - 1) ?? 0) : 0) + (gapCounts.get(g + 1) ?? 0);
    if (near < 3) continue;
    const grouped = groupStaves((gap) => gap > 0.55 * g && gap < 1.7 * g);
    if (grouped.length > staves.length) {
      staves = grouped;
      spacing = g;
    }
    if (staves.length >= 12) break;
  }
  if (staves.length === 0) {
    // No repeated gap grouped into staves (an unusual page): fall back to the
    // prototype's fractions of the image width.
    spacing = 0;
    staves = groupStaves((gap) => gap > 0.008 * w && gap < 0.035 * w);
  }
  if (debug) {
    debug.nRuns = centers.length;
    debug.spacing = spacing;
    debug.centers = centers.slice(0, 40);
    debug.gaps = centers.slice(1, 41).map((c, i) => Math.round(c - centers[i]));
  }
  if (staves.length === 0) return { ok: false, reason: "no_staves" };

  onStage?.(2);

  // Remove the staff lines, but keep columns where a symbol crosses the line
  // (a notehead or stem is far taller than the printed line), so noteheads
  // stay in one piece for the connected-components pass.
  const ink = new Uint8Array(dark);
  for (const staff of staves) {
    for (const r of staff.runs) {
      const y0 = Math.max(0, r.y0 - 1);
      const y1 = Math.min(h - 1, r.y1 + 1);
      const thickness = r.y1 - r.y0 + 1;
      for (let x = 0; x < w; x += 1) {
        let top = y0;
        while (top > 0 && dark[(top - 1) * w + x] === 1) top -= 1;
        let bottom = y1;
        while (bottom < h - 1 && dark[(bottom + 1) * w + x] === 1) bottom += 1;
        const extent = bottom - top + 1;
        // A symbol crossing the line is at least a notehead, ~1.3 line
        // spacings tall. On a downscaled photo the printed line is thin and a
        // head only a few pixels tall, so the old thickness*2.5 cut erased the
        // heads along with the line and the page came back "no notes". Erase
        // only columns whose ink stays clearly below one head height.
        if (extent <= Math.max(thickness * 2.5, 0.75 * staff.ls)) {
          for (let y = y0; y <= y1; y += 1) ink[y * w + x] = 0;
        }
      }
    }
  }

  onStage?.(2);

  // Connected components over the remaining ink.
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const blobs: Blob2[] = [];
  for (let start = 0; start < w * h; start += 1) {
    if (ink[start] === 0 || seen[start] === 1) continue;
    let sp = 0;
    stack[sp] = start;
    sp += 1;
    seen[start] = 1;
    let x0 = start % w;
    let x1 = x0;
    let y0 = (start - x0) / w;
    let y1 = y0;
    let pixels = 0;
    while (sp > 0) {
      sp -= 1;
      const p = stack[sp];
      pixels += 1;
      const x = p % w;
      const y = (p - x) / w;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (x > 0 && ink[p - 1] === 1 && seen[p - 1] === 0) { seen[p - 1] = 1; stack[sp] = p - 1; sp += 1; }
      if (x < w - 1 && ink[p + 1] === 1 && seen[p + 1] === 0) { seen[p + 1] = 1; stack[sp] = p + 1; sp += 1; }
      if (y > 0 && ink[p - w] === 1 && seen[p - w] === 0) { seen[p - w] = 1; stack[sp] = p - w; sp += 1; }
      if (y < h - 1 && ink[p + w] === 1 && seen[p + w] === 0) { seen[p + w] = 1; stack[sp] = p + w; sp += 1; }
    }
    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;
    if (pixels < 8 || bw < 2 || bh < 2) continue;
    blobs.push({ x0, y0, x1, y1, fill: pixels / (bw * bh), pixels });
  }

  onStage?.(3);

  // Classify blobs per staff: a notehead is 0.5–1.9 line-spacings wide. Stems
  // ride on many noteheads, so when a candidate is much taller than a head,
  // keep its widest band of rows — the head itself.
  const notes: Note[] = [];
  staves.forEach((staff, staffIndex) => {
    const ls = staff.ls;
    const candidates = blobs.filter((b) => {
      const cx = (b.x0 + b.x1) / 2;
      const cy = (b.y0 + b.y1) / 2;
      return cx >= 0 && cy >= staff.top - 2.6 * ls && cy <= staff.bottom + 2.6 * ls;
    });
    for (const b of candidates) {
      let bw = b.x1 - b.x0 + 1;
      let bh = b.y1 - b.y0 + 1;
      let top = b.y0;
      let bottom = b.y1;
      if (bh > 1.7 * ls && bw >= 0.45 * ls) {
        // The blob is taller than one head (stems, beams, or a whole beamed
        // group surviving as one component). The densest band of rows can land
        // on a beam that spans the whole staff, so search every band ≈ one
        // head tall for a region that actually looks like a notehead: trimmed
        // width within head range, enough ink. Keep the fullest such band.
        const band = Math.max(1, Math.round(ls));
        const heads: { cx: number; cy: number; bw: number; inner: number; count: number }[] = [];
        for (let y = b.y0; y + band <= b.y1 + 1; y += 1) {
          const bandBottom = y + band - 1;
          let minX = Infinity;
          let maxX = -Infinity;
          let count = 0;
          for (let yy = y; yy <= bandBottom; yy += 1) {
            for (let x = b.x0; x <= b.x1; x += 1) {
              if (ink[yy * w + x] === 1) {
                count += 1;
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
              }
            }
          }
          if (!Number.isFinite(minX) || count < 10) continue;
          const tbw = maxX - minX + 1;
          const inner = count / (tbw * band);
          if (tbw < 0.5 * ls || tbw > 1.9 * ls || inner < 0.35) continue;
          heads.push({ cx: (minX + maxX) / 2, cy: (y + bandBottom) / 2, bw: tbw, inner, count });
        }
        // Neighbouring scan rows all see the same head: keep the fullest band
        // per head, at least one line-spacing apart.
        heads.sort((a, z) => z.count - a.count);
        const picked: typeof heads = [];
        for (const head of heads) {
          if (picked.some((p) => Math.abs(p.cx - head.cx) < ls * 0.9 && Math.abs(p.cy - head.cy) < ls * 0.9)) continue;
          picked.push(head);
        }
        if (picked.length === 0) continue;
        for (const head of picked) {
          const position = Math.round((head.cy - staff.top) / (ls / 2));
          notes.push(makeNote(head.cx, head.cy, position, head.bw, head.inner, staffIndex, ls));
        }
      } else {
        if (bw < 0.5 * ls || bw > 1.9 * ls || bh < 0.4 * ls || bh > 1.7 * ls || b.fill < 0.35) continue;
        const cx = (b.x0 + b.x1) / 2;
        const cy = (b.y0 + b.y1) / 2;
        const position = Math.round((cy - staff.top) / (ls / 2));
        notes.push(makeNote(cx, cy, position, bw, b.fill, staffIndex, ls));
      }
    }
  });

  if (notes.length === 0) return { ok: false, reason: "no_notes" };

  onStage?.(4);

  // Duration: within each staff, the median gap between neighbouring heads
  // sets the beat unit; hollow heads hold longer notes than filled ones.
  const byStaff = new Map<number, Note[]>();
  for (const n of notes) {
    const list = byStaff.get(n.staff) ?? [];
    list.push(n);
    byStaff.set(n.staff, list);
  }
  for (const [, list] of byStaff) {
    list.sort((a, b) => a.x - b.x);
    const gaps: number[] = [];
    for (let i = 1; i < list.length; i += 1) gaps.push(list[i].x - list[i - 1].x);
    gaps.sort((a, b) => a - b);
    const median = gaps.length > 0 ? gaps[Math.floor(gaps.length / 2)] : 0;
    for (let i = 0; i < list.length; i += 1) {
      const gap = i < list.length - 1 ? list[i + 1].x - list[i].x : median;
      const ratio = median > 0 ? gap / median : 1;
      if (list[i].hollow) {
        list[i].beats = list[i].wide || ratio > 1.35 ? 4 : 2;
      } else {
        list[i].beats = ratio > 1.35 ? 1 : 0.5;
      }
    }
  }

  const ordered: Note[] = [];
  for (let s = 0; s < staves.length; s += 1) {
    const list = (byStaff.get(s) ?? []).slice().sort((a, b) => a.x - b.x);
    ordered.push(...list);
  }
  return {
    ok: true,
    result: { notes: ordered, staves: staves.map(({ top, bottom, lines, ls: spacing, runs }) => ({ top, bottom, lines, ls: spacing, runs })), width: w, height: h },
  };
}

/**
 * One page, whole pipeline, with the scale retries: staff detection is
 * resolution-sensitive, and a large photo downscaled to a single working
 * width can shed its thinner staff lines below the row-share threshold while
 * the same page at another width keeps them. Render the file at the default
 * 1200px first, then re-run the whole recognition at 1600px and 900px (up to
 * 2 retries) before an honest no_staves. A failure reason other than
 * no_staves (no noteheads on staves that were found) is kept and returned if
 * nothing succeeds, so the error state stays truthful about what was seen.
 * The time budget keeps the whole job inside the ~8s acceptance wait on a
 * mid-range device: past it, no further re-renders.
 */
export async function recognizePage(
  file: Blob,
  kind: "image" | "pdf",
  onStage?: (stage: number) => void,
): Promise<RecognizeOutcome> {
  const widths = [1200, 1600, 900];
  const started = Date.now();
  let failure: RecognizeOutcome | null = null;
  for (const maxW of widths) {
    const canvas = await fileToCanvas(file, kind, maxW);
    const outcome = recognize(canvas, onStage);
    if (outcome.ok) return outcome;
    failure ??= outcome;
    if (Date.now() - started > 5500) break;
  }
  return failure ?? { ok: false, reason: "no_staves" };
}

type Run = { y0: number; y1: number };

function makeStaff(group: number[], centers: number[], runs: Run[]): Staff & { runs: Run[] } {
  const lines = group.map((i) => centers[i]);
  const ls = (lines[lines.length - 1] - lines[0]) / 4;
  return { top: lines[0], bottom: lines[lines.length - 1], lines, ls, runs: group.map((i) => runs[i]) };
}

function makeNote(cx: number, cy: number, position: number, bw: number, fill: number, staff: number, ls: number): Note {
  return {
    pitch: pitchForPosition(position),
    beats: 1,
    hollow: fill < 0.62,
    x: cx,
    y: cy,
    staff,
    wide: bw > 1.5 * ls,
  } as Note & { wide: boolean };
}

/* ------------------------------ */
/* Writers: MIDI (format 0) + XML */
/* ------------------------------ */

function varlen(value: number): number[] {
  const bytes = [value & 0x7f];
  let rest = value >> 7;
  while (rest > 0) {
    bytes.unshift((rest & 0x7f) | 0x80);
    rest >>= 7;
  }
  return bytes;
}

export function notesToMidi(notes: Note[]): Uint8Array {
  const PPQ = 480;
  type Ev = { tick: number; bytes: number[]; order: number };
  const events: Ev[] = [];
  let tick = 0;
  for (const n of notes) {
    const duration = Math.max(1, Math.round(n.beats * PPQ));
    const pitch = Math.min(127, Math.max(0, Math.round(n.pitch)));
    events.push({ tick, bytes: [0x90, pitch, 92], order: 0 });
    events.push({ tick: tick + duration, bytes: [0x80, pitch, 0], order: 1 });
    tick += Math.max(1, Math.round(n.beats * PPQ));
  }
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const track: number[] = [];
  track.push(...varlen(0), 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20);
  track.push(...varlen(0), 0xff, 0x58, 0x04, 0x04, 0x02, 0x18, 0x08);
  track.push(...varlen(0), 0xc0, 0x00);
  let last = 0;
  for (const ev of events) {
    track.push(...varlen(ev.tick - last), ...ev.bytes);
    last = ev.tick;
  }
  track.push(...varlen(0), 0xff, 0x2f, 0x00);
  const bytes: number[] = [];
  const push = (v: number) => bytes.push(v & 0xff);
  const push32 = (v: number) => { push(v >> 24); push(v >> 16); push(v >> 8); push(v); };
  push32(0x4d546864); push32(6); push(0); push(0); push(0); push(1); push(PPQ >> 8); push(PPQ & 0xff);
  push32(0x4d54726b); push32(track.length); bytes.push(...track);
  return new Uint8Array(bytes);
}

const SHARP_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const STEP_BASE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 } as const;

export function pitchName(midi: number): string {
  const name = SHARP_NAMES[((midi % 12) + 12) % 12];
  const octave = Math.floor(midi / 12) - 1;
  return `${name}${octave}`;
}

export function notesToMusicXml(notes: Note[]): string {
  const divisions = 2;
  const typeFor = (beats: number) => (beats >= 4 ? "whole" : beats >= 2 ? "half" : beats >= 1 ? "quarter" : "eighth");
  const measureBeats = 4;
  let beatCursor = 0;
  const measures: string[][] = [[]];
  const pushNote = (n: Note) => {
    const step = SHARP_NAMES[((n.pitch % 12) + 12) % 12];
    const alter = step.includes("#") ? 1 : undefined;
    const letter = step[0];
    const octave = Math.floor(n.pitch / 12) - 1;
    measures[measures.length - 1].push(
      `        <note><pitch><step>${letter}</step>${alter ? `<alter>${alter}</alter>` : ""}<octave>${octave}</octave></pitch><duration>${Math.round(n.beats * divisions)}</duration><voice>1</voice><type>${typeFor(n.beats)}</type></note>`,
    );
    beatCursor += n.beats;
    if (beatCursor >= measureBeats) {
      measures.push([]);
      beatCursor = 0;
    }
  };
  for (const n of notes) pushNote(n);
  if (measures[measures.length - 1].length === 0) measures.pop();
  const body = measures
    .map(
      (cells, i) =>
        `      <measure number="${i + 1}">\n${cells.join("\n")}\n      </measure>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "https://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0">
  <work><work-title>Recognized sheet music</work-title></work>
  <identification><creator type="software">Sheet Music to MIDI (in-browser recognition)</creator><encoding><software>Sheet Music to MIDI</software><supports element="accidental" type="yes"/></encoding></identification>
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
${body}
  </part>
</score-partwise>
`;
}

/* ------------------------------------------- */
/* Free quota: 5 pages a month, in the browser. */
/* ------------------------------------------- */

export type Quota = { used: number; limit: number; period: string };

function currentPeriod(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export function readQuota(): Quota {
  const period = currentPeriod();
  try {
    const raw = window.localStorage.getItem(QUOTA_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { m?: string; n?: number };
      if (parsed.m === period && typeof parsed.n === "number") {
        return { used: parsed.n, limit: FREE_PAGES_LIMIT, period };
      }
    }
  } catch {
    /* private mode: treat as fresh */
  }
  return { used: 0, limit: FREE_PAGES_LIMIT, period };
}

export function consumeQuota(): Quota {
  const quota = readQuota();
  const next = { used: quota.used + 1, limit: quota.limit, period: quota.period };
  try {
    window.localStorage.setItem(QUOTA_KEY, JSON.stringify({ m: next.period, n: next.used }));
  } catch {
    /* private mode */
  }
  return next;
}

export { STEP_BASE };
