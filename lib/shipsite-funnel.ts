// The selling funnel's one delegate. The platform's build normally writes
// lib/shipsite-funnel.js from its own FUNNEL_RUNTIME_SOURCE; this tree ships
// none, so the site provides the implementation lib/shipsite-funnel.d.ts
// declares (components/SiteEvents.tsx installs it with the kit's track). It
// reports paywall_shown and cta_click from the marks the kit's cards carry
// (components/Paywall.tsx): a card renders data-shipsite-paywall with
// data-shipsite-moment and data-shipsite-offer (plus data-experiment and
// data-variant in a split test), and its button renders data-shipsite-cta
// with the same tags plus data-shipsite-checkout and data-product. The first
// install on a page wins.

type Track = (name: string, props: Record<string, string | number | boolean>) => void;

const CARD_SELECTOR = "[data-shipsite-paywall]";
const CTA_SELECTOR = "[data-shipsite-cta]";

/** The card's own tags, as the event's props (absent tags are left out). */
function propsFor(el: Element): Record<string, string | number | boolean> {
  const read = (name: string) => el.getAttribute(name)?.trim() || "";
  const props: Record<string, string | number | boolean> = {};
  const moment = read("data-shipsite-moment");
  if (moment) props.moment = moment;
  const offer = read("data-shipsite-offer");
  if (offer) props.offer = offer;
  const product = read("data-product");
  if (product) props.product = product;
  const experiment = read("data-experiment");
  if (experiment) props.experiment = experiment;
  const variant = read("data-variant");
  if (variant) props.variant = variant;
  return props;
}

export function installShipsiteFunnel(track: Track): unknown {
  if (typeof window === "undefined") return null;
  const w = window as any;
  if (w.__shipsiteFunnel) return w.__shipsiteFunnel;
  w.__shipsiteFunnel = true;

  // Each card reports once per page, when it is in the document and drawn at
  // a size (the bottom sheet's closed variant stays unreported).
  const shown = new WeakSet<Element>();
  const reportShown = (el: Element) => {
    if (shown.has(el) || !el.isConnected) return;
    const drawn = el instanceof HTMLElement ? el.offsetWidth > 0 && el.offsetHeight > 0 : true;
    if (!drawn) return;
    shown.add(el);
    track("paywall_shown", propsFor(el));
  };
  const scan = () => {
    if (document.querySelectorAll(CARD_SELECTOR).length) {
      document.querySelectorAll(CARD_SELECTOR).forEach(reportShown);
    }
  };
  scan();
  new MutationObserver(scan).observe(document.documentElement, { subtree: true, childList: true });

  // The click reports from the capture phase, so a navigation cannot swallow
  // it (the checkout link leaves the page in the same press).
  document.addEventListener(
    "click",
    (event) => {
      const target = event.target as Element | null;
      const cta = target?.closest?.(CTA_SELECTOR);
      if (cta) track("cta_click", propsFor(cta));
    },
    true,
  );

  return { scan };
}
