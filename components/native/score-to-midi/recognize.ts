// The recognition core: from one rendered page canvas to staves, clefs, key
// signatures, barlines, noteheads and rests. engine.ts turns this output into
// two hands, timings, MIDI and MusicXML. Written for printed scores and clear
// photos; every threshold is in staff-line-spacing (ls) units so one setting
// fits a 900px phone photo and a 2400px engraving alike.

export type ClefName = "treble" | "bass";

export type RecognizedStaff = {
  /** The five line centres, top to bottom, in canvas pixels. */
  lines: number[];
  clef: ClefName;
  /** Key signature as letter -> alter (F -> 1 means F sharp). */
  keySig: Record<string, number>;
  sharps: number;
  flats: number;
  x0: number;
  x1: number;
  /** Barline x positions on this staff, left to right. */
  barlines: number[];
  ls: number;
};

export type SystemInfo = { upper: number; lower: number | null };

export type RecognizedNote = {
  pitch: number;
  beats: number;
  x: number;
  y: number;
  staff: number;
  hollow?: boolean;
  wide?: boolean;
  rest?: boolean;
  /** Accidental applied to this note (+1 sharp, -1 flat, 0 natural). */
  alter?: number;
  voice?: number;
  /** Onset in beats from the start of the piece (filled by engine.ts). */
  t?: number;
};

export type CanvasRecognition = {
  staves: RecognizedStaff[];
  systems: SystemInfo[];
  notes: RecognizedNote[];
  width: number;
  height: number;
};

const SEMI = [0, 2, 4, 5, 7, 9, 11]; // C D E F G A B
export const LETTERS = ["C", "D", "E", "F", "G", "A", "B"];

/** Counts from the last recognizeCanvas call. Dev harnesses and tests read
 * these to see inside the pipeline; the UI never does. */
export const recDebug = {
  runs: 0,
  ls: 0,
  deskewAngle: 0,
  staffBlobs: [] as number[][][],
  mhBlobs: [] as number[][],
  mhAll: [] as number[][],
  staffLines: [] as number[][],
  region: [] as number[][][],
  removed: [] as number[][],
  staffHeads: [] as number[],
  staffRests: [] as number[],
  clefs: [] as number[][],
};
/** Diatonic index of each clef's top line: treble top line is F5, bass A3. */
const TOP_LINE_D: Record<ClefName, number> = { treble: 38, bass: 26 };
/** Key-signature glyph positions, staff positions (0 = top line, +1 = one
 * half-line down). Order follows the circle of fifths. */
const SHARP_POS: Record<ClefName, number[]> = { treble: [0, 3, -1, 2, 5, 1, 4], bass: [2, -3, 1, -2, 0, -4, 3] };
const FLAT_POS: Record<ClefName, number[]> = { treble: [4, 1, 5, 2, 6, 3, 7], bass: [6, 3, 7, 4, 8, 5, 9] };

type Blob = { x0: number; y0: number; x1: number; y1: number; ink: number; id: number };

function toGray(data: Uint8ClampedArray, w: number, h: number): Uint8Array {
  const gray = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = (data[p] * 299 + data[p + 1] * 587 + data[p + 2] * 114) / 1000;
  }
  return gray;
}

/** Sauvola local threshold with integral images: robust to phone-photo shading. */
function binarize(gray: Uint8Array, w: number, h: number): Uint8Array {
  const sum = new Float64Array((w + 1) * (h + 1));
  const sq = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let rs = 0;
    let rq = 0;
    for (let x = 0; x < w; x++) {
      const v = gray[y * w + x];
      rs += v;
      rq += v * v;
      sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + rs;
      sq[(y + 1) * (w + 1) + x + 1] = sq[y * (w + 1) + x + 1] + rq;
    }
  }
  const bin = new Uint8Array(w * h);
  const r = Math.max(12, Math.round(Math.min(w, h) / 60));
  const k = 0.3;
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w - 1, x + r);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const i0 = y0 * (w + 1) + x0;
      const i1 = y0 * (w + 1) + x1 + 1;
      const i2 = (y1 + 1) * (w + 1) + x0;
      const i3 = (y1 + 1) * (w + 1) + x1 + 1;
      const s = sum[i3] - sum[i1] - sum[i2] + sum[i0];
      const q = sq[i3] - sq[i1] - sq[i2] + sq[i0];
      const m = s / area;
      const sd = Math.sqrt(Math.max(0, q / area - m * m));
      bin[y * w + x] = gray[y * w + x] < m * (1 + k * (sd / 128 - 1)) ? 1 : 0;
    }
  }
  return bin;
}

/** Small-angle deskew: shear the page by the angle whose horizontal projection
 * is sharpest (staff lines then land on single pixel rows). */
