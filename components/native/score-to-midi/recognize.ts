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
  headComps: [] as number[][],
  walls: [] as number[][],
  scanBest: [] as number[][],
  clefEnd: 0,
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
  // Coverage thresholds follow the page's scale: a small render has thin,
  // antialiased lines and more interruptions (beams, slurs, hairline gaps),
  // so it cannot reach the ink share a large engraving can. The thick-run
  // filter below still removes text rows and bars that slip in at the low
  // end, so a relaxed threshold here costs no false lines.
  const cover = w >= 2400 ? 0.3 : w >= 1600 ? 0.26 : 0.2;
  const need = Math.max(4, cw * cover);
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
      if (count > cw * (cover + 0.05) && x1 - x0 > cw * 0.35) runs.push({ y0: start, y1: y, center: (start + y - 1) / 2, x0, x1 });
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
    // A group survives one missing line: the gap where a line dropped out is
    // about twice the spacing, and buildStaff below interpolates it.
    if (gap > ls * 0.55 && gap < ls * 2.05) {
      group.push(run);
    } else {
      flushGroup(group);
      group = [run];
    }
  }
  flushGroup(group);

  // Build one staff from the group's leading runs. Engraved pages regularly
  // lose a staff line (a hairline stroke, a fold, antialiasing at small
  // scale) and sometimes show a doubled edge, so the window may hold 4-6
  // runs: each of the five nominal line centres snaps to the nearest run,
  // missing lines are interpolated from their neighbours and uneven spacing
  // up to ~40% is tolerated. The hypothesis whose first run sits one line
  // down (a lost top line) competes with the plain one; the better match wins.
  function buildStaff(cand: StaffRun[]): { lines: StaffRun[]; ls: number; consumed: number } | null {
    let best: { lines: StaffRun[]; ls: number; consumed: number; matched: number; err: number } | null = null;
    for (let size = Math.min(6, cand.length); size >= 4; size--) {
      const win = cand.slice(0, size);
      const spacings: number[] = [];
      for (let i = 1; i < win.length; i++) {
        const s = win[i].center - win[i - 1].center;
        if (s > ls * 0.5 && s < ls * 1.55) spacings.push(s);
      }
      if (spacings.length < win.length - 3) continue;
      spacings.sort((a, b) => a - b);
      const mean = spacings[spacings.length >> 1];
      if (mean < ls * 0.6 || mean > ls * 1.6) continue;
      for (const baseOff of [0, -mean]) {
        const base = win[0].center + baseOff;
        const snapped: (StaffRun | null)[] = [];
        let li = 0;
        let err = 0;
        for (let k = 0; k < 5; k++) {
          const target = base + k * mean;
          let bestI = -1;
          let bestD = Infinity;
          for (let i = li; i < win.length; i++) {
            const d = Math.abs(win[i].center - target);
            if (d < bestD) {
              bestD = d;
              bestI = i;
            }
          }
          if (bestI >= 0 && bestD <= mean * 0.42) {
            snapped.push(win[bestI]);
            err += bestD;
            li = bestI + 1;
          } else {
            snapped.push(null);
          }
        }
        const matched = snapped.filter(Boolean).length;
        if (matched < 4) continue;
        if (best && (matched < best.matched || (matched === best.matched && err >= best.err))) continue;
        const lines: StaffRun[] = [];
        for (let k = 0; k < 5; k++) {
          const hit = snapped[k];
          if (hit) {
            lines.push(hit);
            continue;
          }
          let pI = k - 1;
          let nI = k + 1;
          while (pI >= 0 && !snapped[pI]) pI--;
          while (nI < 5 && !snapped[nI]) nI++;
          const p = (pI >= 0 ? snapped[pI] : snapped[nI]) as StaffRun;
          const q = (nI < 5 ? snapped[nI] : snapped[pI]) as StaffRun;
          const t = pI >= 0 && nI < 5 ? (k - pI) / (nI - pI) : 1;
          const thick = Math.max(1, Math.round((p.y1 - p.y0 + (q.y1 - q.y0)) / 2));
          const center = p.center + (q.center - p.center) * t;
          const y0 = Math.max(0, Math.round(center - thick / 2));
          lines.push({
            y0,
            y1: Math.min(h, y0 + thick),
            center,
            x0: Math.max(0, Math.round(p.x0 + (q.x0 - p.x0) * t)),
            x1: Math.min(w - 1, Math.round(p.x1 + (q.x1 - p.x1) * t)),
          });
        }
        const width = Math.min(...lines.map((r) => r.x1)) - Math.max(...lines.map((r) => r.x0));
        if (width <= mean * 7) continue;
        best = { lines, ls: mean, consumed: li, matched, err };
      }
    }
    return best ? { lines: best.lines, ls: best.ls, consumed: best.consumed } : null;
  }

  function flushGroup(g: StaffRun[]) {
    while (g.length >= 4) {
      const built = buildStaff(g);
      if (built) {
        staffRuns.push(built.lines);
        g = g.slice(built.consumed);
        recDebug.staffLines.push(built.lines.map((r) => r.center));
        staves.push({
          clef: "treble",
          lines: built.lines.map((r) => r.center),
          keySig: {},
          sharps: 0,
          flats: 0,
          x0: Math.max(...built.lines.map((r) => r.x0)),
          x1: Math.min(...built.lines.map((r) => r.x1)),
          barlines: [],
          ls: built.ls,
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
    staff.x0 = Math.max(0, staff.x0 - lsS);
    staff.x1 = Math.min(w - 1, staff.x1 + lsS);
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
          const ya = run.y0 - d;
          const yb = run.y1 + d;
          // Bounds-guard both probes: a line at the page edge must not index
          // a negative row or a row past the end (which reads a neighbouring
          // row's ink and wrongly marks the column as crossed by a glyph).
          if (!above && ya >= 0 && bin[ya * w + x]) above = true;
          if (!below && yb <= h - 1 && bin[yb * w + x]) below = true;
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
    if (bh >= ls * 3.4 && bw <= ls * 0.5 && b.y0 <= top + ls * 0.3 && b.y1 >= bottom - ls * 0.3) {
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
  // A bass clef's two dots are small (far under ls*1.2 tall) and sit at its
  // right; a treble clef's lower loop can fragment the same way. Neither may
  // reach the head stage, so the clef zone always reaches past them.
  clefEnd = Math.max(clefEnd, staff.x0 + ls * 2.4);
  if (clefBlob) {
    clefEnd = Math.max(clefEnd, clefBlob.x1 + ls * 0.3);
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

  // Time signature: a stacked pair of digits (or one merged tall glyph),
  // taller than wide, right after the clef. Both digits are taken, not just
  // the first — the second would otherwise pass the head size gate and be
  // read as a hollow notehead on the beat.
  let timeEnd = -1;
  for (const b of byX) {
    if (taken.has(b.id)) continue;
    const bh = b.y1 - b.y0 + 1;
    const bw = b.x1 - b.x0 + 1;
    if (b.x0 > staff.x0 + ls * 16) break;
    if (b.x0 >= cursor && b.x0 <= cursor + ls * 1.6 && bw <= ls * 1.3) {
      if (bh >= ls * 1.5 && bh <= ls * 2.6) {
        taken.add(b.id);
        for (const b2 of byX) {
          if (taken.has(b2.id)) continue;
          const bh2 = b2.y1 - b2.y0 + 1;
          const bw2 = b2.x1 - b2.x0 + 1;
          if (b2.x0 <= cursor + ls * 1.6 && bw2 <= ls * 1.3 && bh2 >= ls * 0.9 &&
              b2.y0 >= b.y0 - ls * 0.15 && b2.y1 > b.y1 - ls * 0.6 &&
              Math.min(b2.x1, b.x1) - Math.max(b2.x0, b.x0) >= -ls * 0.4) {
            taken.add(b2.id);
            break;
          }
        }
        timeEnd = b.x1;
        break;
      }
      if (bh > ls * 2.6) {
        taken.add(b.id);
        timeEnd = b.x1;
        break;
      }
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
    if (bw >= ls * 0.6 && bw <= ls * 1.6 && bh >= ls * 0.38 && bh <= ls * 0.72 && fill >= 0.8 && (nearLine2 || nearLine3)) {
      rests.push({
        pitch: 0,
        beats: nearLine2 ? 4 : 2,
        x: (b.x0 + b.x1) / 2,
        y: cy,
        staff: staffIndex,
        rest: true,
      });
      taken.add(b.id);
    }
  }

  // Noteheads: run-length morphology instead of blob templates. A filled
  // head is ink about a full staff space tall; beams, slurs, ledger-line
  // stubs and thin marks are well under two-thirds of a space, so a
  // vertical-run filter drops them while keeping heads, stems and hollow
  // outline walls. Components of that mask are classified by shape; only
  // stemmed heads and chord stacks (a head plus a thin stem) need the
  // ellipse template, run here on a mask that no longer contains beams.
  const heads: { x: number; y: number; hollow: boolean; wide: boolean }[] = [];
  const pushHead = (x: number, y: number, hollow: boolean, wide: boolean) => {
    for (const o of heads) {
      const dx = o.x - x;
      const dy = o.y - y;
      if (dx * dx + dy * dy * 4 < (ls * 0.55) * (ls * 0.55)) return;
    }
    heads.push({ x, y, hollow, wide });
  };
  const rows = label.length / w;
  const ry1 = ry0 + rows - 1;
  const mx0 = Math.max(0, Math.round(staff.x0));
  const mx1 = Math.min(w - 1, Math.round(staff.x1));
  const rw = mx1 - mx0 + 1;
  // Erosion-compensated: binarize erodes ~1px per side, so a filled head
  // that is 0.7*ls tall measures ~0.7*ls-2 on small staffs. At ls=16 the
  // old max(4, 0.6*ls)=10 dropped every head (measured 9-10) and the
  // sample recognized as 0-2 notes. Beams (0.5*ls thick, eroded) still
  // stay under this threshold at every size.
  const vTh = Math.max(3, Math.round(ls * 0.6) - 2);
  const tall = new Uint8Array(rw * rows);
  for (let x = mx0; x <= mx1; x++) {
    let run = 0;
    for (let y = ry0; y <= ry1; y++) {
      if (bin[y * w + x]) run++;
      else {
        if (run >= vTh) for (let k = y - run; k < y; k++) tall[(k - ry0) * rw + (x - mx0)] = 1;
        run = 0;
      }
    }
    if (run >= vTh) for (let k = ry1 - run + 1; k <= ry1; k++) tall[(k - ry0) * rw + (x - mx0)] = 1;
  }
  const seen = new Uint8Array(rw * rows);
  const comps: { x0: number; y0: number; x1: number; y1: number; ink: number; cx: number; cy: number }[] = [];
  const tstack: number[] = [];
  for (let i = 0; i < tall.length; i++) {
    if (!tall[i] || seen[i]) continue;
    tstack.length = 0;
    tstack.push(i);
    seen[i] = 1;
    let bx0 = i % rw;
    let bx1 = bx0;
    let by0 = Math.floor(i / rw);
    let by1 = by0;
    let ink = 0;
    let sx = 0;
    let sy = 0;
    while (tstack.length) {
      const p = tstack.pop() as number;
      const px = p % rw;
      const py = Math.floor(p / rw);
      ink++;
      sx += px;
      sy += py;
      if (px < bx0) bx0 = px;
      if (px > bx1) bx1 = px;
      if (py < by0) by0 = py;
      if (py > by1) by1 = py;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = py + dy;
        if (ny < 0 || ny >= rows) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = px + dx;
          if (nx < 0 || nx >= rw) continue;
          const q = ny * rw + nx;
          if (tall[q] && !seen[q]) {
            seen[q] = 1;
            tstack.push(q);
          }
        }
      }
    }
    comps.push({ x0: bx0 + mx0, y0: by0 + ry0, x1: bx1 + mx0, y1: by1 + ry0, ink, cx: mx0 + sx / ink, cy: ry0 + sy / ink });
  }
  const walls: { x: number; y: number; w: number }[] = [];
  const stems: { cx: number; y0: number; y1: number }[] = [];
  recDebug.clefEnd = clefEnd;
  for (const c of comps) {
    const bw = c.x1 - c.x0 + 1;
    const bh = c.y1 - c.y0 + 1;
    recDebug.headComps.push([Math.round(c.cx), Math.round(c.cy), c.x0, c.y0, c.x1, c.y1, bw, bh, c.ink]);
    // Clef material, by position — but a note's thin outline walls are
    // head-sized, not tall like clef strokes, and the first note of a staff
    // can sit close enough to the clef to fall inside clefEnd.
    if (c.cx < clefEnd && !(bw <= ls * 0.55 && bh <= ls * 1.6)) continue;
    if (c.cy < top - ls * 2.9 || c.cy > bottom + ls * 2.9) continue;
    if (bw <= ls * 0.5 && bh >= ls * 1.2) { stems.push(c); continue; } // stem or barline
    // Accidentals, key-signature digits and time-signature digits are tall
    // and narrow; they are classified below, never as heads.
    if (bw <= ls * 1.1 && bh >= ls * 1.35 && bh <= ls * 3.6) continue;
    const fill = c.ink / (bw * bh);
    if (bw <= ls * 2.2 && bh <= ls * 1.6) {
      if (bw <= ls * 0.55) {
        // The vertical-run mask can leave just the dense central columns
        // of a filled head. Unlike thin hollow walls, these stand alone;
        // exclude the clef region where curls can leave similar fragments.
        if (c.cx >= clefEnd && fill >= 0.68 && bw >= Math.max(5, ls * 0.3) && bh >= ls * 0.5) {
          pushHead(c.cx, c.cy, false, false);
          continue;
        }
        // A staff line removed through a hollow head's hole leaves the two
        // outline walls as separate thin fragments; pair them into one head.
        walls.push({ x: c.cx, y: c.cy, w: bw });
        recDebug.walls.push([Math.round(c.cx), Math.round(c.cy), bw]);
        continue;
      }
      pushHead(c.cx, c.cy, fill < 0.62, fill < 0.62 && bw > ls * 1.15);
    } else {
      // Stemmed head or chord stack.
      for (const f of scanHeads(c, tall, rw, ry0, ls)) pushHead(f.x, f.y, f.hollow, false);
    }
  }
  walls.sort((p, q) => p.x - q.x);
  for (let i = 0; i < walls.length; i++) {
    let pair = -1;
    let bestD = Infinity;
    for (let j = i + 1; j < walls.length; j++) {
      const d = Math.abs(walls[j].x - walls[i].x);
      if (d > ls * 1.7) break;
      if (Math.abs(walls[j].y - walls[i].y) <= ls * 0.45 && d < bestD) {
        bestD = d;
        pair = j;
      }
    }
    if (pair < 0) continue;
    const p = walls[i];
    const q = walls[pair];
    pushHead((p.x + q.x) / 2, (p.y + q.y) / 2, true, Math.abs(q.x - p.x) > ls * 1.15);
    walls.splice(pair, 1);
    walls.splice(i, 1);
    i--;
  }
  // A hollow half note whose far arc merged into its own stem leaves one
  // outline wall and no partner; recover the head from that wall and the
  // stem beside it (the stem attaches to one side of the head, at about a
  // head width away, vertically level with it).
  for (const p of walls) {
    const stem = stems.find(
      (s) =>
        Math.abs(s.cx - p.x) >= ls * 0.8 &&
        Math.abs(s.cx - p.x) <= ls * 1.7 &&
        p.y >= s.y0 - ls * 0.2 &&
        p.y <= s.y1 + ls * 0.2,
    );
    if (!stem) continue;
    pushHead((p.x + stem.cx) / 2, p.y, true, Math.abs(stem.cx - p.x) > ls * 1.15);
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
      if (d >= -ls * 0.15 && d <= ls * 0.95 && dy <= ls * 0.75) {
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
      beats: 1,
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

/** Ellipse-template scan inside one tall component (a stemmed head or a
 * chord stack). It runs on the vertical-run mask, where beams are already
 * gone, so a seed must cover at least half the template with real ink and
 * cannot land on a bar. A hollow centre marks the head hollow. */
function scanHeads(
  c: { x0: number; y0: number; x1: number; y1: number },
  mask: Uint8Array,
  rw: number,
  ry0: number,
  ls: number,
): { x: number; y: number; hollow: boolean }[] {
  const found: { x: number; y: number; score: number; hollow: boolean }[] = [];
  const a = ls * 0.52;
  const bb = ls * 0.34;
  const full = Math.PI * a * bb;
  const step = Math.max(1, Math.round(ls * 0.18));
  const coreA = a * 0.3;
  const coreB = bb * 0.3;
  let maxInk = 0;
  let bestSeed = "";
  for (let cy = Math.round(c.y0 + bb); cy <= c.y1 - bb + 1; cy += step) {
    for (let cx = Math.round(c.x0 + a); cx <= c.x1 - a + 1; cx += step) {
      let ink = 0;
      let coreInk = 0;
      let coreArea = 0;
      const ry = Math.ceil(bb);
      for (let dy = -ry; dy <= ry; dy++) {
        const wx = a * Math.sqrt(Math.max(0, 1 - (dy * dy) / (bb * bb)));
        for (let dx = -Math.ceil(wx); dx <= Math.ceil(wx); dx++) {
          if ((dx * dx) / (a * a) + (dy * dy) / (bb * bb) > 1) continue;
          const mi = (cy + dy - ry0) * rw + cx + dx;
          if (mi < 0 || mi >= mask.length) continue;
          if (mask[mi]) ink++;
          if (Math.abs(dx) < coreA && Math.abs(dy) < coreB) {
            coreArea++;
            if (mask[mi]) coreInk++;
          }
        }
      }
      if (ink >= full * 0.5) found.push({ x: cx, y: cy, score: ink, hollow: coreInk < coreArea * 0.3 });
      if (ink > maxInk) { maxInk = ink; bestSeed = `${cx},${cy}`; }
    }
  }
  (recDebug as unknown as Record<string, unknown[]>).scanBest?.push([
    Math.round(c.x0), Math.round(c.y0), Math.round(c.x1), Math.round(c.y1),
    maxInk, Math.round(full), bestSeed]);
  found.sort((p, q) => q.score - p.score);
  const kept: typeof found = [];
  for (const f of found) {
    if (!kept.some((k) => (k.x - f.x) ** 2 + (2 * (k.y - f.y)) ** 2 < (ls * 0.6) ** 2)) kept.push(f);
  }
  return kept.map((k) => ({ x: k.x, y: k.y, hollow: k.hollow }));
}

