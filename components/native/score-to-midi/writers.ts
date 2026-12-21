// writers.ts — the two downloads, as pure functions of the timed notes: a
// standard MIDI file (format 1, one track per hand, tempo from the visitor's
// number) and MusicXML 4.0 that notation apps open as a piano score.

import { LETTERS } from "./recognize";
import type { Timing, TimedNote } from "./timing";

const NOTE_INFO: Array<{ li: number; alter: number }> = [
  { li: 0, alter: 0 }, { li: 0, alter: 1 }, { li: 1, alter: 0 }, { li: 1, alter: 1 },
  { li: 2, alter: 0 }, { li: 3, alter: 0 }, { li: 3, alter: 1 }, { li: 4, alter: 0 },
  { li: 4, alter: 1 }, { li: 5, alter: 0 }, { li: 5, alter: 1 }, { li: 6, alter: 0 },
];

const clampBpm = (bpm: number): number => Math.min(240, Math.max(40, Math.round(bpm) || 120));

function varint(v: number): number[] {
  const out = [v & 0x7f];
  let rest = v >> 7;
  while (rest > 0) {
    out.unshift((rest & 0x7f) | 0x80);
    rest >>= 7;
  }
  return out;
}

function asciiBytes(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 1) out.push(text.charCodeAt(i) & 0x7f);
  return out;
}

function chunk(id: string, bytes: number[]): number[] {
  const len = bytes.length;
  return [
    ...asciiBytes(id),
    (len >> 24) & 255, (len >> 16) & 255, (len >> 8) & 255, len & 255,
    ...bytes,
  ];
}

/** Build a format-1 MIDI file: tempo meta track, right hand, left hand. */
export function buildMidi(notes: TimedNote[], tempo: number): Uint8Array<ArrayBuffer> {
  const TPB = 480;
  const bpm = clampBpm(tempo);
  type Item = { tick: number; order: number; bytes: number[] };
  const meta: Item[] = [];
  const hands: [Item[], Item[]] = [[], []];

  const usPerBeat = Math.round(60000000 / bpm);
  meta.push({ tick: 0, order: 0, bytes: [0xff, 0x51, 0x03, (usPerBeat >> 16) & 255, (usPerBeat >> 8) & 255, usPerBeat & 255] });
  meta.push({ tick: 0, order: 1, bytes: [0xff, 0x03, ...varint(19), ...asciiBytes("Sheet Music to MIDI")] });

  for (const hand of [0, 1] as const) {
    const track = hands[hand];
    const ch = hand;
    track.push({ tick: 0, order: 0, bytes: [0xc0 | ch, 0] });
    for (const n of notes) {
      if (n.hand !== hand) continue;
      const on = Math.max(0, Math.round(n.t * TPB));
      const off = Math.max(on + 20, Math.round((n.t + Math.min(n.beats, 8) * 0.92) * TPB));
      track.push({ tick: on, order: 2, bytes: [0x90 | ch, n.pitch, 84] });
      track.push({ tick: off, order: 1, bytes: [0x80 | ch, n.pitch, 0] });
    }
  }

  // Only hands that actually carry notes get a track: an MTrk with nothing
  // but a program change is an empty track and strict MIDI validators call
  // the file incomplete.
  const trackItems: Item[][] = [meta, ...hands.filter((items) => items.some((i) => (i.bytes[0] & 0xf0) === 0x90))];

  const trackBytes: number[][] = [];
  for (const items of trackItems) {
    items.sort((a, b) => a.tick - b.tick || a.order - b.order);
    const bytes: number[] = [];
    let prev = 0;
    for (const item of items) {
      bytes.push(...varint(item.tick - prev), ...item.bytes);
      prev = item.tick;
    }
    bytes.push(0x00, 0xff, 0x2f, 0x00);
    trackBytes.push(bytes);
  }

  const header = [0, 1, 0, trackBytes.length, (TPB >> 8) & 255, TPB & 255];
  const all = [...chunk("MThd", header), ...trackBytes.flatMap((b) => chunk("MTrk", b))];
  return new Uint8Array(all);
}

const NOTE_TYPES: Array<[number, string, boolean]> = [
  [4, "whole", false], [3, "half", true], [2, "half", false], [1.5, "quarter", true],
  [1, "quarter", false], [0.75, "eighth", true], [0.5, "eighth", false], [0.25, "16th", false],
];

function noteTypeOf(beats: number): { type: string; dot: boolean } {
  let best = NOTE_TYPES[0];
  let dist = Infinity;
  for (const t of NOTE_TYPES) {
    const d = Math.abs(t[0] - beats);
    if (d < dist) { dist = d; best = t; }
  }
  return { type: best[1], dot: best[2] };
}

