"use client";

import { useState } from "react";
import { uiStringsFor } from "@/lib/ui-strings";
import type { PageSection } from "@/lib/content";

// The three plan cards under the monthly/annual toggle. Both price sets sit
// in the HTML; the toggle only switches which set shows. Sales are paused
// this launch, so the cards carry the contract's prices, terms and
// entitlements as text and no checkout control exists anywhere.
type Billing = "month" | "year";
type Price = { figure: string; suffix: string; terms: string };

export function PlanCards({ section, language }: { section: PageSection; language: string }) {
  const t = uiStringsFor(language);
  const [billing, setBilling] = useState<Billing>("month");

  const splitTitle = (title: string) => {
    const at = title.indexOf(" - ");
    return at === -1 ? [title, ""] : [title.slice(0, at), title.slice(at + 3)];
  };
  const audienceOf = (prefix: string) => {
    const item = (section.items ?? []).find((entry) => entry.title.startsWith(prefix));
    return item ? splitTitle(item.title)[1] : "";
  };

  const cards: { id: string; featured: boolean; name: string; audience: string; flat: Price | null; month: Price | null; year: Price | null; features: string[] }[] = [
    {
      id: "free",
      featured: false,
      name: "Free",
      audience: audienceOf("Free"),
      flat: { figure: "$0", suffix: t.planFreeForever, terms: "" },
      month: null,
      year: null,
      features: [t.planFeatureFree1, t.planFeatureFree2, t.planFeatureFree3],
    },
    {
      id: "pro",
      featured: true,
      name: "Pro",
      audience: audienceOf("Pro"),
      flat: null,
      month: { figure: "$6", suffix: t.planPerMonth, terms: t.planTermsProMonth },
      year: { figure: "$5", suffix: t.planPerMonth, terms: t.planTermsProYear },
      features: [t.planFeaturePro1, t.planFeaturePro2, t.planFeaturePro3],
    },
    {
      id: "studio",
      featured: false,
      name: "Studio",
      audience: audienceOf("Studio"),
      flat: null,
      month: { figure: "$15", suffix: t.planPerMonth, terms: t.planTermsStudioMonth },
      year: { figure: "$12.50", suffix: t.planPerMonth, terms: t.planTermsStudioYear },
      features: [t.planFeatureStudio1, t.planFeatureStudio2, t.planFeatureStudio3],
    },
  ];

  return (
    <div>
      <div className="billing-row">
        <div className="billing-toggle" role="group" aria-label={t.billingToggleLabel}>
          <button type="button" className="billing-btn" aria-pressed={billing === "month"} onClick={() => setBilling("month")}>
            {t.billingMonthly}
          </button>
          <button type="button" className="billing-btn" aria-pressed={billing === "year"} onClick={() => setBilling("year")}>
            {t.billingYearly}
          </button>
        </div>
        <span className="billing-save">{t.billingYearlySave}</span>
      </div>
      <div className="plans" data-billing={billing}>
        {cards.map((card) => {
          const price = card.flat ?? (billing === "month" ? card.month : card.year);
          return (
            <div key={card.id} className={card.featured ? "plan plan--featured" : "plan"} data-plan={card.id}>
              <h3 className="plan-name">{card.name}</h3>
              {card.audience ? <p className="plan-audience">{card.audience}</p> : null}
              {price ? (
                <div className="plan-price" data-billing={card.flat ? "flat" : billing}>
                  <span className="plan-figure">{price.figure}</span>
                  <span className="plan-suffix">{price.suffix}</span>
                </div>
              ) : null}
              {price && price.terms ? <p className="plan-terms">{price.terms}</p> : null}
              <ul className="plan-list">
                {card.features.map((feature) => (
                  <li key={feature}>{feature}</li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </div>
  );
}
