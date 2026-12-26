import { SiteFooter, SiteHeader } from "../site/SiteChrome";

import { normalizeRoutePath } from "@/lib/site-config";

import { CopyText } from "./CopyText";
import { uiStringsFor } from "@/lib/ui-strings";
import type { NativeRouteProps } from "./registry";

// The sheet-music-to-MusicXML guide. It renders the frozen copy with the
// site's shared components — the same page head, explain grid and FAQ list
// the methodology and pricing pages use — and hands the reader to the
// converter and back to the methodology page through the copy's own links.
// Content only: it adds no control and no new look.
// Splits a section body on blank lines into short paragraphs; a block whose
// lines begin "1. ", "2. "… renders as an ordered list, so a long body reads
// as steps instead of a wall of text.
type SectionTable = { caption?: string; columns: string[]; rows: string[][] };

function SectionBody({ text }: { text: string }) {
  const blocks = text.split(/\n\s*\n/);
  return (
    <>
      {blocks.map((block, i) => {
        const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
        if (lines.length > 0 && lines.every((l) => /^-\s/.test(l))) {
          return (
            <ul key={i}>
              {lines.map((line, j) => (
                <li key={j}>
                  <CopyText text={line.replace(/^-\s+/, "")} />
                </li>
              ))}
            </ul>
          );
        }
        if (lines.length > 0 && lines.every((l) => /^\d+\.\s/.test(l))) {
          return (
            <ol key={i}>
              {lines.map((line, j) => (
                <li key={j}>
                  <CopyText text={line.replace(/^\d+\.\s+/, "")} />
                </li>
              ))}
            </ol>
          );
        }
        return <p key={i}><CopyText text={block} /></p>;
      })}
    </>
  );
}

export default function GuidePage({ content, config, route }: NativeRouteProps) {
  const sections = content.sections ?? [];
  const faqHeading = content.faqHeading ?? "Questions about MusicXML";
  const faqAriaLabel = content.faqAriaLabel ?? "Questions about MusicXML";
  return (
    <>
      <SiteHeader config={config} />
      <main id="main" className="site-container">
        <header className="page-head">
          <h1>{content.h1}</h1>
          <p className="page-lede">
            <CopyText text={content.heroText} />
          </p>
          {content.dateModified ? (
            <p className="ss-hint">
              <time dateTime={content.dateModified}>
                {uiStringsFor(config.language).lastUpdated.replace("{date}", content.dateModified)}
              </time>
            </p>
          ) : null}
          {content.ctas?.length ? (
            <p className="page-ctas">
              {content.ctas.map((cta) => (
                <a key={cta.href + cta.label} className={cta.primary ? "ss-primary" : "ss-quiet"} href={cta.href}>
                  {cta.label}
                </a>
              ))}
            </p>
          ) : null}
        </header>
        {sections.map((section) => (
          <section key={section.id} id={section.id} className="page-section">
            {(section.aliases ?? []).map((alias) => (
              <span key={alias} id={alias} aria-hidden="true" />
            ))}
            <h2>{section.title}</h2>
            <div className="ss-body" data-aside={(section as unknown as { aside?: string }).aside ? "" : undefined}>
              <div className="ss-flow">
            {section.body ? (
              <SectionBody text={section.body} />
            ) : null}
            {section.table ? (
              (() => {
                const table = (section as unknown as { table?: SectionTable }).table;
                return (
                  <figure>
                    <div className="ss-scroll">
                      <table>
                        {table?.caption ? <caption>{table.caption}</caption> : null}
                        <thead>
                          <tr>
                            {(table?.columns ?? []).map((c) => (
                              <th key={c} scope="col">{c}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {(table?.rows ?? []).map((row, r) => (
                            <tr key={r}>
                              {row.map((cell, cIdx) =>
                                cIdx === 0 ? (
                                  <th key={cIdx} scope="row">{cell}</th>
                                ) : (
                                  <td key={cIdx}>{cell}</td>
                                ),
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </figure>
                );
              })()
            ) : null}
            {section.items?.length ? (
              <div className="explain-grid">
                {section.items.map((item) => (
                  <div key={item.title} className="explain-item">
                    <h3>{item.title}</h3>
                    <SectionBody text={item.body} />
                  </div>
                ))}
              </div>
            ) : null}
              </div>
              {(section as unknown as { aside?: string }).aside ? (
                <aside className="ss-flow">
                  <SectionBody text={(section as unknown as { aside: string }).aside} />
                </aside>
              ) : null}
            </div>
          </section>
        ))}
        {normalizeRoutePath(route.path) === "/sheet-music-to-musicxml" ? (
          <p className="ss-hint">
            Reading about MIDI playback instead? The{" "}
            <a href="/how-it-works/">how sheet music to MIDI conversion works</a> guide explains
            what the recognition does, step by step.
          </p>
        ) : null}
        {normalizeRoutePath(route.path) === "/how-it-works" ? (
          <p className="ss-hint">
            Want the technology behind those steps? The{" "}
            <a href="/what-is-optical-music-recognition/">what is optical music recognition</a>{" "}
            guide explains how OMR reads a score and where it struggles.
          </p>
        ) : null}
        {normalizeRoutePath(route.path) === "/what-is-optical-music-recognition" ? (
          <p className="ss-hint">
            For the same stages walked through on this site's converter, read the{" "}
            <a href="/how-it-works/">how sheet music to MIDI conversion works</a> guide.
          </p>
        ) : null}
        {content.faq?.length ? (
          <section id="faq" className="page-section" aria-label={faqAriaLabel}>
            <h2>{faqHeading}</h2>
            <div className="faq-list">
              {content.faq.map((item) => (
                <div key={item.question}>
                  <h3>{item.question}</h3>
                  <p>
                    <CopyText text={item.answer} />
                  </p>
                </div>
              ))}
            </div>
          </section>
        ) : null}
      </main>
      <SiteFooter config={config} />
    </>
  );
}