function noteXml(n: TimedNote, beats: number, chord: boolean): string {
  const pc = ((n.pitch % 12) + 12) % 12;
  const info = NOTE_INFO[pc];
  const octave = Math.floor(n.pitch / 12) - 1;
  const step = LETTERS[info.li];
  const duration = Math.max(1, Math.round(beats * 4));
  const { type, dot } = noteTypeOf(beats);
  const alter = info.alter !== 0 ? `<alter>${info.alter}</alter>` : "";
  const chordTag = chord ? "<chord/>" : "";
  return `<note>${chordTag}<pitch><step>${step}</step>${alter}<octave>${octave}</octave></pitch><duration>${duration}</duration><voice>1</voice><type>${type}</type>${dot ? "<dot/>" : ""}</note>`;
}

function restXml(beats: number): string {
  const duration = Math.max(1, Math.round(beats * 4));
  return `<note><rest/><duration>${duration}</duration><voice>1</voice></note>`;
}

/** Build MusicXML for one hand: measures with rests filling every gap. */
function partXml(hand: 0 | 1, opts: XmlOptions, timing: Timing): string {
  const own = timing.notes.filter((n) => n.hand === hand).sort((a, b) => a.t - b.t);
  const starts = timing.measureStarts;
  const clef = hand === 0 ? "<clef><sign>G</sign><line>2</line></clef>" : "<clef><sign>F</sign><line>4</line></clef>";
  const fifths = opts.keySharps - opts.keyFlats;
  const beats = timing.beatsPerMeasure;
  const timeSig = Number.isInteger(beats) && beats >= 2 && beats <= 12
    ? `<time><beats>${beats}</beats><beat-type>4</beat-type></time>`
    : "";
  const measures: string[] = [];
  for (let i = 0; i < starts.length; i += 1) {
    const start = starts[i];
    const end = i + 1 < starts.length ? starts[i + 1] : timing.totalBeats;
    const body: string[] = [];
    if (i === 0) {
      body.push(
        `<attributes><divisions>4</divisions><key><fifths>${fifths}</fifths></key>${timeSig}${clef}</attributes>`,
      );
      if (hand === 0) {
        body.push(
          `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${clampBpm(opts.tempo)}</per-minute></metronome></direction-type><sound tempo="${clampBpm(opts.tempo)}"/></direction>`,
        );
      }
    }
    const inMeasure = own.filter((n) => n.t >= start - 1e-6 && n.t < end - 1e-6);
    let cursor = start;
    let k = 0;
    while (k < inMeasure.length) {
      const first = inMeasure[k];
      if (first.t - cursor >= 0.125) body.push(restXml(first.t - cursor));
      const length = Math.min(first.beats, end - first.t);
      body.push(noteXml(first, length, false));
      k += 1;
      while (k < inMeasure.length && inMeasure[k].t - first.t < 1e-6) {
        body.push(noteXml(inMeasure[k], length, true));
        k += 1;
      }
      cursor = first.t + length;
    }
    if (end - cursor >= 0.125) body.push(restXml(end - cursor));
    measures.push(`<measure number="${i + 1}">${body.join("")}</measure>`);
  }
  return measures.join("");
}

type XmlOptions = { keySharps: number; keyFlats: number; tempo: number };

/** Build the whole MusicXML document (part P1 right hand, P2 left hand). */
export function buildMusicXml(timing: Timing, opts: XmlOptions): string {
  const twoHands = timing.notes.some((n) => n.hand === 1);
  const parts = [`<score-part id="P1"><part-name>Piano, right hand</part-name><score-instrument id="P1-I1"><instrument-name>Piano</instrument-name></score-instrument><midi-instrument id="P1-I1"><midi-channel>1</midi-channel><midi-program>1</midi-program></midi-instrument></score-part>`];
  if (twoHands) {
    parts.push(`<score-part id="P2"><part-name>Piano, left hand</part-name><score-instrument id="P2-I1"><instrument-name>Piano</instrument-name></score-instrument><midi-instrument id="P2-I1"><midi-channel>2</midi-channel><midi-program>1</midi-program></midi-instrument></score-part>`);
  }
  const body = `<part id="P1">${partXml(0, opts, timing)}</part>${twoHands ? `<part id="P2">${partXml(1, opts, timing)}</part>` : ""}`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<score-partwise version="4.0"><work><work-title>Converted score</work-title></work><part-list>${parts.join("")}</part-list>${body}</score-partwise>`;
}
