"use client";

// The owner's analytics tags (lib/site-config.json, key analyticsTags), kept
// current by Shipsite. Loaded on the production build only: a preview's
// visitors are QA and build traffic, never the owner's measurement. The
// component renders nothing — in a useEffect it reads siteConfig.analyticsTags
// and appends each configured tag's loader to document.head, with the
// vendor's bootstrap written as ordinary code, never as script text. Every
// address here is one of the vendors' documented endpoints below; the CSP
// allowlists them (worker.mjs's measurement hosts, scripts/csp-script-hosts.mjs).
// The ids are public identifiers (owner-accounts.md), not secrets.
import { useEffect } from "react";
import { siteConfig } from "@/lib/site-config";

type AnalyticsTags = {
  ga4?: unknown;
  gtm?: unknown;
  clarity?: unknown;
  cloudflare?: unknown;
  plausible?: { src?: unknown; domain?: unknown } | null;
};

const tag = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

export function Analytics() {
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_BUILD_ENV !== "production") return;
    const w = window as unknown as {
      __shipsiteAnalytics?: boolean;
      dataLayer?: unknown[];
      gtag?: (...args: unknown[]) => void;
      clarity?: ((...args: unknown[]) => void) & { q?: unknown[] };
    };
    if (w.__shipsiteAnalytics) return;
    w.__shipsiteAnalytics = true;

    const tags = (siteConfig as { analyticsTags?: AnalyticsTags | null }).analyticsTags ?? {};

    const load = (src: string, attrs: Record<string, string> = {}) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      for (const [name, value] of Object.entries(attrs)) script.setAttribute(name, value);
      document.head.appendChild(script);
    };

    // GA4: the bootstrap in code, then gtag/js with the measurement id.
    const ga4 = tag(tags.ga4);
    if (ga4) {
      w.dataLayer = w.dataLayer || [];
      w.gtag = function gtag(...args: unknown[]) {
        (w.dataLayer as unknown[]).push(args);
      };
      w.gtag("js", new Date());
      w.gtag("config", ga4);
      load(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(ga4)}`);
    }

    // Google Tag Manager: the dataLayer bootstrap, then the container loader.
    const gtm = tag(tags.gtm);
    if (gtm) {
      w.dataLayer = w.dataLayer || [];
      w.dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
      load(`https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(gtm)}`);
    }

    // Microsoft Clarity: the stub queues calls until the loader arrives.
    const clarity = tag(tags.clarity);
    if (clarity) {
      w.clarity =
        w.clarity ||
        function clarity(...args: unknown[]) {
          const q = (w.clarity!.q ||= []);
          q.push(args);
        };
      load(`https://www.clarity.ms/tag/${encodeURIComponent(clarity)}`);
    }

    // Cloudflare Web Analytics: the beacon with its token attribute.
    const cloudflare = tag(tags.cloudflare);
    if (cloudflare) {
      load("https://static.cloudflareinsights.com/beacon.min.js", {
        "data-cf-beacon": JSON.stringify({ token: cloudflare }),
      });
    }

    // Plausible: the src (and the site's domain) come from the config.
    const plausibleSrc = tag(tags.plausible?.src);
    if (plausibleSrc) {
      const attrs: Record<string, string> = {};
      const domain = tag(tags.plausible?.domain);
      if (domain) attrs["data-domain"] = domain;
      load(plausibleSrc, attrs);
    }
  }, []);

  return null;
}
