// timing.ts — from recognized noteheads to timed, two-hand notes.
//
// What keeps a converted melody from coming out garbled:
//  - Heads are events on the staff's x axis; heads at the same x group into
//    chords; rests take their engraved length.
//  - Barlines cut each system into measures. Every normalized measure lasts
//    the same number of beats (the median measure sum, snapped), so one
//    missed rest cannot stretch the rest of the page.
//  - On a grand staff the upper hand defines each measure's grid; the lower
//    hand's onsets are read off the shared x axis, so an accompaniment note
//    starts where it is printed, not where a wrong voice split put it.

import { LETTERS } from "./recognize";
import type { CanvasRecognition, RecognizedNote, RecognizedStaff, SystemInfo } from "./recognize";

const SEMI = [0, 2, 4, 5, 7, 9, 11]; // C D E F G A B

/** Spelling table for MIDI pitch classes (sharps preferred). */
const NOTE_INFO: Array<{ li: number; alter: number }> = [
  { li: 0, alter: 0 }, { li: 0, alter: 1 }, { li: 1, alter: 0 }, { li: 1, alter: 1 },
  { li: 2, alter: 0 }, { li: 3, alter: 0 }, { li: 3, alter: 1 }, { li: 4, alter: 0 },
  { li: 4, alter: 1 }, { li: 5, alter: 0 }, { li: 5, alter: 1 }, { li: 6, alter: 0 },
];

export type TimedNote = {
  id: number;
  pitch: number;
  beats: number;
  t: number;
  hand: 0 | 1;
  letter: string;
  octave: number;
  name: string;
  page: number;
  px: number;
  py: number;
};

export type TimedSystem = {
  page: number;
  x0: number;
  x1: number;
  top: number;
  bottom: number;
  startBeat: number;
  endBeat: number;
};

export type Timing = {
  notes: TimedNote[];
  systems: TimedSystem[];
  measureStarts: number[];
  totalBeats: number;
  measures: number;
  keyName: string;
  beatsPerMeasure: number;
  twoHands: boolean;
};

/** Letter, octave and displayed name ("F♯4") of a MIDI pitch. */
export function noteParts(pitch: number): { letter: string; octave: number; alter: number; name: string } {
  const pc = ((pitch % 12) + 12) % 12;
  const info = NOTE_INFO[pc];
  const octave = Math.floor(pitch / 12) - 1;
  const letter = LETTERS[info.li];
  const acc = info.alter === 1 ? "♯" : info.alter === -1 ? "♭" : "";
  return { letter, octave, alter: info.alter, name: `${letter}${acc}${octave}` };
}

/** Move a pitch n diatonic steps, keeping its accidental, inside the piano. */
export function stepPitch(pitch: number, steps: number): number {
  const info = NOTE_INFO[((pitch % 12) + 12) % 12];
  const d = (Math.floor(pitch / 12) - 1) * 7 + info.li + steps;
  const octave = Math.floor(d / 7);
  const li = ((d % 7) + 7) % 7;
  const midi = 12 * (octave + 1) + SEMI[li] + info.alter;
  return Math.min(108, Math.max(21, midi));
}

/** Standard note lengths, in quarter-note beats, nearest to v. */
const STD = [0.125, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6];

function snapStd(v: number): number {
  let best = STD[0];
  let dist = Infinity;
  for (const s of STD) {
    const d = Math.abs(s - v);
    if (d < dist) { dist = d; best = s; }
  }
  return best;
}

function median(values: number[]): number {
  if (!values.length) return 4;
  const s = [...values].sort((a, b) => a - b);
  const hi = s[Math.floor(s.length / 2)];
  const lo = s[Math.ceil(s.length / 2) - 1];
  return (hi + lo) / 2;
}

const baseBeats = (n: RecognizedNote): number =>
  n.rest ? n.beats : n.hollow ? (n.wide ? 4 : 2) : n.beats;

type RawEvent = { x: number; notes: RecognizedNote[]; rest: boolean; base: number };

/** Group a staff's heads and rests into simultaneous events, x-sorted. */
function eventsOf(ls: number, notes: RecognizedNote[]): RawEvent[] {
  const sorted = [...notes].sort((a, b) => a.x - b.x);
  const events: RawEvent[] = [];
  for (const n of sorted) {
    const last = events[events.length - 1];
    if (last && !n.rest && !last.rest && Math.abs(n.x - last.x) <= ls * 0.7) {
      // Multiple overlapping templates on one printed head must not re-trigger the same MIDI pitch.
      if (!last.notes.some((other) => other.pitch === n.pitch)) last.notes.push(n);
    } else {
      events.push({ x: n.x, notes: [n], rest: Boolean(n.rest), base: baseBeats(n) });
    }
  }
  return events;
}

/** One barline set for a system: both staves' barlines merged. */
function mergeBarlines(staves: RecognizedStaff[], ls: number): number[] {
  const raw = staves.flatMap((s) => s.barlines).sort((a, b) => a - b);
  const out: number[] = [];
  for (const x of raw) if (!out.length || x - out[out.length - 1] > ls) out.push(x);
  return out;
}