function deskew(bin: Uint8Array, w: number, h: number): Uint8Array {
  const ds = 4;
  const dw = Math.ceil(w / ds);
  const dh = Math.ceil(h / ds);
  const down = new Uint8Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      let hit = 0;
      for (let yy = 0; yy < ds; yy++) {
        for (let xx = 0; xx < ds; xx++) {
          const py = y * ds + yy;
          const px = x * ds + xx;
          if (py < h && px < w && bin[py * w + px]) hit = 1;
        }
      }
      down[y * dw + x] = hit;
    }
  }
  const step = 0.25;
  const nA = Math.round(3 / step);
  const scores = new Float64Array(2 * nA + 1);
  let bestI = nA;
  let bestScore = -1;
  for (let i = 0; i <= 2 * nA; i++) {
    const deg = -3 + i * step;
    // downsampled coordinates: slope is invariant under uniform scaling, so
    // dy is the plain tangent — multiplying by ds made the search 4x coarse
    const dy = Math.tan((deg * Math.PI) / 180);
    const shiftMax = Math.ceil(Math.abs(dy) * dw);
    const rows = new Float64Array(dh + 2 * shiftMax + 2);
    for (let y = 0; y < dh; y++) {
      for (let x = 0; x < dw; x++) {
        if (down[y * dw + x]) {
          // shift the index range with the angle: without the offset, half of
          // a tilted line's pixels fall outside the array and can never align
          const ty = Math.round(y + dy * x) + shiftMax;
          if (ty >= 0 && ty < rows.length) rows[ty] += 1;
        }
      }
    }
    let score = 0;
    for (let k = 0; k < rows.length; k++) score += rows[k] * rows[k];
    scores[i] = score;
    if (score > bestScore) {
      bestScore = score;
      bestI = i;
    }
  }
  let bestAngle = -3 + bestI * step;
  // Parabolic refinement: the 0.25° grid alone can leave lines smeared over
  // enough rows that staff detection misses them on wide pages.
  if (bestI > 0 && bestI < 2 * nA) {
    const l = scores[bestI - 1];
    const c = scores[bestI];
    const r = scores[bestI + 1];
    const den = l - 2 * c + r;
    if (den < 0) bestAngle += Math.max(-step, Math.min(step, (0.5 * (l - r)) / den));
  }
  // Confirm the coarse angle against actual ink pixels: max pooling
  // smears thin staff lines when they're only a few pixels thick.
  const ink: number[] = [];
  for (let p = 0; p < bin.length; p++) if (bin[p]) ink.push(p);
  const baseAngle = bestAngle;
  let bestFineScore = -1;
  const rows = new Int32Array(h + Math.ceil(w * 0.075) * 2 + 4);
  const margin = Math.ceil(w * 0.075) + 1;
  for (let i = -12; i <= 12; i++) {
    const fine = baseAngle + i * 0.045;
    const slope = Math.tan(fine * Math.PI / 180);
    rows.fill(0);
    let sum = 0;
    for (const at of ink) {
      const x = at % w;
      const y = (at - x) / w;
      const row = Math.round(y + slope * (x - w / 2)) + margin;
      sum += 2 * rows[row] + 1;
      rows[row]++;
    }
    if (sum > bestFineScore) {
      bestFineScore = sum;
      bestAngle = fine;
    }
  }
  recDebug.deskewAngle = Math.round(bestAngle * 1000) / 1000;
  if (Math.abs(bestAngle) < 0.1) return bin;
  const tan = Math.tan((bestAngle * Math.PI) / 180);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!bin[y * w + x]) continue;
      // same sign as the search above: the search sharpened rows at
      // y + tan(angle)*x, so flattening must subtract that same term
      const ty = Math.round(y + tan * (x - w / 2));
      if (ty >= 0 && ty < h) out[ty * w + x] = 1;
    }
  }
  return out;
}

/** Box-average downscale, used only to measure a page cheaply. */
function downscaleGray(gray: Uint8Array, w: number, h: number, f: number): { data: Uint8Array; w: number; h: number } {
  const W = Math.max(1, Math.floor(w / f));
  const H = Math.max(1, Math.floor(h / f));
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let s = 0;
      let n = 0;
      for (let dy = 0; dy < f; dy++) {
        const sy = y * f + dy;
        if (sy >= h) break;
        for (let dx = 0; dx < f; dx++) {
          const sx = x * f + dx;
          if (sx >= w) break;
          s += gray[sy * w + sx];
          n++;
        }
      }
      out[y * W + x] = n ? s / n : 255;
    }
  }
  return { data: out, w: W, h: H };
}

/** Nearest-neighbour enlargement: keeps the line's true ink value so the
 * local threshold still sees it (bilinear would fade a 1px line to 75%). */
function upscaleGray(gray: Uint8Array, w: number, h: number, s: number): Uint8Array {
  const W = w * s;
  const H = h * s;
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const sy = Math.min(h - 1, Math.floor(y / s));
    const row = sy * w;
    for (let x = 0; x < W; x++) {
      out[y * W + x] = gray[row + Math.min(w - 1, Math.floor(x / s))];
    }
  }
  return out;
}

/** Cheap staff-spacing probe on a downscaled copy: decides whether the page
 * needs enlarging before recognition. Returns ls in native pixels (0 = none). */
function probeStaffLs(gray: Uint8Array, w: number, h: number): number {
  const f = Math.max(1, Math.ceil(w / 900), Math.ceil(h / 900));
  let g = gray;
  let W = w;
  let H = h;
  if (f > 1) {
    const d = downscaleGray(gray, w, h, f);
    g = d.data;
    W = d.w;
    H = d.h;
  }
  let bin = binarize(g, W, H);
  bin = deskew(bin, W, H);
  const runs = findStaffRuns(bin, W, H);
  const gaps: number[] = [];
  for (let i = 1; i < runs.length; i++) gaps.push(runs[i].center - runs[i - 1].center);
  gaps.sort((a, b) => a - b);
  const ls = gaps.length ? gaps[gaps.length >> 1] : 0;
  return ls * f;
}

type StaffRun = { y0: number; y1: number; center: number; x0: number; x1: number };

