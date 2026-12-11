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

export function recognize(canvas: HTMLCanvasElement, onStage?: (stage: number) => void): RecognizeOutcome {
  const ctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
  const { width: w, height: h } = canvas;
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const gray = new Uint8Array(w * h);
  let sum = 0;
  for (let i = 0, p = 0; i < d.length; i += 4, p += 1) {
    const g = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
    gray[p] = g;
    sum += g;
  }
  const mean = sum / (w * h);
  let variance = 0;
  for (let p = 0; p < gray.length; p += 1) {
    const diff = gray[p] - mean;
    variance += diff * diff;
  }
  const std = Math.sqrt(variance / (w * h));
  const threshold = mean + 0.1 * std;
  const dark = new Uint8Array(w * h);
  for (let p = 0; p < gray.length; p += 1) dark[p] = gray[p] < threshold ? 1 : 0;

  onStage?.(1);

  // Rows whose dark share exceeds 35% are staff-line rows; group them into
  // runs (one run = one printed line), then runs into 5-line staves.
  const rowDark = new Int32Array(h);
  for (let y = 0; y < h; y += 1) {
    let count = 0;
    const base = y * w;
    for (let x = 0; x < w; x += 1) count += dark[base + x];
    rowDark[y] = count;
  }
  const lineRows: number[] = [];
  for (let y = 0; y < h; y += 1) if (rowDark[y] > 0.35 * w) lineRows.push(y);
  const runs: Array<{ y0: number; y1: number }> = [];
  for (const y of lineRows) {
    const last = runs[runs.length - 1];
    if (last && y - last.y1 <= 2) last.y1 = y;
    else runs.push({ y0: y, y1: y });
  }
  const centers = runs.map((r) => (r.y0 + r.y1) / 2);
  const staves: Staff[] = [];
  let group: number[] = [];
  for (let i = 0; i < centers.length; i += 1) {
    if (group.length === 0) {
      group.push(i);
      continue;
    }
    const gap = centers[i] - centers[group[group.length - 1]];
    if (gap > 0.008 * w && gap < 0.035 * w) {
      group.push(i);
    } else {
      if (group.length === 5) staves.push(makeStaff(group, centers, runs));
      group = [i];
    }
  }
  if (group.length === 5) staves.push(makeStaff(group, centers, runs));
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
        if (extent <= thickness * 2.5) {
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
