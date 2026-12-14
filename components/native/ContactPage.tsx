import { SiteFooter, SiteHeader } from "../site/SiteChrome";
import { uiStringsFor } from "../../lib/ui-strings";
import type { PageSection } from "../../lib/content";

import { ContactForm } from "./ContactForm";
import { CopyText } from "./CopyText";
import type { NativeRouteProps } from "./registry";

// The contact page: the form is the way in and sits where the eye lands,
// with the copy's first section (what to write about) beside it; the
// remaining sections follow in the copy's own order, and the page ends with
// the way back to the converter.
export default function ContactPage({ content, config }: NativeRouteProps) {
  const t = uiStringsFor(config.language);
  const sections = content.sections ?? [];
  const [first, ...rest] = sections;
  const back = (content.ctas ?? []).find((cta) => cta.action !== "checkout");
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
                {t.lastUpdated.replace("{date}", content.dateModified)}
              </time>
            </p>
          ) : null}
        </header>
        <div className="contact-grid">
          <div className="contact-card">
            <ContactForm t={t} />
          </div>
          {first ? <AsideList id={first.id} section={first} /> : null}
        </div>
        {rest.map((section) =>
          section.items?.length ? (
            <section key={section.id} id={section.id} className="page-section">
              <AsideList section={section} />
            </section>
          ) : (
            <section
              key={section.id}
              id={section.id}
              className="page-section contact-next"
            >
              <h2>{section.title}</h2>
              <p>
                <CopyText text={section.body ?? ""} />
              </p>
            </section>
          ),
        )}
        {back ? (
          <p className="contact-back">
            <a className="ss-quiet" href={back.href}>
              {back.label}
            </a>
          </p>
        ) : null}
      </main>
      <SiteFooter config={config} />
    </>
  );
}

function AsideList({ id, section }: { id?: string; section: PageSection }) {
  return (
    <aside id={id} className="contact-aside">
      <h2>{section.title}</h2>
      <p>
        <CopyText text={section.body ?? ""} />
      </p>
      <ul>
        {(section.items ?? []).map((item) => (
          <li key={item.title}>
            <strong>{item.title}</strong> — <CopyText text={item.body} />
          </li>
        ))}
      </ul>
    </aside>
  );
}
