import { CopyText } from "./CopyText";
import type { PageContent } from "@/lib/content";
import type { SiteConfig } from "@/lib/site-config";
import { uiStringsFor } from "@/lib/ui-strings";

// The document pages — privacy, terms, cookie policy, refunds — share one
// composition on purpose: a page head, then the sections as plain readable
// prose in the site's own type, links in the accent, no imagery and no
// cards. Their only job is to be read; each one ends back at the tool.
export function DocPage({ content, config }: { content: PageContent; config: SiteConfig }) {
  const t = uiStringsFor(config.language);
  const sections = content.sections ?? [];
  return (
    <main id="main" className="site-container">
      <div className="doc">
        <header className="page-head">
          <h1>{content.h1}</h1>
          <p className="page-lede"><CopyText text={content.heroText} /></p>
        </header>
        {sections.map((section) => (
          <section key={section.id} id={section.id} className="doc-section">
            <h2>{section.title}</h2>
            {section.body ? <p className="doc-body"><CopyText text={section.body} /></p> : null}
            {section.items?.length ? (
              <div className="doc-items">
                {section.items.map((item) => (
                  <div key={item.title} className="doc-item">
                    <h3>{item.title}</h3>
                    <p><CopyText text={item.body} /></p>
                  </div>
                ))}
              </div>
            ) : null}
          </section>
        ))}
        {content.faq?.length ? (
          <section id="faq" className="doc-section">
            <h2>{t.faqTitle}</h2>
            <div className="faq-list">
              {content.faq.map((item) => (
                <div key={item.question}>
                  <h3>{item.question}</h3>
                  <p><CopyText text={item.answer} /></p>
                </div>
              ))}
            </div>
          </section>
        ) : null}
        <div className="doc-back">
          <a className="ss-quiet" href="/">{t.docBackToTool}</a>
        </div>
      </div>
    </main>
  );
}
