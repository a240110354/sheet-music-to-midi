// sampleScore.ts — the in-tool sample: a small engraved page of the Ode to
// Joy theme (Beethoven, public domain), typeset by this page in code. It is
// a real printed score, drawn fresh on every run, so a visitor without a
// file at hand can still try the whole converter — recognition, playback and
// the downloads — on the same path their own file takes.
export const SAMPLE_NAME = "ode-to-joy-sample";

type Ctx = CanvasRenderingContext2D;

const W = 1020;
const H = 320;
const LS = 16;
const X0 = 60;
const X1 = 960;
const TOP = 120;
/** Staff-line y positions, top line first. */
const LINES = [0, 1, 2, 3, 4].map((i) => TOP + i * LS);
/** Diatonic index to y: treble top line is F5 (diatonic 38). */
const yOf = (d: number) => TOP + (38 - d) * (LS / 2);

function drawClef(ctx: Ctx) {
  const g = LINES[3]; // the G4 line the clef curls around
  ctx.save();
  ctx.strokeStyle = "#161616";
  ctx.fillStyle = "#161616";
  ctx.lineWidth = 3.2;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(92, LINES[0] - 12);
  ctx.bezierCurveTo(104, LINES[0] - 2, 96, g + 6, 80, g + 24);
  ctx.bezierCurveTo(70, g + 38, 64, g + 8, 82, g - 2);
  ctx.bezierCurveTo(96, g - 10, 98, g + 14, 78, g + 16);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(80, g + 22, 3.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function head(ctx: Ctx, x: number, y: number, hollow: boolean) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-0.32);
  ctx.beginPath();
  ctx.ellipse(0, 0, 10.5, 7.2, 0, 0, Math.PI * 2);
  if (hollow) {
    ctx.strokeStyle = "#161616";
    ctx.lineWidth = 3;
    ctx.stroke();
  } else {
    ctx.fillStyle = "#161616";
    ctx.fill();
  }
  ctx.restore();
}

function stem(ctx: Ctx, x: number, y: number) {
  ctx.save();
  ctx.strokeStyle = "#161616";
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(x + 9.5, y - 1);
  ctx.lineTo(x + 9.5, y - 46);
  ctx.stroke();
  ctx.restore();
}

/** Quarter/half notehead with an up-stem. d = diatonic index (F5 = 38). */
function note(ctx: Ctx, x: number, d: number, hollow = false) {
  const y = yOf(d);
  stem(ctx, x, y);
  head(ctx, x, y, hollow);
}

function barline(ctx: Ctx, x: number) {
  ctx.save();
  ctx.strokeStyle = "#161616";
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(x, TOP);
  ctx.lineTo(x, TOP + 4 * LS);
  ctx.stroke();
  ctx.restore();
}

/** Draw the sample page at 2x device pixels and hand back the canvas. */
export function drawSampleScore(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = W * 2;
  canvas.height = H * 2;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("no 2d context");
  ctx.scale(2, 2);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#161616";
  ctx.font = "600 22px Georgia, 'Times New Roman', serif";
  ctx.fillText("Ode to Joy - sample page", 60, 46);
  ctx.font = "13px Georgia, 'Times New Roman', serif";
  ctx.fillText("Sheet Music to MIDI sample - quarter note = 120 BPM", 60, 68);

  ctx.strokeStyle = "#161616";
  ctx.lineWidth = 1.6;
  for (const y of LINES) {
    ctx.beginPath();
    ctx.moveTo(X0, y);
    ctx.lineTo(X1, y);
    ctx.stroke();
  }

  drawClef(ctx);
  for (const bx of [285, 500, 715, X1]) barline(ctx, bx);

  // C5 C5 D5 E5 | E5 D5 C5 B4 | A4 A4 B4 C5 | C5 B4 B4(half) — Beethoven's
  // theme, transposed so every head sits inside the staff.
  const C5 = 35, D5 = 36, E5 = 37, B4 = 34, A4 = 33;
  const m = [115, 158, 201, 244];
  const bars: Array<Array<[number, number, boolean?]>> = [
    [[m[0], C5], [m[1], C5], [m[2], D5], [m[3], E5]],
    [[330, E5], [373, D5], [416, C5], [459, B4]],
    [[545, A4], [588, A4], [631, B4], [674, C5]],
    [[760, C5], [815, B4], [880, B4, true]],
  ];
  for (const bar of bars) for (const [x, d, hollow] of bar) note(ctx, x, d, hollow);

  return canvas;
}