function findStaffRuns(bin: Uint8Array, w: number, h: number): StaffRun[] {
  const runs: StaffRun[] = [];
  // Measure rows over the page's own ink extent, not a fixed slice of the
  // canvas: printed margins and narrow single-staff pages are normal.
  let cx0 = w;
  let cx1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (bin[y * w + x]) {
        if (x < cx0) cx0 = x;
        if (x > cx1) cx1 = x;
      }
    }
  }
  if (cx1 < 0) return runs;
  cx0 = Math.max(0, cx0 - 1);
  cx1 = Math.min(w - 1, cx1 + 1);
  const cw = cx1 - cx0 + 1;
  const need = cw * 0.32;
  let y = 0;
  while (y < h) {
    let c = 0;
    for (let x = cx0; x <= cx1; x++) if (bin[y * w + x]) c++;
    if (c <= need) {
      y++;
      continue;
    }
    const start = y;
    while (y < h) {
      let cc = 0;
      for (let x = cx0; x <= cx1; x++) if (bin[y * w + x]) cc++;
      if (cc <= need) break;
      y++;
    }
    const span = y - start;
    if (span <= Math.max(6, w / 80)) {
      // measure this run's x extent on its middle row
      const mid = start + (span >> 1);
      let x0 = -1;
      let x1 = -1;
      let count = 0;
      for (let x = cx0; x <= cx1; x++) {
        if (bin[mid * w + x]) {
          if (x0 < 0) x0 = x;
          x1 = x;
          count++;
        }
      }
      if (count > cw * 0.45) runs.push({ y0: start, y1: y, center: (start + y - 1) / 2, x0, x1 });
    }
  }
  // second phase: a staff line is thin relative to the line spacing. Drop
  // thick candidates (text rows, bars) with the spacing just measured, so
  // enlarged thumbnails and scanned pages keep their lines.
  const gaps: number[] = [];
  for (let i = 1; i < runs.length; i++) gaps.push(runs[i].center - runs[i - 1].center);
  gaps.sort((a, b) => a - b);
  const lsGuess = gaps.length ? gaps[gaps.length >> 1] : 0;
  return lsGuess > 0 ? runs.filter((r) => r.y1 - r.y0 <= Math.max(2, lsGuess * 0.62)) : runs;
}

/** Test hook: lets the site's own harness call the pipeline stages directly. */
export const __internals = { toGray, binarize, deskew, findStaffRuns, upscaleGray, probeStaffLs };

