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
  staffBlobs: [] as number[],
  staffHeads: [] as number[],
  staffRests: [] as number[],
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
  let bestAngle = 0;
  let bestScore = -1;
  for (let deg = -2.5; deg <= 2.5; deg += 0.5) {
    const dy = Math.tan((deg * Math.PI) / 180) * ds;
    const rows = new Float64Array(dh + Math.ceil(Math.abs(dy) * dw) + 2);
    for (let y = 0; y < dh; y++) {
      for (let x = 0; x < dw; x++) {
        if (down[y * dw + x]) {
          const ty = Math.round(y + dy * x);
          if (ty >= 0 && ty < rows.length) rows[ty] += 1;
        }
      }
    }
    let score = 0;
    for (let i = 0; i < rows.length; i++) score += rows[i] * rows[i];
    if (score > bestScore) {
      bestScore = score;
      bestAngle = deg;
    }
  }
  if (Math.abs(bestAngle) < 0.25) return bin;
  const tan = Math.tan((bestAngle * Math.PI) / 180);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!bin[y * w + x]) continue;
      const ty = Math.round(y - tan * (x - w / 2));
      if (ty >= 0 && ty < h) out[ty * w + x] = 1;
    }
  }
  return out;
}

type StaffRun = { y0: number; y1: number; center: number; x0: number; x1: number };

function findStaffRuns(bin: Uint8Array, w: number, h: number): StaffRun[] {
  const runs: StaffRun[] = [];
  let y = 0;
  const minX = Math.floor(w * 0.04);
  const maxX = Math.ceil(w * 0.97);
  while (y < h) {
    if (!rowInk(bin, w, y, minX, maxX)) {
      y++;
      continue;
    }
    const start = y;
    while (y < h && rowInk(bin, w, y, minX, maxX)) y++;
    const span = y - start;
    if (span <= Math.max(3, w / 220)) {
      // measure this run's x extent on its middle row
      const mid = start + (span >> 1);
      let x0 = -1;
      let x1 = -1;
      let count = 0;
      for (let x = minX; x < maxX; x++) {
        if (bin[mid * w + x]) {
          if (x0 < 0) x0 = x;
          x1 = x;
          count++;
        }
      }
      if (count > w * 0.35) runs.push({ y0: start, y1: y, center: (start + y - 1) / 2, x0, x1 });
    }
  }
  return runs;
}

function rowInk(bin: Uint8Array, w: number, y: number, x0: number, x1: number): boolean {
  let count = 0;
  for (let x = x0; x < x1; x++) {
    if (bin[y * w + x]) count++;
  }
  return count > (x1 - x0) * 0.35;
}

