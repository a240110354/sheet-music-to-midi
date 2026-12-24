import { SiteFooter, SiteHeader } from "../site/SiteChrome";

import { CopyText } from "./CopyText";
import { uiStringsFor } from "@/lib/ui-strings";
import type { NativeRouteProps } from "./registry";

// The sheet-music-to-MusicXML guide. It renders the frozen copy with the
// site's shared components — the same page head, explain grid and FAQ list
// the methodology and pricing pages use — and hands the reader to the
// converter and back to the methodology page through the copy's own links.
// Content only: it adds no control and no new look.
export default function GuidePage({ content, config }: NativeRouteProps) {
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
            {section.body ? (
              <p>
                <CopyText text={section.body} />
              </p>
            ) : null}
            {section.items?.length ? (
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
          <section id="faq" className="page-section" aria-label="Questions about MusicXML">
            <h2>Questions about MusicXML</h2>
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
