"use client";

// ScoreToMidiTool.tsx — the converter. One panel: choose a score, set the
// tempo, convert. The result (recognized page with its note dots, playback,
// both downloads, per-note correction) appears in the same frame, below the
// start button. Everything runs on the visitor's device; the score file never
// leaves it. The free tier's 5 pages a month are kept in localStorage; the
// paid tier's numbers live on the pricing page, not here.

import { useCallback, useEffect, useRef, useState } from "react";
import { formatMessage, type UiStrings } from "@/lib/ui-strings";
import { LimitCard, OfferCard, offerIsShowable, type PaywallOffer } from "@/components/Paywall";
import ScoreView from "./ScoreView";
import { buildMidi, buildMusicXml } from "./writers";
import { track } from "@/lib/shipsite-events";
import {
  MAX_FILE_BYTES,
  ConvertFailure,
  convertScore,
  consumeQuota,
  readQuota,
  type ConvertedScore,
  type ConvertErrorCode,
  type TimedNote,
  type TimedSystem,
} from "./engine";
import { drawSampleScore, SAMPLE_NAME } from "./sampleScore";

type Phase = "waiting" | "working" | "success" | "error";
type Audio = { ctx: AudioContext; master: GainNode };

const STAGE_COUNT = 4;

function errText(code: ConvertErrorCode, t: UiStrings): string {
  switch (code) {
    case "unsupported":
      return t.errUnsupported;
    case "too_large":
      return formatMessage(t.errTooLarge, { mb: Math.round(MAX_FILE_BYTES / 1048576) });
    case "no_staves":
      return t.errNoStaves;
    case "no_notes":
      return t.errNoNotes;
    case "pdf_corrupt":
      return t.errCorrupt;
    default:
      return t.errGeneric;
  }
}

function resetDateText(): string {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth() + 1, 1).toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

function fmtTime(s: number): string {
  const total = Math.max(0, Math.round(s));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** A small piano-like voice: triangle fundamental + soft octave, lowpassed. */
function spawn(a: Audio, n: TimedNote, at: number, dur: number): GainNode {
  const f = 440 * Math.pow(2, (n.pitch - 69) / 12);
  const g = a.ctx.createGain();
  const filter = a.ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = Math.min(9000, Math.max(600, f * 6));
  const peak = (n.hand === 1 ? 0.09 : 0.15) * (n.pitch < 48 ? 1.15 : 1);
  g.gain.setValueAtTime(0.0001, at);
  g.gain.linearRampToValueAtTime(peak, at + 0.012);
  g.gain.exponentialRampToValueAtTime(Math.max(0.008, peak * 0.28), at + Math.min(dur, 1.1));
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur + 0.22);
  const o1 = a.ctx.createOscillator();
  o1.type = "triangle";
  o1.frequency.value = f;
  const o2 = a.ctx.createOscillator();
  o2.type = "sine";
  o2.frequency.value = f * 2;
  const g2 = a.ctx.createGain();
  g2.gain.value = 0.4;
  o1.connect(filter);
  o2.connect(g2);
  g2.connect(filter);
  filter.connect(g);
  g.connect(a.master);
  o1.start(at);
  o2.start(at);
  const end = at + dur + 0.3;
  o1.stop(end);
  o2.stop(end);
  return g;
}