export function recognizeCanvas(canvas: HTMLCanvasElement, onStage?: (stage: number) => void): CanvasRecognition {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return { staves: [], systems: [], notes: [], width: w, height: h };
  const gray = toGray(ctx.getImageData(0, 0, w, h).data, w, h);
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
  recDebug.staffHeads = [];
  recDebug.staffRests = [];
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
        staves.push({
          lines: five.map((r) => r.center),
          clef: "treble",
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
    staff.x0 = Math.max(0, staff.x0 - lsS);
    staff.x1 = Math.min(w - 1, staff.x1 + lsS);
    // Remove the staff lines: a line pixel goes when the column is thin there
    // (no ink directly above and below), so stems and noteheads survive.
    for (const run of five) {
      for (let x = staff.x0; x <= staff.x1; x++) {
        let above = false;
        let below = false;
        for (let d = 1; d <= 2; d++) {
          if (bin[(run.y0 - d) * w + x]) above = true;
          if (bin[(run.y1 + d) * w + x]) below = true;
        }
        if (!(above && below)) {
          for (let y = run.y0; y < run.y1; y++) bin[y * w + x] = 0;
        }
      }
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
        if (!bin[li] || label[li] >= 0) continue;
        const id = blobs.length;
        blobs.push({ x0: x, y0: y, x1: x, y1: y, ink: 0, id });
        label[li] = id;
        stack.push(li);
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
              const ni = (ny - ry0) * w + nx;
              if (bin[ni] && label[ni] < 0) {
                label[ni] = id;
                stack.push(ni);
              }
            }
          }
        }
      }
    }
    const usable = blobs.filter((b) => b.ink >= 10);
    classifyStaff(staff, usable, bin, w, ry0, label, notes, s, onStage);
    recDebug.staffBlobs[s] = usable.length;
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
  return { staves, systems, notes, width: w, height: h };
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

  // Clef: the first tall glyph at the staff's start.
  const byX = [...blobs].sort((a, b) => a.x0 - b.x0);
  let clefEnd = staff.x0 + ls * 1.2;
  for (const b of byX) {
    if (taken.has(b.id)) continue;
    const bh = b.y1 - b.y0 + 1;
    const bw = b.x1 - b.x0 + 1;
    if (b.x0 <= staff.x0 + ls * 5 && bh >= ls * 1.6 && bw <= ls * 2.2) {
      const cy = (b.y0 + b.y1) / 2;
      const mid = top + ls * 2;
      const treble = bh >= ls * 2.7 || b.y0 <= top - ls * 0.4;
      const bass = bh < ls * 2.7 && cy < mid + ls * 0.6 && b.y0 > top - ls * 0.6 && b.y0 < top + ls * 1.7;
      staff.clef = bass && !treble ? "bass" : "treble";
      taken.add(b.id);
      clefEnd = b.x1 + ls * 0.25;
      break;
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
    if (b.x0 >= cursor && b.x0 <= cursor + ls * 1.6 && bh >= ls * 1.5 && bh <= ls * 2.6 && bw <= ls * 1.2) {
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

  // Noteheads: small blobs; taller/wider groups get template matching.
  const heads: { x: number; y: number; hollow: boolean; wide: boolean }[] = [];
  const pushHead = (x: number, y: number, hollow: boolean, wide: boolean) => {
    for (const o of heads) {
      const dx = o.x - x;
      const dy = o.y - y;
      if (dx * dx + dy * dy * 4 < (ls * 0.55) * (ls * 0.55)) return;
    }
    heads.push({ x, y, hollow, wide });
  };
  for (const b of blobs) {
    if (taken.has(b.id)) continue;
    const bh = b.y1 - b.y0 + 1;
    const bw = b.x1 - b.x0 + 1;
    if (bh < ls * 0.34 || bh > ls * 1.8 || bw < ls * 0.3) continue;
    const cy = (b.y0 + b.y1) / 2;
    if (cy < top - ls * 2.7 || cy > bottom + ls * 2.7) continue;
    const fill = b.ink / (bh * bw);
    if (bw <= ls * 2.05 && bh <= ls * 1.55) {
      const hollow = fill < 0.62;
      pushHead((b.x0 + b.x1) / 2, cy, hollow, hollow && bw > ls * 1.15);
      taken.add(b.id);
    } else if (bw > ls * 1.4 && bh > ls * 1.5) {
      for (const head of matchHeads(b, bin, w, ry0, label, ls)) {
        pushHead(head.x, head.y, head.hollow, false);
      }
      taken.add(b.id);
    } else if (bw > ls * 1.4 || bh > ls * 1.8) {
      // beam slab or lone stem cluster: try to find heads inside anyway
      for (const head of matchHeads(b, bin, w, ry0, label, ls)) {
        pushHead(head.x, head.y, head.hollow, false);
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
    const pos = Math.round((top - head.y) / (ls / 2));
    const d = base - pos;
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
    return Math.round((top - cy) / (ls / 2));
  };
  let sharpErr = 0;
  let flatErr = 0;
  glyphs.forEach((b, i) => {
    const p = posOf(b, false);
    const sp = SHARP_POS[staff.clef][i] ?? SHARP_POS[staff.clef][SHARP_POS[staff.clef].length - 1] + i;
    const fp = FLAT_POS[staff.clef][i] ?? FLAT_POS[staff.clef][FLAT_POS[staff.clef].length - 1] + i;
    sharpErr += Math.abs(p - sp);
    flatErr += Math.abs(p - posOf(b, true) - (fp - posOf(b, true)));
    void sp;
    void fp;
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
function matchHeads(b: Blob, bin: Uint8Array, w: number, ry0: number, label: Int32Array, ls: number): { x: number; y: number; hollow: boolean }[] {
  const found: { x: number; y: number; score: number; hollow: boolean }[] = [];
  const a = ls * 0.52;
  const bb = ls * 0.34;
  const full = Math.PI * a * bb;
  const step = Math.max(1, ls * 0.22);
  for (let cy = b.y0 + bb; cy <= b.y1 - bb + 1; cy += step) {
    for (let cx = b.x0 + a; cx <= b.x1 - a + 1; cx += step) {
      let ink = 0;
      let coreInk = 0;
      let coreArea = 0;
      for (let dy = -Math.ceil(bb); dy <= Math.ceil(bb); dy++) {
        const wx = a * Math.sqrt(Math.max(0, 1 - (dy * dy) / (bb * bb)));
        for (let dx = -Math.ceil(wx); dx <= Math.ceil(wx); dx++) {
          if ((dx * dx) / (a * a) + (dy * dy) / (bb * bb) > 1) continue;
          const id = label[(cy + dy - ry0) * w + cx + dx];
          const hit = id === b.id && bin[(cy + dy - ry0) * w + cx + dx];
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
  found.sort((p, q) => q.score - p.score);
  const kept: typeof found = [];
  for (const f of found) {
    if (!kept.some((k) => (k.x - f.x) ** 2 + (2 * (k.y - f.y)) ** 2 < (ls * 0.6) ** 2)) kept.push(f);
  }
  return kept.map((k) => ({ x: k.x, y: k.y, hollow: k.hollow }));
}
