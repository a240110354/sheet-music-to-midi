// ScoreView.tsx — the converter's result visual: the recognized page with its
// note dots, a playhead that follows playback, and per-note pitch correction
// by dragging. The parent owns playback and hands down a playhead <line> ref;
// this component positions dots (page pixels), lets the visitor drag one up or
// down the staff to fix its pitch, and commits the change upward.

import { useEffect, useRef, useState, type MutableRefObject, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { formatMessage, type UiStrings } from "@/lib/ui-strings";
import { noteParts, stepPitch } from "./engine";
import type { ScorePage, TimedNote, TimedSystem } from "./engine";

export type ScoreViewProps = {
  strings: UiStrings;
  pageUrl: string | null;
  page: ScorePage | undefined;
  notes: TimedNote[];
  systems: TimedSystem[];
  pageNumber: number;
  totalPages: number;
  onPage: (n: number) => void;
  playingNoteId: number | null;
  onNotesChange: (notes: TimedNote[]) => void;
  onSeekFrom: (beat: number) => void;
  playheadRef: MutableRefObject<SVGLineElement | null>;
};

type DragState = { id: number; steps: number };

export default function ScoreView({
  strings: t,
  pageUrl,
  page,
  notes,
  systems,
  pageNumber,
  totalPages,
  onPage,
  playingNoteId,
  onNotesChange,
  onSeekFrom,
  playheadRef,
}: ScoreViewProps) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const [adjusting, setAdjusting] = useState(false);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<{ id: number; pitch0: number; y0: number; halfStep: number; el: SVGGElement | null; moved: boolean } | null>(null);
  const movedRef = useRef(false);

  const pageNotes = notes.filter((n) => n.page === pageNumber);

  const commit = (id: number, pitch0: number, steps: number) => {
    if (steps === 0) return;
    const pitch = stepPitch(pitch0, steps);
    const parts = noteParts(pitch);
    onNotesChange(
      notes.map((m) =>
        m.id === id ? { ...m, pitch, letter: parts.letter, octave: parts.octave, name: parts.name } : m,
      ),
    );
  };

  const onDotPointerDown = (n: TimedNote, halfStep: number, e: ReactPointerEvent<SVGGElement>) => {
    e.preventDefault();
    e.stopPropagation();
    movedRef.current = false;
    dragRef.current = { id: n.id, pitch0: n.pitch, y0: e.clientY, halfStep, el: e.currentTarget, moved: false };
    setDrag({ id: n.id, steps: 0 });
  };

  // While a dot is being dragged the preview move happens directly on the DOM
  // node (transform), so the drag stays smooth; the note's pitch is committed
  // to React state once, on release.
  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      const d = dragRef.current;
      const rect = svgRef.current?.getBoundingClientRect();
      if (!d || !rect || !page) return;
      const steps = Math.round(((e.clientY - d.y0) * (page.height / rect.height)) / d.halfStep);
      if (steps !== 0) {
        movedRef.current = true;
        d.moved = true;
        d.el?.setAttribute("transform", `translate(0 ${steps * d.halfStep})`);
      } else {
        d.el?.removeAttribute("transform");
      }
      setDrag({ id: d.id, steps });
    };
    const up = () => {
      const d = dragRef.current;
      if (d) {
        const rect = svgRef.current?.getBoundingClientRect();
        const steps = rect && page ? Math.round(((lastY(d) - d.y0) * (page.height / rect.height)) / d.halfStep) : 0;
        commit(d.id, d.pitch0, steps);
        d.el?.removeAttribute("transform");
      }
      dragRef.current = null;
      setDrag(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag, notes, page]);

  const lastY = (_d: unknown) => {
    // pointerup has no coordinates in Safari; the last committed preview steps
    // are already on the node, so read them back off the transform.
    const tf = dragRef.current?.el?.getAttribute("transform");
    const m = tf?.match(/translate\(0 ([\d.-]+)\)/);
    if (!m || !dragRef.current || !page || !svgRef.current) return dragRef.current?.y0 ?? 0;
    const steps = Number(m[1]) / dragRef.current.halfStep;
    const rect = svgRef.current.getBoundingClientRect();
    return dragRef.current.y0 + (steps * dragRef.current.halfStep) / (page.height / rect.height);
  };

  const onDotKeyDown = (n: TimedNote, e: ReactKeyboardEvent<SVGGElement>) => {
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      commit(n.id, n.pitch, e.key === "ArrowUp" ? -1 : 1);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSeekFrom(n.t);
    }
  };

  if (!page) return null;
  const ar = page.width / page.height;

  return (
    <div className="smtm-view">
      <div className="smtm-viewbar">
        <button
          type="button"
          className={`smtm-pagebtn${adjusting ? " is-active" : ""}`}
          aria-pressed={adjusting}
          onClick={() => setAdjusting((v) => !v)}
        >
          {t.adjustNotes}
        </button>
      </div>
      {totalPages > 1 ? (
        <div className="smtm-pages">
          {Array.from({ length: totalPages }, (_, i) => (
            <button
              key={i}
              type="button"
              className={`smtm-pagebtn${i === pageNumber ? " is-active" : ""}`}
              aria-current={i === pageNumber ? "true" : undefined}
              onClick={() => onPage(i)}
            >
              {formatMessage(t.pageLabel, { n: i + 1, total: totalPages })}
            </button>
          ))}
        </div>
      ) : null}
      <div className="smtm-strip">
        <div className="smtm-pagefit" style={{ aspectRatio: `${page.width} / ${page.height}`, maxWidth: `calc(min(42vh, 340px) * ${ar})` }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={pageUrl ?? undefined} alt={t.previewAlt} className="smtm-pageimg" draggable={false} />
          <svg
            ref={svgRef}
            viewBox={`0 0 ${page.width} ${page.height}`}
            className="smtm-overlay"
            role="group"
            aria-label={t.correctionsTitle}
          >
            {pageNotes.map((n) => {
              const sys = systems.find((s) => s.page === n.page && n.px >= s.x0 - 4 && n.px <= s.x1 + 4);
              const ls = sys ? (sys.bottom - sys.top) / 4 : 14;
              const r = Math.min(10, Math.max(3.2, ls * 0.42));
              const durable = n.beats >= 1.75;
              const cls = [
                "smtm-dot",
                n.hand === 1 ? "smtm-dot-low" : "",
                durable ? "smtm-dot-long" : "",
                playingNoteId === n.id ? "is-playing" : "",
                drag?.id === n.id && drag.steps !== 0 ? "is-drag" : "",
              ].filter(Boolean).join(" ");
              return (
                <g
                  key={n.id}
                  data-note
                  data-id={n.id}
                  data-pitch={n.pitch}
                  data-beats={n.beats}
                  {...(adjusting
                    ? {
                        role: "button" as const,
                        tabIndex: 0,
                        className: cls,
                        "aria-label": formatMessage(t.noteAria, { pitch: n.name, beats: n.beats, beat: Math.round(n.t * 100) / 100 }),
                        onPointerDown: (e: ReactPointerEvent<SVGGElement>) => onDotPointerDown(n, ls / 2, e),
                        onKeyDown: (e: ReactKeyboardEvent<SVGGElement>) => onDotKeyDown(n, e),
                        onClick: () => {
                          if (movedRef.current) {
                            movedRef.current = false;
                            return;
                          }
                          onSeekFrom(n.t);
                        },
                      }
                    : { className: cls })}
                >
                  <title>{`${n.name} — ${n.beats} beats`}</title>
                  <circle cx={n.px} cy={n.py} r={r} />
                  {durable ? <circle cx={n.px} cy={n.py} r={r * 0.42} className="smtm-dot-hole" /> : null}
                </g>
              );
            })}
            <line ref={playheadRef} className="smtm-playhead" x1={-20} y1={-20} x2={-20} y2={-20} opacity={0} />
          </svg>
        </div>
      </div>
      {adjusting ? <p className="smtm-privacy">{t.correctionsHint}</p> : null}
    </div>
  );
}
