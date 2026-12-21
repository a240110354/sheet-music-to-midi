import { SiteFooter, SiteHeader } from "../site/SiteChrome";

import { CopyText } from "./CopyText";
import { uiStringsFor } from "@/lib/ui-strings";
import type { PageSection, SiteConfig } from "@/lib/content";

// The about page: quiet, two-column reading in the home's system. The head
// carries the h1, the lead and the one way to reach the owner; the method
// sits first as prose, the honest limits and the who-runs-it aside share a
// row, and the page closes on the same "Write to the owner" action.
export default function AboutPage({
  content,
  config,
}: {
  content: { h1?: string; heroText?: string; ctas?: { label: string; href: string; primary?: boolean }[]; sections?: PageSection[] };
  config: SiteConfig;
}) {
  const t = uiStringsFor(config.language);
  const sections = content.sections ?? [];
  const [how, limits, who] = sections;
  const cta = content.ctas?.[0];
  return (
    <>
      <SiteHeader config={config} />
      <main id="main" className="site-container">
        <header className="page-head">
          <h1>{content.h1}</h1>
          <p className="page-lede">
            <CopyText text={content.heroText ?? ""} />
          </p>
          {cta ? (
            <p className="page-ctas">
              <a className={cta.primary ? "ss-primary" : "ss-quiet"} href={cta.href}>
                {cta.label}
              </a>
            </p>
          ) : null}
        </header>
        {how ? (
          <section id={how.id} className="page-section">
            <h2>{how.title}</h2>
            <p>
              <CopyText text={how.body ?? ""} />
            </p>
          </section>
        ) : null}
        {limits || who ? (
          <div className="about-grid">
            {limits ? (
              <section id={limits.id} className="page-section">
                <h2>{limits.title}</h2>
                <p>
                  <CopyText text={limits.body ?? ""} />
                </p>
              </section>
            ) : null}
            {who ? (
              <aside id={who.id} className="about-aside" aria-label={who.title}>
                <h2>{who.title}</h2>
                <p>
                  <CopyText text={who.body ?? ""} />
                </p>
                <p className="ss-hint">
                  <a href="/contact/">{t.writeToOwner ?? "Write to the owner"}</a>
                </p>
              </aside>
            ) : null}
          </div>
        ) : null}
      </main>
      <SiteFooter config={config} />
    </>
  );
}
