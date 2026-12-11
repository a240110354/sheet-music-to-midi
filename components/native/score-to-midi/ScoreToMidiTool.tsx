"use client";

// The score-to-midi converter — the home page's tool. One card, one path:
// choose a page of printed music, it is recognized on the device, and the
// result plays back, corrects and downloads in this same place. Every word a
// visitor reads comes from lib/ui-strings.ts (passed in as `strings`); the
// entry-offer card renders only when the page passes an offer (sales open).

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { LimitCard, OfferCard, offerIsShowable, type PaywallOffer } from "@/components/Paywall";
import { formatMessage, type UiStrings } from "@/lib/ui-strings";
import {
  MAX_FILE_BYTES,
  consumeQuota,
  fileToCanvas,
  notesToMidi,
  notesToMusicXml,
  pitchName,
  readQuota,
  recognize,
  type Note,
  type Quota,
  type Staff,
} from "./engine";

const BEAT_SECONDS = 0.5; // playback and the MIDI writer share the fixed 120 BPM
const PITCHES = Array.from({ length: 37 }, (_, i) => 48 + i);
const BEAT_OPTIONS = [0.5, 1, 2, 4];
const STAGE_COUNT = 4;

type Phase = "idle" | "working" | "recognized" | "error";

type Player = { ctx: AudioContext; nodes: OscillatorNode[]; startAt: number; from: number };

const nextPaint = () => new Promise<void>((resolve) => { setTimeout(resolve, 24); });