export function recognizeCanvas(canvas: HTMLCanvasElement, onStage?: (stage: number) => void): CanvasRecognition {
  let w = canvas.width;
  let h = canvas.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return { staves: [], systems: [], notes: [], width: w, height: h };
  const gray0 = toGray(ctx.getImageData(0, 0, w, h).data, w, h);
  // Small engravings (staff spacing under ~7px) carry too little detail for
  // the ls-based thresholds: measure the scale first, enlarge if needed.
  const probeLs = probeStaffLs(gray0, w, h);
  const scale = probeLs > 0 && probeLs < 7 ? Math.min(4, Math.max(2, Math.round(8 / Math.max(1.5, probeLs)))) : 1;
  const gray = scale > 1 ? upscaleGray(gray0, w, h, scale) : gray0;
  if (scale > 1) {
    w = Math.round(w * scale);
    h = Math.round(h * scale);
  }
  let bin = binarize(gray, w, h);
  onStage?.(2);
  bin = deskew(bin, w, h);

  const runs = findStaffRuns(bin, w, h);
  const gaps: number[] = [];
  for (let i = 1; i < runs.length; i++) gaps.push(runs[i].center - runs[i - 1].center);
  gaps.sort((a, b) => a - b);
  const ls = gaps.length ? gaps[gaps.length >> 1] : 0;
  recDebug.runs = runs.length;
  recDebug.ls = ls;
  recDebug.staffBlobs = [];
  recDebug.mhBlobs = [];
  recDebug.staffHeads = [];
  recDebug.staffRests = [];
  recDebug.clefs = [];
  if (!runs.length || ls < 5) return { staves: [], systems: [], notes: [], width: w, height: h };

  // Group runs into five-line staves: consecutive runs whose gaps are near ls.
  const staves: RecognizedStaff[] = [];
  const staffRuns: StaffRun[][] = [];
  let group: StaffRun[] = [];
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (group.length === 0) {
      group.push(run);
      continue;
    }
    const gap = run.center - group[group.length - 1].center;
    if (gap > ls * 0.55 && gap < ls * 1.75) {
      group.push(run);
    } else {
      flushGroup(group);
      group = [run];
    }
  }
  flushGroup(group);

  function flushGroup(g: StaffRun[]) {
    while (g.length >= 5) {
      const five = g.slice(0, 5);
      const spacings: number[] = [];
      for (let i = 1; i < 5; i++) spacings.push(five[i].center - five[i - 1].center);
      const mean = spacings.reduce((a, b) => a + b, 0) / 4;
      const even = spacings.every((s) => Math.abs(s - mean) < mean * 0.3);
      const width = Math.min(...five.map((r) => r.x1)) - Math.max(...five.map((r) => r.x0));
      if (even && width > mean * 12 && mean > ls * 0.7 && mean < ls * 1.4) {
        staffRuns.push(five);
        g = g.slice(5);
        // the next staff of a system may follow closer than ls*1.75? no: within
        // a staff the gaps are mean; between staves the gap is larger, so a new
        // group starts on the next iteration of the outer loop.
        recDebug.staffLines.push(five.map((r) => r.center));
        staves.push({
          clef: "treble",
          lines: five.map((r) => r.center),
          keySig: {},
          sharps: 0,
          flats: 0,
          x0: Math.max(...five.map((r) => r.x0)),
          x1: Math.min(...five.map((r) => r.x1)),
          barlines: [],
          ls: mean,
        });
      } else {
        g = g.slice(1);
      }
    }
  }
  if (!staves.length) return { staves: [], systems: [], notes: [], width: w, height: h };

  // Recognize each staff independently: clean its lines, find blobs, classify.
  const notes: RecognizedNote[] = [];
  for (let s = 0; s < staves.length; s++) {
    const staff = staves[s];
    const five = staffRuns[s];
    const lsS = staff.ls;
    const top = staff.lines[0];
    const bottom = staff.lines[4];
    // Rasterized PDFs often have fractional mean staff spacing. Array
    // indices must remain integers or every ink read silently misses.
    staff.x0 = Math.max(0, Math.floor(staff.x0 - lsS));
    staff.x1 = Math.min(w - 1, Math.ceil(staff.x1 + lsS));
    // Remove the staff lines column by column, but keep the run in columns
    // where a glyph actually crosses the line: ink both just above and just
    // below the run means a stem, notehead or beam passes through, and cutting
    // there would sever it (at small scales a notehead is barely taller than
    // the line run, so a fixed ±2px window cannot tell). Columns with ink on
    // one side only — a glyph merely resting on the line — lose the run, so
    // no horizontal residue survives to spawn false noteheads.
    for (const run of five) {
      let removed = 0;
      for (let x = staff.x0; x <= staff.x1; x++) {
        let above = false;
        let below = false;
        for (let d = 1; d <= 2; d++) {
          if (!above && bin[(run.y0 - d) * w + x]) above = true;
          if (!below && bin[(run.y1 + d) * w + x]) below = true;
        }
        if (above && below) continue;
        for (let y = run.y0; y < run.y1; y++) bin[y * w + x] = 0;
        removed++;
      }
      recDebug.removed.push([run.y0, run.y1, removed]);
    }
    // Connected components in the staff's neighbourhood.
    const ry0 = Math.max(0, Math.floor(top - lsS * 3.2));
    const ry1 = Math.min(h - 1, Math.ceil(bottom + lsS * 3.2));
    const label = new Int32Array(w * (ry1 - ry0 + 1)).fill(-1);
    const blobs: Blob[] = [];
    const stack: number[] = [];
    for (let y = ry0; y <= ry1; y++) {
      for (let x = staff.x0; x <= staff.x1; x++) {
        const li = (y - ry0) * w + x;
        if (!bin[y * w + x] || label[li] >= 0) continue;
        const id = blobs.length;
        blobs.push({ x0: x, y0: y, x1: x, y1: y, ink: 0, id });
        label[li] = id;
        stack.push(y * w + x);
        while (stack.length) {
          const cur = stack.pop() as number;
          const cy = Math.floor(cur / w);
          const cx = cur - cy * w;
          const b = blobs[id];
          if (cx < b.x0) b.x0 = cx;
          if (cx > b.x1) b.x1 = cx;
          if (cy < b.y0) b.y0 = cy;
          if (cy > b.y1) b.y1 = cy;
          b.ink++;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = cy + dy;
            if (ny < ry0 || ny > ry1) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const nx = cx + dx;
              if (nx < 0 || nx >= w) continue;
              const nli = (ny - ry0) * w + nx;
              if (bin[ny * w + nx] && label[nli] < 0) {
                label[nli] = id;
                stack.push(ny * w + nx);
              }
            }
          }
        }
      }
    }
    const usable = blobs.filter((b) => b.ink >= 10);
    classifyStaff(staff, usable, bin, w, ry0, label, notes, s, onStage);
    recDebug.staffBlobs[s] = usable.map((b) => [b.x0, b.y0, b.x1, b.y1, b.ink]);
    recDebug.staffHeads[s] = notes.filter((n) => n.staff === s && !n.rest).length;
    recDebug.staffRests[s] = notes.filter((n) => n.staff === s && !!n.rest).length;
  }

  // Pair grand staves: a treble staff followed by a bass staff of a system.
  const systems: SystemInfo[] = [];
  for (let i = 0; i < staves.length; i++) {
    const st = staves[i];
    const next = staves[i + 1];
    const gapBetween = next ? next.lines[0] - st.lines[4] - st.ls : Infinity;
    if (next && st.clef === "treble" && next.clef === "bass" && gapBetween < st.ls * 6.5) {
      systems.push({ upper: i, lower: i + 1 });
      i++;
    } else {
      systems.push({ upper: i, lower: null });
    }
  }

  // A system shares its key signature: both staves are engraved with it.
  for (const sys of systems) {
    if (sys.lower == null) continue;
    const a = staves[sys.upper];
    const b = staves[sys.lower];
    const source = a.sharps + a.flats > 0 ? a : b;
    a.keySig = { ...source.keySig };
    b.keySig = { ...source.keySig };
    a.sharps = source.sharps;
    a.flats = source.flats;
    b.sharps = source.sharps;
    b.flats = source.flats;
  }

  onStage?.(3);
  const out: CanvasRecognition = { staves, systems, notes, width: w, height: h };
  if (scale > 1) {
    // Coordinates were found on the enlarged image; report them on the
    // visitor's own canvas grid so overlays and highlights line up.
    for (const st of out.staves) {
      st.lines = st.lines.map((v) => v / scale);
      st.x0 /= scale;
      st.x1 /= scale;
      st.ls /= scale;
      st.barlines = st.barlines.map((v) => v / scale);
    }
    for (const n of out.notes) {
      n.x /= scale;
      n.y /= scale;
    }
    out.width = Math.round(w / scale);
    out.height = Math.round(h / scale);
  }
  return out;
}

/** One staff's glyph classification: clef, key signature, time signature,
 * barlines, rests, noteheads, then in-measure accidentals and pitches. */
