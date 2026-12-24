// The home page: the converter leads, then the page answers what a first-time
// visitor asks — how it works, what it does honestly and well, where it
// struggles — and ends back at the tool. Copy comes from content/home.json
// (frozen); every word the page's own code writes comes from lib/ui-strings.

import { SiteFooter, SiteHeader } from "@/components/site/SiteChrome";
import type { PaywallOffer } from "@/components/Paywall";
import type { PageSection, PageTable } from "@/lib/content";
import { uiStringsFor } from "@/lib/ui-strings";
import ScoreToMidiTool from "./score-to-midi/ScoreToMidiTool";
import { Closing } from "@/components/Layout";
import { CopyText } from "./CopyText";
import type { NativeRouteProps } from "./registry";

export default function HomePage({ content, config }: NativeRouteProps) {
  const t = uiStringsFor(config.language);

  // Sales are paused this launch (free-first launch: Google sign-in keys and
  // the payment platform are not wired yet — lib/site-config.json). When the
  // owner opens them, this offer — the pricing contract's entry tier, Pro
  // with its 10-day free trial — turns the tool's limit and result cards on
  // by itself; nothing else on the page changes.
  const offer: PaywallOffer | null = config.publicSalesAllowed === true
    ? {
        id: "pro-trial",
        tierId: "pro",
        button: t.offerButton,
        terms: t.offerTerms,
        href: "/api/pay/checkout?plan=pro&offer=pro-trial",
      }
    : null;

  const faq = content.faq ?? [];
  const faqSection = (content.sections ?? []).find((section) => section.id === "faq");
  const closing = (content.sections ?? []).find((section) => section.id === "closing");
  // The newest "(read YYYY-MM-DD)" fact-check date in the copy, shown as a
  // visible last-updated line (it also feeds the page's JSON-LD dateModified).
  const updated = content.sections
    .flatMap((s) => [
      ...((s.items ?? []).map((i) => i.body.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? null)),
      ...((s.table?.rows ?? []).map((r) => r.cells.join(" ").match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? null)),
      s.table?.lastCheckedAt ?? null,
    ])
    .filter((d): d is string => d !== null)
    .sort()
    .at(-1) ?? content.dateModified ?? null;
  const updatedLabel = updated ? t.lastUpdated.replace("{date}", updated) : null;

  return (
    <>
      <SiteHeader config={config} />
      <main id="main" className="site-container">
        <section className="hero">
          <h1>{content.h1}</h1>
        </section>

        <ScoreToMidiTool strings={t} offer={offer} />

        <div className="hero-under">
          <p className="hero-lede"><CopyText text={content.heroText} /></p>
          <div className="hero-ctas">
            {content.ctas?.map((cta) => (
              <a key={`${cta.href}-${cta.label}`} className="ss-quiet" href={cta.href}>{cta.label}</a>
            ))}
          </div>
          {updatedLabel ? (
            <p className="ss-hint">
              <time dateTime={updated ?? undefined}>{updatedLabel}</time>
            </p>
          ) : null}
        </div>

        {content.sections
          .filter((section) => section.id !== "closing" && section.id !== "faq")
          .map((section) => {
            if (section.id === "how-it-works") return <StepsSection key={section.id} section={section} />;
            if (section.id === "limitations") return <CardsSection key={section.id} section={section} />;
            return <ItemsSection key={section.id} section={section} />;
          })}

        {faq.length > 0 ? (
          <section id="faq" className="home-section faq-section">
            <h2>{t.faqTitle}</h2>
            {faqSection?.body ? <p className="section-body"><CopyText text={faqSection.body} /></p> : null}
            <div className="faq-list">
              {faq.map((item) => (
                <div key={item.question}>
                  <h3>{item.question}</h3>
                  <p><CopyText text={item.answer} /></p>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        {closing ? (
          <Closing
            id={closing.id}
            title={closing.title}
            line={closing.body}
            action={<a className="ss-primary" href="#converter">{t.closingLink}</a>}
          />
        ) : null}

      </main>

      <SiteFooter config={config} />
    </>
  );
}

function ItemsSection({ section }: { section: PageSection }) {
  return (
    <section className="home-section" id={section.id}>
      <h2>{section.title}</h2>
      {section.body ? <p className="section-body"><CopyText text={section.body} /></p> : null}
      {section.items?.length ? (
        <div className="explain-grid">
          {section.items.map((item) => (
            <div key={item.title} className="explain-item">
              <h3>{item.title}</h3>
              <p><CopyText text={item.body} /></p>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function StepsSection({ section }: { section: PageSection }) {
  return (
    <section className="home-section" id={section.id}>
      <h2>{section.title}</h2>
      {section.body ? <p className="section-body"><CopyText text={section.body} /></p> : null}
      <div className="steps-flow">
      {section.steps?.length ? (
        <ol className="steps">
          {section.steps.map((step) => (
            <li key={step.title}>
              <div>
                <h3>{step.title}</h3>
                <p><CopyText text={step.body} /></p>
              </div>
            </li>
          ))}
        </ol>
      ) : null}
      {section.image ? (
        <figure className="home-figure">
          <img src={section.image.src} alt={section.image.alt} width={480} loading="lazy" />
          {section.image.caption ? <figcaption>{section.image.caption}</figcaption> : null}
        </figure>
      ) : null}
      </div>
      {section.table ? <SectionTable table={section.table} /> : null}
    </section>
  );
}

function CardsSection({ section }: { section: PageSection }) {
  return (
    <section className="home-section" id={section.id}>
      <h2>{section.title}</h2>
      {section.body ? <p className="section-body"><CopyText text={section.body} /></p> : null}
      {section.items?.length ? (
        <div className="cards-grid">
          {section.items.map((item) => (
            <div key={item.title} className="card-item">
              <h3>{item.title}</h3>
              <p><CopyText text={item.body} /></p>
            </div>
          ))}
        </div>
      ) : null}
      {section.table ? <SectionTable table={section.table} /> : null}
    </section>
  );
}

function SectionTable({ table }: { table: PageTable }) {
  return (
    <div className="compare-wrap">
      <table className="compare-table compare-table-plain">
        <caption>
          {table.caption}
          {table.lastCheckedAt ? (
            <span className="compare-checked">
              <time dateTime={table.lastCheckedAt}>{table.lastCheckedAt}</time>
            </span>
          ) : null}
        </caption>
        <thead>
          <tr>
            <th scope="col" className="compare-rowhead" aria-label="Detail" />
            {table.columns.map((column) => (
              <th key={column} scope="col">{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row) => (
            <tr key={row.cells[0]}>
              {row.cells.map((cell, index) =>
                index === 0 ? (
                  <th key={index} scope="row">{cell}</th>
                ) : (
                  <td key={index}>{cell}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