export default function ScoreToMidiTool({ strings: t, offer }: { strings: UiStrings; offer: PaywallOffer | null }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [stage, setStage] = useState(0);
  const [notes, setNotes] = useState<Note[]>([]);
  const [staves, setStaves] = useState<Staff[]>([]);
  const [pageSize, setPageSize] = useState<{ w: number; h: number } | null>(null);
  const [fileMeta, setFileMeta] = useState<{ name: string; kb: number } | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [limitHit, setLimitHit] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [playIndex, setPlayIndex] = useState(-1);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const outputRef = useRef<HTMLDivElement | null>(null);
  const previewRef = useRef<string | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const playerRef = useRef<Player | null>(null);

  const stopNodes = useCallback(() => {
    const p = playerRef.current;
    if (p) {
      for (const osc of p.nodes) {
        try { osc.stop(); } catch { /* already stopped */ }
      }
      p.nodes = [];
    }
    playerRef.current = null;
    setPlaying(false);
    setPlayIndex(-1);
  }, []);

  const startPlayback = useCallback((from: number) => {
    if (notes.length === 0) return;
    stopNodes();
    let ctx = ctxRef.current;
    if (!ctx || ctx.state === "closed") {
      ctx = new AudioContext();
      ctxRef.current = ctx;
    }
    void ctx.resume();
    const base = ctx.currentTime + 0.08;
    const mine: Player = { ctx, nodes: [], startAt: base, from };
    const master = ctx.createGain();
    master.gain.value = 0.9;
    master.connect(ctx.destination);
    for (let i = from; i < notes.length; i += 1) {
      const note = notes[i];
      const at = base + (i - from) * BEAT_SECONDS;
      const dur = Math.max(0.18, note.beats * BEAT_SECONDS - 0.07);
      const osc = ctx.createOscillator();
      osc.type = "triangle";
      osc.frequency.value = 440 * Math.pow(2, (note.pitch - 69) / 12);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, at);
      env.gain.exponentialRampToValueAtTime(0.5, at + 0.02);
      env.gain.setValueAtTime(0.5, Math.max(at + 0.03, at + dur - 0.06));
      env.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      osc.connect(env);
      env.connect(master);
      osc.start(at);
      osc.stop(at + dur);
      if (i === notes.length - 1) {
        osc.onended = () => {
          if (playerRef.current === mine) {
            playerRef.current = null;
            master.disconnect();
            setPlaying(false);
            setPlayIndex(-1);
          }
        };
      }
      mine.nodes.push(osc);
    }
    playerRef.current = mine;
    setPlaying(true);
    setPlayIndex(from);
  }, [notes, stopNodes]);

  const togglePlay = useCallback(() => {
    if (playing) {
      const p = playerRef.current;
      if (p) void p.ctx.suspend();
      setPlaying(false);
      return;
    }
    const ctx = ctxRef.current;
    if (ctx && ctx.state === "suspended" && playerRef.current) {
      void ctx.resume();
      setPlaying(true);
      return;
    }
    startPlayback(playIndex >= 0 && playIndex < notes.length ? playIndex : 0);
  }, [playing, playIndex, notes.length, startPlayback]);

  // The playing position follows the audio clock: the strip's dot and the
  // table row highlight move while it plays, freeze while paused.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const loop = () => {
      const p = playerRef.current;
      if (p && p.ctx.state === "running") {
        const idx = p.from + Math.floor((p.ctx.currentTime - p.startAt) / BEAT_SECONDS);
        if (idx >= p.from && idx < notes.length) setPlayIndex((cur) => (cur === idx ? cur : idx));
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing, notes.length]);

  useEffect(() => () => {
    const p = playerRef.current;
    if (p) for (const osc of p.nodes) { try { osc.stop(); } catch { /* */ } }
    if (ctxRef.current && ctxRef.current.state !== "closed") void ctxRef.current.close();
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
  }, []);

  const midiHref = useMemo(
    () => (phase === "recognized" && notes.length > 0 ? URL.createObjectURL(new Blob([notesToMidi(notes) as BlobPart], { type: "audio/midi" })) : null),
    [phase, notes],
  );
  const xmlHref = useMemo(
    () => (phase === "recognized" && notes.length > 0 ? URL.createObjectURL(new Blob([notesToMusicXml(notes)], { type: "application/xml" })) : null),
    [phase, notes],
  );
  useEffect(() => () => {
    if (midiHref) URL.revokeObjectURL(midiHref);
    if (xmlHref) URL.revokeObjectURL(xmlHref);
  }, [midiHref, xmlHref]);

  const resetDateText = useMemo(() => {
    const match = /^(\d{4})-(\d{2})$/.exec(quota?.period ?? "");
    const date = match
      ? new Date(Number(match[1]), Number(match[2]), 1)
      : new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1);
    return date.toLocaleDateString("en", { month: "long", day: "numeric" });
  }, [quota]);

  const showError = useCallback((code: string) => {
    setPhase("error");
    setErrorCode(code);
    requestAnimationFrame(() => {
      outputRef.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" });
    });
  }, []);

  const handleFile = useCallback(async (file: File) => {
    if (phase === "working") return;
    const name = file.name.toLowerCase();
    const isPdf = name.endsWith(".pdf") || file.type === "application/pdf";
    const isImage = /\.(png|jpe?g)$/.test(name) || file.type === "image/png" || file.type === "image/jpeg";
    if (!isPdf && !isImage) { showError("unsupported_format"); return; }
    if (file.size > MAX_FILE_BYTES) { showError("too_large"); return; }
    const current = readQuota();
    if (current.used >= current.limit) {
      setQuota(current);
      setLimitHit(true);
      return;
    }
    setLimitHit(false);
    setErrorCode(null);
    setFileMeta({ name: file.name, kb: Math.max(1, Math.round(file.size / 1024)) });
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    const nextPreview = file.type.startsWith("image/") ? URL.createObjectURL(file) : null;
    previewRef.current = nextPreview;
    setPreview(nextPreview);
    stopNodes();
    setNotes([]);
    setStaves([]);
    setPageSize(null);
    setPhase("working");
    setStage(1);
    try {
      await nextPaint();
      const canvas = await fileToCanvas(file, isPdf ? "pdf" : "image");
      setStage(2);
      await nextPaint();
      const outcome = recognize(canvas, (s) => setStage(s));
      if (!outcome.ok) { showError(outcome.reason); return; }
      setQuota(consumeQuota());
      setNotes(outcome.result.notes);
      setStaves(outcome.result.staves);
      setPageSize({ w: outcome.result.width, h: outcome.result.height });
      setPhase("recognized");
      requestAnimationFrame(() => {
        outputRef.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" });
      });
    } catch {
      showError("corrupt");
    }
  }, [phase, showError, stopNodes]);

  const onInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    // The input's value is left alone here: clearing it during the change
    // dispatch (the old `event.target.value = ""`) emptied the picker's
    // selection before any reader of input.files saw it, so the file
    // "kept 0 of 1". Re-choosing the same file is re-enabled by clearing
    // on click instead, in onChoose, before the picker opens.
    const file = event.target.files?.[0];
    if (file) void handleFile(file);
  };

  const onChoose = () => {
    const current = readQuota();
    if (current.used >= current.limit) {
      setQuota(current);
      setLimitHit(true);
      return;
    }
    if (inputRef.current) inputRef.current.value = "";
    inputRef.current?.click();
  };

  const reset = () => {
    stopNodes();
    if (previewRef.current) { URL.revokeObjectURL(previewRef.current); previewRef.current = null; }
    setPreview(null);
    setFileMeta(null);
    setNotes([]);
    setStaves([]);
    setPageSize(null);
    setPhase("idle");
    setErrorCode(null);
    setStage(0);
    setLimitHit(false);
  };

  const updateNote = (index: number, patch: Partial<Note>) => {
    setNotes((prev) => prev.map((note, i) => (i === index ? { ...note, ...patch } : note)));
  };
  const removeNote = (index: number) => {
    stopNodes();
    setNotes((prev) => prev.filter((_, i) => i !== index));
  };

  const errorText = (() => {
    switch (errorCode) {
      case "unsupported_format": return t.errUnsupported;
      case "too_large": return t.errTooLarge;
      case "no_staves": return t.errNoStaves;
      case "no_notes": return t.errNoNotes;
      case "corrupt": return t.errCorrupt;
      default: return t.errGeneric;
    }
  })();

  const stageName = stage <= 1 ? t.stage1 : stage === 2 ? t.stage2 : stage === 3 ? t.stage3 : t.stage4;

  let output: ReactNode;
  if (phase === "working") {
    output = (
      <div>
        <p className="smtm-stage">{stageName}</p>
        <div className="smtm-progress" role="progressbar" aria-label={t.progressLabel} aria-valuemin={0} aria-valuemax={100} aria-valuenow={stage * 25} aria-valuetext={stageName}>
          <div className="smtm-progress-fill" style={{ width: `${(stage / STAGE_COUNT) * 100}%` }} />
        </div>
        <p className="smtm-privacy">{t.workingLine}</p>
      </div>
    );
  } else if (phase === "error") {
    output = (
      <div className="smtm-error-box" role="alert">
        <p>{errorText}</p>
        <button type="button" className="ss-quiet" onClick={reset}>{t.startOver}</button>
      </div>
    );
  } else if (phase === "recognized") {
    const offerShown = offer !== null && offerIsShowable(offer);
    output = (
      <div>
        {pageSize ? (
          <div className="smtm-strip-scroll">
            <div className="smtm-strip" style={{ aspectRatio: `${pageSize.w} / ${pageSize.h}` }}>
              {staves.map((staff, si) =>
                staff.lines.map((y, li) => (
                  <span key={`line-${si}-${li}`} aria-hidden="true" className="smtm-staffline" style={{ top: `${(y / pageSize.h) * 100}%` }} />
                )),
              )}
              {notes.map((note, i) => {
                const staff = staves[note.staff];
                if (!staff) return null;
                const classes = [
                  "smtm-dot",
                  note.hollow ? "smtm-dot-hollow" : "",
                  note.wide ? "smtm-dot-wide" : "",
                  i === playIndex ? "is-playing" : "",
                ].filter(Boolean).join(" ");
                return (
                  <button
                    key={i}
                    type="button"
                    data-note
                    data-pitch={note.pitch}
                    data-beats={note.beats}
                    className={classes}
                    title={`${pitchName(note.pitch)} — ${note.beats} beats`}
                    style={{ left: `${(note.x / pageSize.w) * 100}%`, top: `${(note.y / pageSize.h) * 100}%` }}
                    aria-label={formatMessage(t.noteAria, { pitch: pitchName(note.pitch), beats: note.beats })}
                    onClick={() => startPlayback(i)}
                  />
                );
              })}
            </div>
          </div>
        ) : null}
        <p className="smtm-summary" role="status">{formatMessage(t.resultSummary, { notes: notes.length, staves: staves.length })}</p>
        <div className="smtm-transport">
          <button type="button" className="ss-primary" onClick={togglePlay}>{playing ? t.pause : t.play}</button>
          {midiHref ? (
            <a className="ss-secondary smtm-download" href={midiHref} download="sheet-music.mid" data-shipsite-export="midi">{t.downloadMidi}</a>
          ) : null}
          {xmlHref ? (
            <a className="ss-secondary smtm-download" href={xmlHref} download="sheet-music.musicxml" data-shipsite-export="musicxml">{t.downloadMusicXml}</a>
          ) : null}
        </div>
        <section className="smtm-correct">
          <h3>{t.correctionsTitle}</h3>
          <p className="smtm-privacy">{t.correctionsHint}</p>
          <div className="smtm-table-wrap">
            <table className="smtm-table">
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">{t.pitchLabel}</th>
                  <th scope="col">{t.beatsLabel}</th>
                  <th scope="col"><span className="visually-hidden">{t.removeNote}</span></th>
                </tr>
              </thead>
              <tbody>
                {notes.map((note, i) => (
                  <tr key={i} className={i === playIndex ? "is-playing" : undefined}>
                    <td>{i + 1}</td>
                    <td>
                      <button type="button" className="ss-quiet" onClick={() => startPlayback(i)}>{pitchName(note.pitch)}</button>
                    </td>
                    <td>
                      <span className="ss-select-wrap">
                        <select
                          value={note.pitch}
                          onChange={(event) => updateNote(i, { pitch: Number(event.target.value) })}
                          aria-label={formatMessage(t.removeNote, { n: `${i + 1}` }).replace(/^Remove note/, t.pitchLabel)}
                        >
                          {PITCHES.map((p) => <option key={p} value={p}>{pitchName(p)}</option>)}
                        </select>
                      </span>
                    </td>
                    <td>
                      <span className="ss-select-wrap">
                        <select
                          value={note.beats}
                          onChange={(event) => updateNote(i, { beats: Number(event.target.value) })}
                          aria-label={`${t.beatsLabel} ${i + 1}`}
                        >
                          {BEAT_OPTIONS.map((b) => <option key={b} value={b}>{b}</option>)}
                        </select>
                      </span>
                    </td>
                    <td>
                      <button type="button" className="ss-quiet" onClick={() => removeNote(i)} aria-label={formatMessage(t.removeNote, { n: i + 1 })}>✕</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        {offerShown ? (
          <div className="smtm-offer">
            <OfferCard moment="result" offer={offer} title={t.offerTitle} bullets={[t.offerBullet1, t.offerBullet2, t.offerBullet3]} />
          </div>
        ) : null}
        <div className="smtm-reset">
          <button type="button" className="ss-quiet" onClick={reset}>{t.startOver}</button>
        </div>
      </div>
    );
  } else {
    output = <p className="smtm-waiting">{t.toolIntro}</p>;
  }

  const outputState = phase === "recognized" ? "recognized" : phase === "idle" ? "waiting" : phase;

  return (
    <section
      id="converter"
      className="ss-tool smtm"
      data-capability="score-to-midi"
      data-operation="tool-spec"
      data-state={phase === "recognized" ? "result" : phase}
      data-error={phase === "error" ? errorCode ?? "error" : undefined}
      aria-busy={phase === "working" || undefined}
    >
      <div className="smtm-grid">
        <div className="smtm-input-col">
          <div
            className={`ss-drop smtm-drop${dragOver ? " is-dragover" : ""}`}
            onDragOver={(event) => event.preventDefault()}
            onDragEnter={(event) => { event.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragOver(false);
              const file = event.dataTransfer.files?.[0];
              if (file) void handleFile(file);
            }}
          >
            <input
              ref={inputRef}
              type="file"
              accept=".png,.jpg,.jpeg,.pdf,image/png,image/jpeg,application/pdf"
              data-tool-input="score"
              className="smtm-file-input"
              aria-label={t.chooseFile}
              onChange={onInputChange}
            />
            <p className="smtm-drop-title">{t.dropHint}</p>
            <button type="button" className="ss-primary smtm-choose" data-jtbd-action="convert" onClick={onChoose}>{t.chooseFile}</button>
            <p className="smtm-drop-note">{t.fileTypes}</p>
          </div>
          {fileMeta ? (
            <div className="smtm-file-line">
              {preview ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={preview} alt={t.previewAlt} className="smtm-preview" width={64} height={84} />
              ) : null}
              <div className="smtm-file-meta">
                <p className="smtm-file-name">{fileMeta.name}</p>
                <p className="smtm-file-size">{fileMeta.kb} KB</p>
                <button type="button" className="ss-quiet" onClick={onChoose}>{t.changeFile}</button>
              </div>
            </div>
          ) : null}
          {limitHit ? (
            <div className="smtm-limit" role="status">
              {offer !== null && offerIsShowable(offer) ? (
                <LimitCard offer={offer} title={t.limitTitle}
                  limit={{ free: 5, paid: 100, unit: "page" }}
                  freeLabel={t.limitFree}
                  paidLabel={t.limitPaid}
                  workaround={formatMessage(t.limitBody, { date: resetDateText })}
                />
              ) : (
                <>
                  <p className="smtm-limit-title">{t.limitTitle}</p>
                  <p>{formatMessage(t.limitBody, { date: resetDateText })}</p>
                </>
              )}
            </div>
          ) : null}
        </div>
        <div className="smtm-output-col">
          <div ref={outputRef} data-tool-output data-state={outputState}>{output}</div>
        </div>
      </div>
      {quota !== null && phase === "recognized" ? (
        <p className="smtm-quota">{formatMessage(t.quotaLeft, { left: quota.limit - quota.used, limit: quota.limit })}</p>
      ) : null}
    </section>
  );
}