/** Cut a system into measures between its barlines; slivers merge away. */
function measureSpansOf(staff: RecognizedStaff, barX: number[]): Array<[number, number]> {
  const cuts = [staff.x0 + staff.ls * 0.5, ...barX, staff.x1 - staff.ls * 0.5];
  const spans: Array<[number, number]> = [];
  for (let i = 0; i + 1 < cuts.length; i += 1) {
    const a = cuts[i];
    const b = cuts[i + 1];
    if (b - a >= staff.ls * 3.5) spans.push([a, b]);
  }
  if (!spans.length) spans.push([staff.x0, staff.x1]);
  return spans;
}

type TimedEvent = { ev: RawEvent; t: number; dur: number };

/** Time one hand's measure by its own cumulated durations. */
function timeOwn(events: RawEvent[], measureStart: number, used: number, normalize: boolean): TimedEvent[] {
  if (!events.length) return [];
  const rawSum = events.reduce((s, e) => s + e.base, 0);
  const scale = normalize && rawSum > 0 ? used / rawSum : 1;
  const out: TimedEvent[] = [];
  let run = measureStart;
  for (const ev of events) {
    const dur = ev.rest ? Math.max(0.125, snapStd(ev.base * scale)) : snapStd(ev.base * scale);
    out.push({ ev, t: run, dur });
    run += dur;
  }
  const sum = out.reduce((s, e) => s + e.dur, 0);
  const resid = used - sum;
  if (normalize && Math.abs(resid) >= 0.125) {
    const last = out[out.length - 1];
    last.dur = Math.max(0.25, snapStd(last.dur + resid));
  }
  return out;
}

/**
 * Time the following hand's measure by reading onsets off the leading hand's
 * x grid: a matching x takes the matched onset, an x between two anchors
 * interpolates, an x outside the anchors extrapolates from the nearest pair.
 */
function timeAligned(
  events: RawEvent[],
  measureStart: number,
  used: number,
  anchors: TimedEvent[],
  ls: number,
): TimedEvent[] {
  if (!events.length) return [];
  const rawSum = events.reduce((s, e) => s + e.base, 0);
  const scale = rawSum > 0 ? used / rawSum : 1;
  const rows = events.map((ev) => ({ ev, dur: snapStd(ev.base * scale), t: measureStart }));
  if (anchors.length) {
    for (const w of rows) {
      let left = -1;
      let right = -1;
      for (let i = 0; i < anchors.length; i += 1) {
        if (anchors[i].ev.x <= w.ev.x) left = i;
        else { right = i; break; }
      }
      if (left >= 0 && right >= 0 && anchors[right].ev.x - anchors[left].ev.x > ls * 0.5) {
        const a = anchors[left];
        const b = anchors[right];
        w.t = a.t + ((w.ev.x - a.ev.x) / (b.ev.x - a.ev.x)) * (b.t - a.t);
      } else if (left >= 0) {
        w.t = anchors[left].t;
      } else if (right >= 0) {
        w.t = anchors[right].t;
      }
    }
  } else {
    let run = measureStart;
    for (const w of rows) { w.t = run; run += w.dur; }
  }
  for (const w of rows) {
    w.t = Math.round(Math.min(Math.max(w.t, measureStart), measureStart + used) * 4) / 4;
  }
  for (let i = 0; i < rows.length; i += 1) {
    const w = rows[i];
    const next = rows[i + 1];
    const end = next ? next.t : measureStart + used;
    if (w.t + w.dur > end) w.dur = Math.max(0.125, snapStd(end - w.t));
  }
  return rows.map(({ ev, t, dur }) => ({ ev, t, dur }));
}

type SystemTiming = {
  upper: TimedEvent[];
  lower: TimedEvent[];
  endBeat: number;
  measureSpans: Array<[number, number]>;
  beatsPerMeasure: number;
};