function classifyStaff(
  staff: RecognizedStaff,
  blobs: Blob[],
  bin: Uint8Array,
  w: number,
  ry0: number,
  label: Int32Array,
  notes: RecognizedNote[],
  staffIndex: number,
  onStage?: (stage: number) => void,
) {
  const ls = staff.ls;
  const top = staff.lines[0];
  const bottom = staff.lines[4];
  const taken = new Set<number>();
  const isBlob = (b: Blob) => b.ink; // keep TS quiet about unused params
  void isBlob;
  const labelAt = (x: number, y: number) => {
    const li = (y - ry0) * w + x;
    const id = label[li];
    return id >= 0 && !taken.has(id) ? id : -1;
  };

  // Barlines: tall and very thin.
  for (const b of blobs) {
    const bh = b.y1 - b.y0 + 1;
    const bw = b.x1 - b.x0 + 1;
    if (bh >= ls * 3.4 && bw <= ls * 0.7 && b.ink / bh <= ls * 0.35 &&
        b.y0 <= top + ls * 0.3 && b.y1 >= bottom - ls * 0.3) {
      staff.barlines.push((b.x0 + b.x1) / 2);
      taken.add(b.id);
    }
  }
  staff.barlines.sort((a, b) => a - b);

  // Clef: a tall glyph at the staff's start. Engraved clefs can fragment
  // where staff lines were removed through their thin strokes, so also take
  // the zone's right edge — no piece of the clef may become a note.
  const byX = [...blobs].sort((a, b) => a.x0 - b.x0);
  let clefEnd = staff.x0 + ls * 1.2;
  let clefBlob: Blob | null = null;
  let clefPiece: Blob | null = null;
  for (const b of byX) {
    if (taken.has(b.id)) continue;
    const bh = b.y1 - b.y0 + 1;
    const bw = b.x1 - b.x0 + 1;
    if (b.x0 > staff.x0 + ls * 4.2) break;
    if (bh >= ls * 2.6 && bw <= ls * 3.2 && b.y1 >= top + ls * 1.2) {
      clefBlob = b;
      taken.add(b.id);
    } else if (bh >= ls * 1.2 && bw <= ls * 1.2) {
      clefPiece = clefPiece ?? b;
    }
    if (bh >= ls * 1.2) clefEnd = Math.max(clefEnd, b.x1 + ls * 0.25);
  }
  if (clefBlob) {
    recDebug.clefs.push([clefBlob.x0, clefBlob.y0, clefBlob.x1, clefBlob.y1, Math.round(top), Math.round(bottom), Math.round(ls)]);
    const treble =
      clefBlob.y0 <= top - ls * 0.5 ||
      clefBlob.y1 - clefBlob.y0 >= ls * 4.2 ||
      // A treble clef's ink sits in the staff's upper half and reaches above
      // the top line; a bass clef starts at the fourth line and never rises
      // above it. The top edge alone wobbles a pixel with antialiasing and
      // mild tilt, so weigh the glyph's ink centre and its reach as well.
      ((clefBlob.y0 + clefBlob.y1) / 2 <= (top + bottom) / 2 + ls * 0.2 && top - clefBlob.y0 >= ls * 0.3);
    const bass = clefBlob.y0 > top - ls * 0.1 && (clefBlob.y0 + clefBlob.y1) / 2 > (top + bottom) / 2;
    staff.clef = bass ? "bass" : treble ? "treble" : "bass";
  } else if (clefPiece) {
    staff.clef = clefPiece.y0 <= top - ls * 0.4 ? "treble" : "bass";
  }

  // A bass clef's two detached dots are not score notes or accidentals.
  if (staff.clef === "bass" && clefBlob) {
    for (const b of blobs) {
      const cy = (b.y0 + b.y1) / 2;
      if (b.x0 > clefBlob.x1 && b.x0 - clefBlob.x1 <= ls * 0.65 &&
          b.x1 - b.x0 + 1 <= ls * 0.6 && b.y1 - b.y0 + 1 <= ls * 0.6 &&
          Math.abs(Math.abs(cy - staff.lines[1]) - ls * 0.5) <= ls * 0.32) {
        taken.add(b.id);
        clefEnd = Math.max(clefEnd, b.x1 + ls * 0.25);
      }
    }
  }

  // Key signature: a run of tall narrow glyphs right after the clef.
  const keyGlyphs: Blob[] = [];
  let cursor = clefEnd;
  for (const b of byX) {
    if (taken.has(b.id)) continue;
    const bh = b.y1 - b.y0 + 1;
    const bw = b.x1 - b.x0 + 1;
    if (b.x0 < cursor - ls * 0.2) continue;
    if (b.x0 > cursor + ls * 0.9) break;
    if (bw > ls * 1.05 || bh < ls * 1.35 || bh > ls * 3.4) break;
    keyGlyphs.push(b);
    cursor = b.x1 + ls * 0.15;
    if (keyGlyphs.length === 7) break;
  }
  const sharps = classifyKeyRun(staff, keyGlyphs, bin, w, ry0, label);
  for (const b of keyGlyphs) taken.add(b.id);
  applyKeySig(staff, sharps);

  // Time signature: one stacked pair of digits, taller than wide, right after.
  for (const b of byX) {
    if (taken.has(b.id)) continue;
    const bh = b.y1 - b.y0 + 1;
    const bw = b.x1 - b.x0 + 1;
    if (b.x0 > staff.x0 + ls * 16) break;
    const centredPair = bh >= ls * 3.35 && bh <= ls * 4.25 &&
      bw >= ls * 1.2 && bw <= ls * 1.75 &&
      Math.abs((b.y0 + b.y1 - top - bottom) / 2) <= ls * 0.28;
    const legacyPair = bh >= ls * 1.5 && bh <= ls * 2.6 && bw <= ls * 1.2;
    if (b.x0 >= cursor && b.x0 <= cursor + ls * 1.6 && (centredPair || legacyPair)) {
      taken.add(b.id);
      break;
    }
  }

  // Rests: small solid rectangles hanging below or sitting on a staff line.
  const rests: RecognizedNote[] = [];
  for (const b of blobs) {
    if (taken.has(b.id)) continue;
    const bh = b.y1 - b.y0 + 1;
    const bw = b.x1 - b.x0 + 1;
    const fill = b.ink / (bh * bw);
    const cy = (b.y0 + b.y1) / 2;
    const nearLine2 = Math.abs(cy - (staff.lines[1] + ls * 0.3)) < ls * 0.35;
    const nearLine3 = Math.abs(cy - (staff.lines[2] - ls * 0.3)) < ls * 0.35;
    const quarterRest = bw >= ls * 0.91 && bw <= ls * 1.34 &&
      bh >= ls * 2.65 && bh <= ls * 3.18 && Math.abs(cy - staff.lines[2]) <= ls * 0.23 &&
      fill >= 0.24 && fill <= 0.50;
    if (quarterRest || (bw >= ls * 0.6 && bw <= ls * 1.6 && bh >= ls * 0.38 && bh <= ls * 0.72 && fill >= 0.8 && (nearLine2 || nearLine3))) {
      rests.push({
        pitch: 0,
        beats: quarterRest ? 1 : nearLine2 ? 4 : 2,
        x: (b.x0 + b.x1) / 2,
        y: cy,
        staff: staffIndex,
        rest: true,
      });
      taken.add(b.id);
    }
  }

  // Noteheads: small blobs; taller/wider groups get template matching.
  const heads: { x: number; y: number; hollow: boolean; wide: boolean; beats?: number }[] = [];
  const pushHead = (x: number, y: number, hollow: boolean, wide: boolean, beats?: number) => {
    for (const o of heads) {
      const dx = o.x - x;
      const dy = o.y - y;
      if (dx * dx + dy * dy * 4 < (ls * 0.55) * (ls * 0.55)) return;
    }
    heads.push({ x, y, hollow, wide, beats });
  };
  for (const b of blobs) {
    if (taken.has(b.id)) continue;
    const bh = b.y1 - b.y0 + 1;
    const bw = b.x1 - b.x0 + 1;
    if ((b.x0 + b.x1) / 2 < clefEnd) continue; // clef material, by position
    if (bh < ls * 0.34 || bw < ls * 0.3) continue;
    const cy = (b.y0 + b.y1) / 2;
    if (cy < top - ls * 2.9 || cy > bottom + ls * 2.9) continue;
    const fill = b.ink / (bh * bw);
    if (bw <= ls * 2.05 && bh <= ls * 1.55) {
      const hollow = fill < 0.62;
      pushHead((b.x0 + b.x1) / 2, cy, hollow, hollow && bw > ls * 1.15);
      taken.add(b.id);
    } else if (bw > ls * 0.9 && bh > ls * 1.1) {
      // stemmed note, beam group or chord stack: find heads inside by template
      for (const head of matchHeads(b, bin, w, ry0, label, ls)) {
        pushHead(head.x, head.y, head.hollow, false, head.beats);
      }
      taken.add(b.id);
    }
  }
  for (const rest of rests) notes.push(rest);
  heads.sort((a, b) => a.x - b.x);

  // Accidentals left over: tall narrow glyphs just left of a notehead.
  const alters = new Map<string, number>();
  const altKey = (x: number, y: number) => `${Math.round(x)}:${Math.round(y)}`;
  const pendingAcc: Blob[] = [];
  for (const b of blobs) {
    if (taken.has(b.id)) continue;
    const bh = b.y1 - b.y0 + 1;
    const bw = b.x1 - b.x0 + 1;
    const cy = (b.y0 + b.y1) / 2;
    if (bw > ls * 1.0 || bh < ls * 1.35 || bh > ls * 3.4) continue;
    if (cy < top - ls * 1.6 || cy > bottom + ls * 1.6) continue;
    pendingAcc.push(b);
  }
  for (const acc of pendingAcc) {
    let best: { x: number; y: number; d: number } | null = null;
    for (const head of heads) {
      const d = head.x - (acc.x1 + 1);
      const dy = Math.abs(head.y - (acc.y0 + acc.y1) / 2);
      if (d >= -ls * 0.15 && d <= ls * 1.25 && dy <= ls * 0.75) {
        if (!best || d + dy < best.d) best = { x: head.x, y: head.y, d: d + dy };
      }
    }
    if (!best) continue;
    const kind = accidentalKind(acc, bin, w, ry0, label, ls);
    alters.set(altKey(best.x, best.y), kind === "flat" ? -1 : kind === "sharp" ? 1 : 0);
    taken.add(acc.id);
  }

  // Pitches: staff position -> diatonic letter -> key signature / accidental.
  const base = TOP_LINE_D[staff.clef];
  for (const head of heads) {
    // pos counts half-line steps up from the top line (negative below it) and
    // diatonic indices rise upward too: treble top F5 (38) down to E4 is 30.
    const pos = Math.round((top - head.y) / (ls / 2));
    const d = base + pos;
    const letter = LETTERS[((d % 7) + 7) % 7];
    const oct = Math.floor(d / 7);
    const override = alters.get(altKey(head.x, head.y));
    const alter = override !== undefined ? override : staff.keySig[letter] ?? 0;
    const midi = 12 * (oct + 1) + SEMI[((d % 7) + 7) % 7] + alter;
    notes.push({
      pitch: Math.min(108, Math.max(21, midi)),
      beats: head.beats ?? 1,
      x: head.x,
      y: head.y,
      staff: staffIndex,
      hollow: head.hollow || undefined,
      wide: head.wide || undefined,
      alter: override,
    });
  }
}