export default function ScoreToMidiTool({ strings: t, offer }: { strings: UiStrings; offer: PaywallOffer | null }) {
  const [phase, setPhase] = useState<Phase>("waiting");
  const [stage, setStage] = useState(1);
  const [file, setFile] = useState<File | null>(null);
  const [fileMeta, setFileMeta] = useState<{ name: string; kb: number } | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [tempoText, setTempoText] = useState("120");
  const [tempoError, setTempoError] = useState<string | null>(null);
  const [errorText, setErrorText] = useState("");
  const [errorCode, setErrorCode] = useState<ConvertErrorCode | undefined>(undefined);
  const [score, setScore] = useState<ConvertedScore | null>(null);
  const [notes, setNotes] = useState<TimedNote[]>([]);
  const [pageUrls, setPageUrls] = useState<string[]>([]);
  const [pageNumber, setPageNumber] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [seekBeat, setSeekBeat] = useState(0);
  const [playingNoteId, setPlayingNoteId] = useState<number | null>(null);
  const [quota, setQuota] = useState<{ used: number; limit: number } | null>(null);
  const [limitHit, setLimitHit] = useState(false);
  const [downloads, setDownloads] = useState({ midi: "", xml: "" });
  const [dragOver, setDragOver] = useState(false);
  const [hint, setHint] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const tempoRef = useRef<HTMLInputElement | null>(null);
  const outputRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<Audio | null>(null);
  const clockRef = useRef({ t0: 0, beat0: 0, spb: 0.5 });
  const liveRef = useRef<{ stop: () => void }>({ stop: () => {} });
  const rafRef = useRef(0);
  const frameRef = useRef<() => void>(() => {});
  const playheadLineRef = useRef<SVGLineElement | null>(null);
  const notesRef = useRef<TimedNote[]>([]);
  const systemsRef = useRef<TimedSystem[]>([]);
  const viewPageRef = useRef(0);
  const totalRef = useRef(0);
  const lastStateRef = useRef(0);

  const tempo = Number(tempoText);
  const tempoOk = Number.isFinite(tempo) && tempo >= 40 && tempo <= 240;
  // Ready once the input exists; an out-of-range tempo is a field error, not a
  // blocked button (P17): the press surfaces the message instead of a grey bar.
  const ready = file !== null;

  useEffect(() => {
    notesRef.current = notes;
  }, [notes]);
  useEffect(() => {
    systemsRef.current = score?.systems ?? [];
    totalRef.current = score?.totalBeats ?? 0;
  }, [score]);
  useEffect(() => {
    viewPageRef.current = pageNumber;
  }, [pageNumber]);

  useEffect(() => {
    if (!score) {
      setDownloads({ midi: "", xml: "" });
      return;
    }
    const midi = URL.createObjectURL(new Blob([buildMidi(notes, tempo)], { type: "audio/midi" }));
    const xml = URL.createObjectURL(
      new Blob(
        [buildMusicXml(score, { keySharps: score.keySharps, keyFlats: score.keyFlats, tempo })],
        { type: "application/xml" },
      ),
    );
    setDownloads({ midi, xml });
    return () => {
      URL.revokeObjectURL(midi);
      URL.revokeObjectURL(xml);
    };
  }, [score, notes, tempo]);

  useEffect(
    () => () => {
      cancelAnimationFrame(rafRef.current);
      liveRef.current.stop();
      void audioRef.current?.ctx.close().catch(() => {});
    },
    [],
  );

  const ensureAudio = useCallback((): Audio => {
    if (!audioRef.current) {
      const Ctor =
        window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctor();
      const master = ctx.createGain();
      master.gain.value = 0.9;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -12;
      comp.knee.value = 24;
      comp.ratio.value = 10;
      comp.attack.value = 0.004;
      comp.release.value = 0.18;
      master.connect(comp);
      comp.connect(ctx.destination);
      audioRef.current = { ctx, master };
    }
    return audioRef.current;
  }, []);

  const pausePlayback = useCallback(() => {
    liveRef.current.stop();
    liveRef.current = { stop: () => {} };
    cancelAnimationFrame(rafRef.current);
    setPlaying(false);
    setPlayingNoteId(null);
  }, []);

  const playFrom = useCallback(
    (beat: number) => {
      if (!notesRef.current.length || !tempoOk) return;
      const a = ensureAudio();
      void a.ctx.resume();
      liveRef.current.stop();
      const spb = 60 / tempo;
      const t0 = a.ctx.currentTime + 0.08;
      clockRef.current = { t0, beat0: beat, spb };
      const gains: GainNode[] = [];
      for (const n of notesRef.current) {
        if (n.t + n.beats <= beat + 1e-9) continue;
        if (n.t - beat > 90) break;
        gains.push(spawn(a, n, t0 + (n.t - beat) * spb, Math.max(0.09, n.beats * spb * 0.92)));
      }
      liveRef.current = {
        stop: () => {
          for (const g of gains) {
            try {
              g.disconnect();
            } catch {
              /* already gone */
            }
          }
        },
      };
      setPlaying(true);
      cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(() => frameRef.current());
    },
    [ensureAudio, tempo, tempoOk],
  );

  const finishPlayback = useCallback(() => {
    pausePlayback();
    setSeekBeat(0);
  }, [pausePlayback]);

  const frame = useCallback(() => {
    const a = audioRef.current;
    if (!a) return;
    const c = clockRef.current;
    const beat = c.beat0 + (a.ctx.currentTime - c.t0) / c.spb;
    const line = playheadLineRef.current;
    if (line) {
      const sys = systemsRef.current.find(
        (s) => s.page === viewPageRef.current && beat >= s.startBeat && beat < s.endBeat,
      );
      if (sys) {
        const span = sys.endBeat - sys.startBeat || 1;
        const x = sys.x0 + ((beat - sys.startBeat) / span) * (sys.x1 - sys.x0);
        line.setAttribute("x1", x.toFixed(1));
        line.setAttribute("x2", x.toFixed(1));
        line.setAttribute("y1", (sys.top - 14).toFixed(1));
        line.setAttribute("y2", (sys.bottom + 14).toFixed(1));
        line.setAttribute("opacity", "1");
      } else {
        line.setAttribute("opacity", "0");
      }
    }
    const on = systemsRef.current.find((s) => beat >= s.startBeat && beat < s.endBeat);
    if (on && on.page !== viewPageRef.current) setPageNumber(on.page);
    const now = performance.now();
    if (now - lastStateRef.current > 200) {
      lastStateRef.current = now;
      setSeekBeat(Math.max(0, Math.min(beat, totalRef.current)));
      const at = notesRef.current.find((n) => beat >= n.t && beat < n.t + n.beats + 0.05);
      setPlayingNoteId(at ? at.id : null);
    }
    if (beat >= totalRef.current + 0.4) {
      finishPlayback();
      return;
    }
    rafRef.current = requestAnimationFrame(() => frameRef.current());
  }, [finishPlayback]);
  frameRef.current = frame;

  const togglePlay = () => {
    if (!notes.length || !tempoOk) return;
    if (playing) {
      pausePlayback();
    } else {
      playFrom(seekBeat > 0.01 && seekBeat < totalRef.current - 0.01 ? seekBeat : 0);
    }
  };

  const onSeek = (b: number) => {
    setSeekBeat(b);
    if (playing) playFrom(b);
    else pausePlayback();
  };

  const onSeekFromNote = (beat: number) => {
    setSeekBeat(beat);
    playFrom(beat);
  };

  const clearResult = () => {
    pausePlayback();
    pageUrls.forEach((u) => u && URL.revokeObjectURL(u));
    setPageUrls([]);
    if (preview) URL.revokeObjectURL(preview);
    setPreview(null);
    setScore(null);
    setNotes([]);
    setPageNumber(0);
    setSeekBeat(0);
  };

  const handleFile = (f: File | null) => {
    if (!f) return;
    clearResult();
    setInputError(null);
    setHint(null);
    setErrorText("");
    setErrorCode(undefined);
    setLimitHit(false);
    if (f.size > MAX_FILE_BYTES) {
      setFile(null);
      setFileMeta(null);
      setInputError(formatMessage(t.errTooLarge, { mb: Math.round(MAX_FILE_BYTES / 1048576) }));
      return;
    }
    setFile(f);
    setFileMeta({ name: f.name, kb: Math.max(1, Math.round(f.size / 1024)) });
    setPreview(f.type.startsWith("image/") ? URL.createObjectURL(f) : null);
  };

  const convert = async (input: File | HTMLCanvasElement, opts: { sample?: boolean } = {}) => {
    pausePlayback();
    pageUrls.forEach((u) => u && URL.revokeObjectURL(u));
    setPageUrls([]);
    setScore(null);
    setNotes([]);
    setLimitHit(false);
    setInputError(null);
    setErrorText("");
    setErrorCode(undefined);
    setStage(1);
    setSeekBeat(0);
    setPhase("working");
    try {
      const result = await convertScore({
        input,
        name: opts.sample ? SAMPLE_NAME : (file?.name ?? "score"),
        onStage: (s) => setStage(s),
      });
      const urls: string[] = [];
      for (const p of result.pages) {
        const blob = await new Promise<Blob | null>((res) => p.canvas.toBlob(res, "image/jpeg", 0.82));
        urls.push(blob ? URL.createObjectURL(blob) : "");
      }
      setPageUrls(urls);
      setScore(result);
      setNotes(result.notes);
      setPageNumber(0);
      setQuota(opts.sample ? readQuota() : consumeQuota(result.pages.length));
      setPhase("success");
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      outputRef.current?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "nearest" });
    } catch (err) {
      const code = err instanceof ConvertFailure ? err.code : "generic";
      setErrorCode(code);
      setErrorText(errText(code, t));
      setPhase("error");
    }
  };

  const onStart = () => {
    if (phase === "working") return;
    if (!file) {
      setHint(t.startNotReady);
      setErrorText("");
      setErrorCode(undefined);
      inputRef.current?.focus();
      return;
    }
    if (!tempoOk) {
      setTempoError(t.tempoInvalid);
      setErrorText("");
      setErrorCode(undefined);
      setPhase("error");
      tempoRef.current?.focus();
      return;
    }
    const q = readQuota();
    if (q.used >= q.limit) {
      setLimitHit(true);
      return;
    }
    void convert(file);
  };

  const runSample = () => {
    if (phase === "working") return;
    void convert(drawSampleScore(), { sample: true });
  };

  const reset = () => {
    clearResult();
    setFile(null);
    setFileMeta(null);
    setPhase("waiting");
    setHint(null);
    setErrorText("");
    setErrorCode(undefined);
    setLimitHit(false);
    if (inputRef.current) inputRef.current.value = "";
    setQuota(readQuota());
  };

  useEffect(() => {
    setQuota(readQuota());
  }, []);

  const stageName = stage <= 1 ? t.stage1 : stage === 2 ? t.stage2 : stage === 3 ? t.stage3 : t.stage4;
  const spb = tempoOk ? 60 / tempo : 0.5;
  const startLabel = ready ? t.startConvert : t.startNotReady;
  const offerShowable = offer !== null && offerIsShowable(offer);

  return (
    <section
      id="converter"
      data-tool
      className="ss-tool smtm"
      data-capability="score-to-midi"
      data-operation="convert"
      data-state={phase}
      data-error={phase === "error" ? (errorCode ?? "error") : undefined}
      aria-busy={phase === "working" || undefined}
    >
      <p className="smtm-intro">{t.toolIntro}</p>
      <div className={phase === "success" ? "smtm-panel ss-sidebar" : "smtm-panel"}>
        <div className="ss-flow">
          <div className={phase === "success" ? "smtm-inputrow ss-flow" : "smtm-inputrow ss-switcher"}>
            <div
              className={`ss-drop smtm-drop${inputError ? " has-error" : ""}${dragOver ? " is-dragover" : ""}`}
              data-over={dragOver ? "" : undefined}
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                handleFile(e.dataTransfer.files?.[0] ?? null);
              }}
            >
              <input
                ref={inputRef}
                type="file"
                accept=".png,.jpg,.jpeg,.webp,.pdf,image/png,image/jpeg,image/webp,application/pdf"
                data-tool-input="score"
                className="smtm-file-input"
                aria-label={t.chooseFile}
                onChange={(e) => handleFile(e.target.files?.[0] ?? null)}
              />
              {fileMeta ? (
                <div className="smtm-file-line">
                  {preview ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={preview} alt={t.previewAlt} className="smtm-preview" />
                  ) : null}
                  <span className="smtm-file-meta">
                    <span className="smtm-file-name">{fileMeta.name}</span>
                    <span className="smtm-file-size">{fileMeta.kb} KB</span>
                  </span>
                </div>
              ) : (
                <p className="smtm-drop-title">{t.dropHint}</p>
              )}
              <button
                type="button"
                className={fileMeta ? "ss-secondary smtm-choose" : "ss-primary smtm-choose"}
                onClick={() => inputRef.current?.click()}
              >
                {fileMeta ? t.changeFile : t.chooseFile}
              </button>
              {inputError ? (
                <p className="smtm-field-error" role="alert">
                  {inputError}
                </p>
              ) : (
                <p className="smtm-drop-note">{t.fileTypes}</p>
              )}
            </div>
            <div className="smtm-side ss-flow">
              <label className="smtm-tempo">
                <span>{t.tempoLabel}</span>
                <input
                  ref={tempoRef}
                  type="number"
                  inputMode="numeric"
                  min={40}
                  max={240}
                  step={1}
                  placeholder={t.tempoPlaceholder}
                  value={tempoText}
                  data-tool-input="tempo"
                  aria-label={t.tempoLabel}
                  aria-invalid={tempoError ? true : undefined}
                  aria-describedby={tempoError ? "smtm-tempo-error" : undefined}
                  onChange={(e) => {
                    setTempoText(e.target.value);
                    const v = Number(e.target.value);
                    const ok = Number.isFinite(v) && v >= 40 && v <= 240;
                    setTempoError(ok ? null : t.tempoInvalid);
                    if (ok && phase === "error" && !errorText) setPhase("waiting");
                  }}
                />
              </label>
              {tempoError ? (
                <p id="smtm-tempo-error" className="smtm-field-error" role="alert">
                  {tempoError}
                </p>
              ) : null}
              <button type="button" className="ss-quiet smtm-sample" onClick={runSample}>
                {t.trySample}
              </button>
            </div>
          </div>
          <button
            type="button"
            className={`${ready ? "ss-primary" : "ss-secondary"} smtm-start${ready ? "" : " is-idle"}`}
            aria-busy={phase === "working" || undefined}
            data-jtbd-action="convert"
            onClick={onStart}
          >
            {startLabel}
          </button>
          {phase === "error" && errorText ? (
            <div className="smtm-error-box" role="alert" data-error={errorCode ?? "error"}>
              <p>{errorText}</p>
              {file ? (
                <button type="button" className="ss-quiet" onClick={() => void convert(file)}>
                  {t.startConvert}
                </button>
              ) : null}
            </div>
          ) : null}
          {limitHit ? (
            <div className="smtm-limit" role="status" data-shipsite-paywall data-shipsite-moment="limit">
              {offerShowable ? (
                <LimitCard
                  offer={offer}
                  title={t.limitTitle}
                  limit={{ free: 5, paid: 100, unit: "page" }}
                  freeLabel={t.limitFree}
                  paidLabel={t.limitPaid}
                  workaround={formatMessage(t.limitBody, { date: resetDateText() })}
                />
              ) : (
                <>
                  <p className="smtm-limit-title">{t.limitTitle}</p>
                  <p className="smtm-limit-body">{formatMessage(t.limitBody, { date: resetDateText() })}</p>
                </>
              )}
            </div>
          ) : null}
        </div>
        <div ref={outputRef} data-tool-output data-state={phase}>
          {/* The hint ("Add a score") must show even over the built-in sample
              result: with no file of their own yet, pointing at the input is
              the tool's whole message. */}
          {hint ? (
            <p className="smtm-hint" role="status">
              {hint}
            </p>
          ) : null}
          {phase === "error" && !errorText && tempoError ? (
            <div className="smtm-tempo-box" role="status" data-error="tempo_range">
              <p className="smtm-tempo-title">{t.tempoFixTitle}</p>
              <p>{t.tempoFixLine}</p>
            </div>
          ) : null}
          {phase === "working" ? (
            <div className="smtm-working">
              <p className="smtm-stage">{stageName}</p>
              <div
                className="smtm-progress"
                role="progressbar"
                aria-label={t.progressLabel}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={stage * (100 / STAGE_COUNT)}
                aria-valuetext={stageName}
              >
                <div className="smtm-progress-fill" style={{ width: `${stage * (100 / STAGE_COUNT)}%` }} />
              </div>
              <p className="smtm-privacy">{t.workingLine}</p>
            </div>
          ) : null}
          {phase === "success" && score ? (
            <div className="smtm-result">
              <ScoreView
                strings={t}
                pageUrl={pageUrls[pageNumber] || null}
                page={score.pages[pageNumber]}
                notes={notes}
                systems={score.systems}
                pageNumber={pageNumber}
                totalPages={score.pages.length}
                onPage={setPageNumber}
                playingNoteId={playingNoteId}
                onNotesChange={setNotes}
                onSeekFrom={onSeekFromNote}
                playheadRef={playheadLineRef}
              />
              <p className="smtm-summary" role="status">
                {formatMessage(t.resultSummary, {
                  notes: notes.length,
                  measures: score.measures,
                  key: score.keyName,
                  tempo,
                })}
              </p>
              <div className="smtm-transport">
                <button
                  type="button"
                  className="ss-primary smtm-play"
                  onClick={togglePlay}
                  aria-label={playing ? t.pauseAria : t.playAria}
                >
                  {playing ? t.pause : t.play}
                </button>
                <label className="smtm-seek">
                  <input
                    type="range"
                    min={0}
                    max={Math.max(1, score.totalBeats)}
                    step={0.25}
                    value={seekBeat}
                    aria-label={t.seekAria}
                    aria-valuetext={fmtTime(seekBeat * spb)}
                    onChange={(e) => onSeek(Number(e.currentTarget.value))}
                  />
                  <span className="smtm-time" aria-hidden="true">
                    {fmtTime(seekBeat * spb)} / {fmtTime(score.totalBeats * spb)}
                  </span>
                </label>
              </div>
              <div className="smtm-downloads">
                <a
                  className="ss-secondary smtm-download"
                  href={downloads.midi || undefined}
                  download={`${score.fileName}.mid`}
                  data-shipsite-export="midi"
                  onClick={() => track("export", { format: "midi" })}
                >
                  {t.downloadMidi}
                </a>
                <a
                  className="ss-secondary smtm-download"
                  href={downloads.xml || undefined}
                  download={`${score.fileName}.musicxml`}
                  data-shipsite-export="musicxml"
                  onClick={() => track("export", { format: "musicxml" })}
                >
                  {t.downloadMusicXml}
                </a>
              </div>
              {offerShowable ? (
                <OfferCard
                  moment="result"
                  offer={offer}
                  title={t.offerTitle}
                  bullets={[t.offerBullet1, t.offerBullet2, t.offerBullet3]}
                />
              ) : null}
              <div className="ss-repel">
                {quota ? (
                  <p className="smtm-quota">
                    {formatMessage(t.quotaLeft, { left: Math.max(0, quota.limit - quota.used), limit: quota.limit })}
                  </p>
                ) : null}
                <div className="smtm-reset">
                  <button type="button" className="ss-quiet" onClick={reset}>
                    {t.startOver}
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