function timeSystem(
  rec: CanvasRecognition,
  sys: SystemInfo,
  startBeat: number,
  opts: { pieceStart: boolean; pieceEnd: boolean },
): SystemTiming {
  const topStaff = rec.staves[sys.upper];
  const bottomStaff = sys.lower !== null ? rec.staves[sys.lower] : null;
  const ls = topStaff.ls;
  const barX = mergeBarlines(bottomStaff ? [topStaff, bottomStaff] : [topStaff], ls);
  const spans = measureSpansOf(topStaff, barX);
  const upperAll = eventsOf(ls, rec.notes.filter((n) => n.staff === sys.upper));
  const lowerAll = bottomStaff
    ? eventsOf(ls, rec.notes.filter((n) => n.staff === (sys.lower as number)))
    : [];

  // The system's meter: the median measure sum, snapped to a standard length.
  const sums: number[] = [];
  for (const [a, b] of spans) {
    for (const all of [upperAll, lowerAll]) {
      const inM = all.filter((e) => e.x >= a && e.x < b);
      if (inM.length) sums.push(Math.round(inM.reduce((s, e) => s + e.base, 0) * 8) / 8);
    }
  }
  const beatsPerMeasure = Math.min(8, Math.max(1, snapStd(median(sums))));

  const upper: TimedEvent[] = [];
  const lower: TimedEvent[] = [];
  const measureSpans: Array<[number, number]> = [];
  let mStart = startBeat;
  for (let mi = 0; mi < spans.length; mi += 1) {
    const [a, b] = spans[mi];
    const lastOfPiece = opts.pieceEnd && mi === spans.length - 1;
    const inU = upperAll.filter((e) => e.x >= a && e.x < b);
    const inL = lowerAll.filter((e) => e.x >= a && e.x < b);
    const rawSum = inU.length
      ? inU.reduce((s, e) => s + e.base, 0)
      : inL.reduce((s, e) => s + e.base, 0);
    const pickup = opts.pieceStart && mi === 0 && rawSum > 0 && rawSum < beatsPerMeasure * 0.75;
    const keep = rawSum > 0 && (pickup || (lastOfPiece && rawSum < beatsPerMeasure));
    const used = keep ? Math.max(rawSum, 0.5) : beatsPerMeasure;
    const leadIsUpper = inU.length > 0;
    const upT = timeOwn(inU, mStart, used, !keep);
    const loT = leadIsUpper
      ? timeAligned(inL, mStart, used, upT, ls)
      : timeOwn(inL, mStart, used, !keep);
    upper.push(...upT);
    lower.push(...loT);
    measureSpans.push([mStart, mStart + used]);
    mStart += used;
  }
  return { upper, lower, endBeat: mStart, measureSpans, beatsPerMeasure };
}

const SHARP_MAJOR = ["C", "G", "D", "A", "E", "B", "F♯", "C♯"];
const FLAT_MAJOR = ["F", "B♭", "E♭", "A♭", "D♭", "G♭", "C♭"];

/** Time every system of every page into one continuous piece. */
export function timeRecognition(pages: CanvasRecognition[]): Timing {
  const notes: TimedNote[] = [];
  const systems: TimedSystem[] = [];
  const measureStarts: number[] = [];
  let beat = 0;
  let nextId = 1;
  let measures = 0;
  let keyName = "C major";
  let twoHands = false;
  let beatsPerMeasure = 4;

  pages.forEach((rec, page) => {
    rec.systems.forEach((sys, si) => {
      const t = timeSystem(rec, sys, beat, {
        pieceStart: page === 0 && si === 0,
        pieceEnd: page === pages.length - 1 && si === rec.systems.length - 1,
      });
      const topStaff = rec.staves[sys.upper];
      const pushHand = (hand: 0 | 1, timed: TimedEvent[]) => {
        for (const { ev, t: on, dur } of timed) {
          for (const n of ev.notes) {
            if (n.rest) continue;
            const parts = noteParts(n.pitch);
            notes.push({
              id: nextId,
              pitch: n.pitch,
              beats: Math.max(0.125, dur),
              t: on,
              hand,
              letter: parts.letter,
              octave: parts.octave,
              name: parts.name,
              page,
              px: n.x,
              py: n.y,
            });
            nextId += 1;
          }
        }
      };
      pushHand(0, t.upper);
      pushHand(1, t.lower);
      systems.push({
        page,
        x0: topStaff.x0,
        x1: topStaff.x1,
        top: topStaff.lines[0],
        bottom: topStaff.lines[4],
        startBeat: beat,
        endBeat: t.endBeat,
      });
      measureStarts.push(...t.measureSpans.map((s) => s[0]));
      measures += t.measureSpans.length;
      beat = t.endBeat;
      beatsPerMeasure = t.beatsPerMeasure;
      if (topStaff.sharps > 0) keyName = `${SHARP_MAJOR[Math.min(7, topStaff.sharps)]} major`;
      else if (topStaff.flats > 0) keyName = `${FLAT_MAJOR[Math.min(7, topStaff.flats)]} major`;
      if (sys.lower !== null) twoHands = true;
    });
  });

  // A voice never overlaps itself: clamp a note to where its own hand plays next.
  for (const hand of [0, 1] as const) {
    const own = notes.filter((n) => n.hand === hand).sort((a, b) => a.t - b.t);
    for (let start = 0; start < own.length;) {
      let next = start + 1;
      while (next < own.length && own[next].t === own[start].t) next++;
      if (next < own.length) {
        const available = Math.max(0.125, own[next].t - own[start].t);
        for (let i = start; i < next; i++) own[i].beats = Math.min(own[i].beats, available);
      }
      start = next;
    }
  }
  notes.sort((a, b) => a.t - b.t || a.hand - b.hand);

  return {
    notes,
    systems,
    measureStarts,
    totalBeats: beat,
    measures,
    keyName,
    beatsPerMeasure,
    twoHands,
  };
}