/** Sharps or flats? Try both standard position orders, keep the better fit. */
function classifyKeyRun(staff: RecognizedStaff, glyphs: Blob[], bin: Uint8Array, w: number, ry0: number, label: Int32Array): { sharps: number; flats: number } {
  if (!glyphs.length) return { sharps: 0, flats: 0 };
  const ls = staff.ls;
  const top = staff.lines[0];
  const posOf = (b: Blob, flat: boolean) => {
    const cy = (b.y0 + b.y1) / 2 + (flat ? ls * 0.22 : 0);
    return Math.round((cy - top) / (ls / 2));
  };
  let sharpErr = 0;
  let flatErr = 0;
  glyphs.forEach((b, i) => {
    const sp = SHARP_POS[staff.clef][i] ?? SHARP_POS[staff.clef][SHARP_POS[staff.clef].length - 1] + i;
    const fp = FLAT_POS[staff.clef][i] ?? FLAT_POS[staff.clef][FLAT_POS[staff.clef].length - 1] + i;
    sharpErr += Math.abs(posOf(b, false) - sp);
    flatErr += Math.abs(posOf(b, true) - fp);
  });
  const shape = glyphs.map((b) => accidentalKind(b, bin, w, ry0, label, ls));
  const shapeSharps = shape.filter((k) => k === "sharp").length;
  const shapeFlats = shape.filter((k) => k === "flat").length;
  if (shapeSharps > shapeFlats || (shapeSharps === shapeFlats && sharpErr <= flatErr)) {
    return { sharps: Math.min(7, glyphs.length), flats: 0 };
  }
  return { sharps: 0, flats: Math.min(7, glyphs.length) };
}

