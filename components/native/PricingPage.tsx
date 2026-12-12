import { SiteFooter, SiteHeader } from "../site/SiteChrome";
import type { PageSection } from "../../lib/content";

import { CopyText } from "./CopyText";
import type { NativeRouteProps } from "./registry";

// The pricing page: plans side by side first, then the comparison the
// figures come from, the billing questions, and the way back to the
// converter. Paid checkouts stay off the page while the owner's free-first
// launch keeps sales paused (publicSalesAllowed is false): the page shows
// what each plan costs and includes, and its one action starts free.
export default function PricingPage({ content, config }: NativeRouteProps) {
  const sections = content.sections ?? [];
  const freeCta = (content.ctas ?? []).find((cta) => cta.action !== "checkout");
  return (
    <>
      <SiteHeader config={config} />
      <main id="main" className="site-container">
        <header className="page-head">
          <h1>{content.h1}</h1>
          <p className="page-lede">
            <CopyText text={content.heroText} />
          </p>
          {freeCta ? (
            <p className="page-ctas">
              <a className="ss-primary" href={freeCta.href}>
                {freeCta.label}
              </a>
            </p>
          ) : null}
        </header>
        {sections.map((section) => {
          if (section.id === "plans") return <Plans key={section.id} section={section} />;
          // Any section carrying a table renders as one: the plan comparison
          // and the converter-cost table (what other tools charge today).
          if (section.table)
            return (
              <Comparison
                key={section.id}
                section={section}
                // Only the plan comparison marks its middle column; the
                // converter-cost table is plain reference data.
                tableClassName={section.id === "comparison" ? "compare-table compare-table--plans" : "compare-table"}
              />
            );
          if (section.id === "faq") return <BillingQuestions key={section.id} section={section} content={content} />;
          if (section.id === "cta") {
            return (
              <section key={section.id} id={section.id} className="page-section">
                <h2>{section.title}</h2>
                <p>
                  <CopyText text={section.body ?? ""} />
                </p>
                {freeCta ? (
                  <p className="page-ctas">
                    <a className="ss-primary" href={freeCta.href}>
                      {freeCta.label}
                    </a>
                  </p>
                ) : null}
              </section>
            );
          }
          return null;
        })}
      </main>
      <SiteFooter config={config} />
    </>
  );
}

function Plans({ section }: { section: PageSection }) {
  return (
    <section className="page-section" id={section.id}>
      <h2>{section.title}</h2>
      <p>
        <CopyText text={section.body ?? ""} />
      </p>
      <div className="plans">
        {(section.items ?? []).map((item) => {
          // The copy names each plan "Free - for trying..."; the card shows
          // the name large and the audience under it.
          const dash = item.title.indexOf(" - ");
          const name = dash === -1 ? item.title : item.title.slice(0, dash);
          const audience = dash === -1 ? "" : item.title.slice(dash + 3);
          return (
            <article className="plan" key={item.title}>
              <h3 className="plan-name">
                {name}
                {item.comingSoon ? <span className="plan-soon">Coming soon</span> : null}
              </h3>
              {audience ? <p className="plan-audience">{audience}</p> : null}
              <p className="plan-terms">
                <CopyText text={item.body} />
              </p>
            </article>
          );
        })}
      </div>
    </section>
  );
}

function Comparison({ section, tableClassName = "compare-table" }: { section: PageSection; tableClassName?: string }) {
  const table = section.table;
  if (!table) return null;
  return (
    <section className="page-section" id={section.id}>
      <h2>{section.title}</h2>
      <p>
        <CopyText text={section.body ?? ""} />
      </p>
      <div className="compare-wrap">
        <table className={tableClassName}>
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
              {table.columns.map((column) => (
                <th key={column} scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row) => (
              <tr key={row.cells[0]}>
                {row.cells.map((cell, index) =>
                  index === 0 ? (
                    <th key={index} scope="row">
                      {cell}
                    </th>
                  ) : (
                    <td key={index}>{cell}</td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function BillingQuestions({ section, content }: { section: PageSection; content: NativeRouteProps["content"] }) {
  return (
    <section className="page-section" id={section.id}>
      <h2>{section.title}</h2>
      <p>
        <CopyText text={section.body ?? ""} />
      </p>
      <div className="faq-list">
        {(content.faq ?? []).map((item) => (
          <div key={item.question}>
            <h3>{item.question}</h3>
            <p>
              <CopyText text={item.answer} />
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}
