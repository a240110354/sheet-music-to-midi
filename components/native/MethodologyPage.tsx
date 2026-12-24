import { SiteFooter, SiteHeader } from "../site/SiteChrome";

import { CopyText } from "./CopyText";
import { uiStringsFor } from "@/lib/ui-strings";
import type { NativeRouteProps } from "./registry";

// The methodology guide: how the recognition engine reads a score, from
// image to playable MIDI. It renders the frozen copy with the site's shared
// components — the same page head, explain grid and FAQ list the pricing
// and home pages use — and hands the reader back to the converter and the
// pricing page through the copy's own calls to action. Content only: it
// adds no control and no new look.
export default function MethodologyPage({ content, config }: NativeRouteProps) {
  const sections = content.sections ?? [];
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
            {section.image ? (
              <figure className="page-figure">
                <img src={section.image.src} alt={section.image.alt} loading="lazy" />
                {section.image.caption ? <figcaption>{section.image.caption}</figcaption> : null}
              </figure>
            ) : null}
            {section.body ? (
              <p>
                <CopyText text={section.body} />
              </p>
            ) : null}
            {section.id === "how-recognition-works" && section.items?.length ? (
              <>
                <h3>{section.items[0].title}</h3>
                <p><CopyText text={section.items[0].body} /></p>
                <div className="ss-scroll">
                  <table>
                    <caption>Filled noteheads in treble clef (4/4, no sharps or flats)</caption>
                    <thead>
                      <tr><th scope="col">Position</th><th scope="col">Stem</th><th scope="col">Note</th></tr>
                    </thead>
                    <tbody>
                      <tr><th scope="row">Bottom line</th><td>Plain</td><td>E, quarter note</td></tr>
                      <tr><th scope="row">First space</th><td>Plain</td><td>F, quarter note</td></tr>
                      <tr><th scope="row">First space</th><td>One flag</td><td>F, eighth note</td></tr>
                    </tbody>
                  </table>
                </div>
                {section.items[1] ? (
                  <p><strong>{section.items[1].title}.</strong>{" "}<CopyText text={section.items[1].body} /></p>
                ) : null}
              </>
            ) : section.items?.length ? (
              <div className="explain-grid">
                {section.items.map((item) => (
                  <div key={item.title} className="explain-item">
                    <h3>{item.title}</h3>
                    <p>
                      <CopyText text={item.body} />
                    </p>
                  </div>
                ))}
              </div>
            ) : null}
          </section>
        ))}
        {content.faq?.length ? (
          <section id="faq" className="page-section" aria-label="Questions about the method">
            <h2>Questions about the method</h2>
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