function applyKeySig(staff: RecognizedStaff, run: { sharps: number; flats: number }) {
  staff.sharps = run.sharps;
  staff.flats = run.flats;
  const order = run.sharps > 0 ? SHARP_POS[staff.clef] : FLAT_POS[staff.clef];
  const count = run.sharps + run.flats;
  for (let i = 0; i < count; i++) {
    const pos = order[i];
    const d = TOP_LINE_D[staff.clef] - pos;
    staff.keySig[LETTERS[((d % 7) + 7) % 7]] = run.sharps > 0 ? 1 : -1;
  }
}

/** Shape classifier for one accidental glyph: sharp / flat / natural.
 * A flat's ink sits in its lower half (the bowl); a sharp is dense and even;
 * a natural is the sparsest of the three. */
function accidentalKind(b: Blob, bin: Uint8Array, w: number, ry0: number, label: Int32Array, ls: number): "sharp" | "flat" | "natural" {
  const bh = b.y1 - b.y0 + 1;
  const bw = b.x1 - b.x0 + 1;
  const mid = b.y0 + (bh >> 1);
  let lowerInk = 0;
  let upperInk = 0;
  let maxRowWidth = 0;
  for (let y = b.y0; y <= b.y1; y++) {
    let rowCount = 0;
    for (let x = b.x0; x <= b.x1; x++) {
      const id = label[(y - ry0) * w + x];
      if (id === b.id) {
        rowCount++;
        if (y > mid) lowerInk++;
        else upperInk++;
      }
    }
    if (rowCount > maxRowWidth) maxRowWidth = rowCount;
  }
  const fill = b.ink / (bh * bw);
  const lowerShare = lowerInk / Math.max(1, lowerInk + upperInk);
  void ls;
  if (lowerShare >= 0.62) return "flat";
  if (fill <= 0.34 && maxRowWidth < bw * 0.92) return "natural";
  return "sharp";
}

/** Find filled noteheads inside a tall/wide blob (beams, chord stacks) by
 * scanning ellipse templates over the glyph and keeping local maxima. */
