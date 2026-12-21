// MEASURE: one shared content edge on every page, at desktop and phone width.
// The header brand, the page's sections and the footer's links must all start
// on the same left line (the site-container edge); a block that centres itself
// (the home FAQ) must sit centred in the container instead. A block left
// off the shared edge by more than the tolerance reads as untidy bones.
import { chromium } from "playwright";

const url = process.env.SHIPSITE_URL ?? process.argv[2] ?? "http://localhost:4173/";
const pages = ["/", "/pricing/", "/methodology/"];
const TOL = 2;

const probe = async (page, selector) => {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    // a full-width container pads its children; measure its content edge
    const pad = parseFloat(getComputedStyle(el).paddingLeft) || 0;
    return { left: Math.round((r.left + pad) * 10) / 10, width: Math.round(r.width * 10) / 10 };
  }, selector);
};

let ok = true;
const lines = [];
const browser = await chromium.launch();
const page = await browser.newPage();

for (const width of [1440, 390]) {
  await page.setViewportSize({ width, height: 900 });
  for (const route of pages) {
    await page.goto(url.replace(/\/$/, "") + route, { waitUntil: "load" });
    const container = await probe(page, ".site-brand");
    const containerLeft = container?.left ?? null;
    const probes = [
      "main",
      "main h1",
      ".hero-under",
      ".home-section h2",
      "main section h2",
      ".site-footer-group a",
      ".site-footer-note p",
      ".site-footer-title",
    ];
    for (const sel of probes) {
      const r = await probe(page, sel);
      if (!r) continue;
      const good = containerLeft !== null && Math.abs(r.left - containerLeft) <= TOL;
      if (!good) ok = false;
      lines.push({
        name: `edge ${route} @${width} ${sel}`,
        ok: good,
        value: r.left,
        unit: "px",
        detail: `shared edge ${containerLeft} (block width ${r.width})`,
      });
    }
    // The one centred block: the home FAQ column must be centred, not off-edge.
    const faq = await probe(page, ".faq-section");
    if (faq) {
      const containerR = await page.evaluate(() => {
        const el = document.querySelector("main");
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right };
      });
      const centre = (faq.left + faq.left + faq.width) / 2;
      const boxCentre = (containerR.left + containerR.right) / 2;
      const good = Math.abs(centre - boxCentre) <= TOL || Math.abs(faq.left - containerLeft) <= TOL;
      if (!good) ok = false;
      lines.push({
        name: `centre ${route} @${width} .faq-section`,
        ok: good,
        value: Math.round((centre - boxCentre) * 10) / 10,
        unit: "px",
        detail: `block centre vs container centre (block left ${faq.left})`,
      });
    }
  }
}
await browser.close();
for (const l of lines) {
  console.log("MEASURE " + JSON.stringify(l));
}
process.exit(ok ? 0 : 1);