function matchHeads(b: Blob, bin: Uint8Array, w: number, ry0: number, label: Int32Array, ls: number): { x: number; y: number; hollow: boolean; beats?: number }[] {
  const found: { x: number; y: number; score: number; hollow: boolean }[] = [];
  let a = ls * 0.52;
  let bb = ls * 0.34;
  // a thin rendering can binarize the head narrower than the nominal ellipse;
  // fit the template to the blob so small scales still find it
  const maxA = (b.x1 - b.x0 + 1) / 2 - 0.5;
  const maxBb = (b.y1 - b.y0 + 1) / 2 - 0.5;
  if (maxA < a) a = Math.max(1.5, maxA);
  if (maxBb < bb) bb = Math.max(1, maxBb);
  const full = Math.PI * a * bb;
  // integer scan positions: typed-array reads with fractional indices come
  // back undefined, so every template centre must land on whole pixels
  const step = Math.max(1, Math.round(ls * 0.22));
  for (let cy = Math.round(b.y0 + bb); cy <= b.y1 - bb + 1; cy += step) {
    for (let cx = Math.round(b.x0 + a); cx <= b.x1 - a + 1; cx += step) {
      let ink = 0;
      let coreInk = 0;
      let coreArea = 0;
      for (let dy = -Math.ceil(bb); dy <= Math.ceil(bb); dy++) {
        const wx = a * Math.sqrt(Math.max(0, 1 - (dy * dy) / (bb * bb)));
        for (let dx = -Math.ceil(wx); dx <= Math.ceil(wx); dx++) {
          if ((dx * dx) / (a * a) + (dy * dy) / (bb * bb) > 1) continue;
          const id = label[(cy + dy - ry0) * w + cx + dx];
          const hit = id === b.id && bin[(cy + dy) * w + cx + dx];
          if (hit) ink++;
          if (Math.abs(dx) < a * 0.3 && Math.abs(dy) < bb * 0.3) {
            coreArea++;
            if (hit) coreInk++;
          }
        }
      }
      if (ink >= full * 0.5) found.push({ x: cx, y: cy, score: ink, hollow: coreInk < coreArea * 0.3 });
    }
  }
  recDebug.mhBlobs.push([b.x0, b.y0, b.x1, b.y1, found.length, 0]);
  for (const f of found) recDebug.mhAll.push([b.x0, b.y0, Math.round(f.x), Math.round(f.y), Math.round(f.score), f.hollow ? 1 : 0]);
  found.sort((p, q) => q.score - p.score);
  const kept: typeof found = [];
  for (const f of found) {
    if (!kept.some((k) => (k.x - f.x) ** 2 + (2 * (k.y - f.y)) ** 2 < (ls * 0.6) ** 2)) kept.push(f);
  }
  // A staff line removed through a notehead leaves the template two
  // half-matches (above and below the cut) that both survive the radius above.
  // Two kept matches nearer than half a head cannot be two real heads: a
  // chord's heads overlap, so the rows between them stay inked in the
  // component, while a line-cut head has a removed gap there. When the
  // between-rows are mostly gone, re-centre one head on the ink.
  for (let i = 0; i < kept.length; i++) {
    for (let j = i + 1; j < kept.length; j++) {
      const p = kept[i];
      const q = kept[j];
      if (Math.abs(p.x - q.x) > ls * 0.5) continue;
      const dy = Math.abs(p.y - q.y);
      if (dy === 0 || dy > ls * 0.62) continue;
      // Two centres in the same column closer than half a head apart cannot
      // be two real heads: a written second on one stem is drawn side by side
      // (its heads sit on opposite sides of the stem, so their x differs by
      // about a head width, past the dx cut above), and a third's heads sit a
      // full line spacing apart, past the dy cut. What remains is one head
      // the removed staff line split; re-centre it on the ink.
      const s = p.score + q.score;
      kept.splice(j, 1);
      kept.splice(i, 1, {
        x: (p.x * p.score + q.x * q.score) / s,
        y: (p.y * p.score + q.y * q.score) / s,
        score: Math.max(p.score, q.score) * 1.7,
        hollow: p.hollow || q.hollow,
      });
      j--;
    }
  }
  // A printed hollow head on a single stem can have too little ink for
  // the filled ellipse. Recover it only when one end of a narrow stemmed
  // component has a solid outline with a clear enclosed gap.
  const bw = b.x1 - b.x0 + 1;
  const bh = b.y1 - b.y0 + 1;
  if (kept.length <= 1 && bw >= ls * 0.95 && bw <= ls * (Math.abs(recDebug.deskewAngle) >= 0.1 ? 1.7 : 1.45) &&
      bh >= ls * 2.6 && bh <= ls * 4.6) {
    const rows: { x: number; y: number; score: number }[] = [];
    for (let y = b.y0; y <= b.y1; y++) {
      if (y - b.y0 > ls * 0.9 && b.y1 - y > ls * 0.9) continue;
      let l = b.x1, r = b.x0, hits = 0;
      for (let x = b.x0; x <= b.x1; x++) {
        if (label[(y - ry0) * w + x] !== b.id) continue;
        l = Math.min(l, x); r = Math.max(r, x); hits++;
      }
      const span = r - l + 1;
      if (span >= ls * 0.8 && span - hits >= ls * 0.25 && hits >= 2) {
        rows.push({ x: (l + r) / 2, y, score: span - hits });
      }
    }
    const topRows = rows.filter((r) => r.y - b.y0 <= ls * 0.9);
    const bottomRows = rows.filter((r) => b.y1 - r.y <= ls * 0.9);
    const group = topRows.length > bottomRows.length ? topRows : bottomRows;
    const other = group === topRows ? bottomRows : topRows;
    if (group.length >= Math.max(2, ls * 0.14) && other.length === 0) {
      const sum = group.reduce((acc, r) => acc + r.score, 0);
      kept.splice(0, kept.length, {
        x: group.reduce((acc, r) => acc + r.x * r.score, 0) / sum,
        y: group.reduce((acc, r) => acc + r.y * r.score, 0) / sum,
        score: sum,
        hollow: true,
      });
    }
  }
  const beam = detectBeam(b, w, ry0, label, ls);
  // Thick sloped beams look like a row of filled ellipses to the
  // notehead matcher. Suppress the band only when it connects stems.
  const heads = beam ? kept.filter((f) => Math.abs(f.y - beam.y - beam.slope * (f.x - b.x0)) > ls * 0.95) : kept;
  for (const f of heads) recDebug.mhBlobs.push([Math.round(f.x), Math.round(f.y), 0, 0, 0, 1]);
  return heads.map((k) => ({ x: k.x, y: k.y, hollow: k.hollow, beats: beam?.beats }));
}


/** Find a long, thick connected beam near a component's top or bottom.
 *  The short footprint test rules out ordinary staff fragments and chords. */
function detectBeam(b: Blob, w: number, ry0: number, label: Int32Array, ls: number) {
  const width = b.x1 - b.x0 + 1, height = b.y1 - b.y0 + 1;
  if (width < ls * 2.7 || height < ls * 2.4) return null;
  const needed = width * 0.58;
  const stride = Math.max(1, Math.floor(ls * 0.12));
  const ink = (x: number, y: number) => y >= b.y0 && y <= b.y1 && label[(y - ry0) * w + x] === b.id;
  const coverage = (y: number, slope: number) => {
    let score = 0;
    for (let dx = 0; dx < width; dx += stride) {
      const yy = Math.round(y + slope * dx), x = b.x0 + dx;
      if (ink(x, yy - stride) && ink(x, yy) && ink(x, yy + stride)) score += stride;
    }
    return score;
  };
  let best: { y: number; slope: number; score: number } | null = null;
  for (let iy = -8; iy <= 8; iy++) {
    const slope = iy * 0.04;
    for (let y = Math.floor(b.y0 - ls); y <= Math.ceil(b.y1 + ls); y += stride) {
      const mid = y + slope * width / 2;
      if (Math.min(Math.abs(mid - b.y0), Math.abs(mid - b.y1)) > ls * 1.2) continue;
      const score = coverage(y, slope);
      if (score >= needed && (!best || score > best.score)) best = { y, slope, score };
    }
  }
  if (!best) return null;
  let double = false;
  for (let delta = Math.round(ls * 0.50); delta <= Math.round(ls * 0.95); delta++) {
    for (const direction of [-1, 1]) {
      const y = best.y + delta * direction;
      if (coverage(y, best.slope) >= needed &&
          coverage(Math.round((best.y + y) / 2), best.slope) < width * 0.38) double = true;
    }
  }
  return { ...best, beats: double ? 0.25 : 0.5 };
}
