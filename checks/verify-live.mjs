import { chromium, webkit } from "playwright";
import fs from "fs";

const URL = process.env.SHIPSITE_URL;
const browser = process.env.SHIPSITE_BROWSER || "chromium";
if (!URL) { console.error("SHIPSITE_URL not set"); process.exit(1); }

const results = { controls: [], overflow: [], consoleErrors: [], failedRequests: [] };
let failures = 0;
const rec = (name, ok, detail) => { results.controls.push({ name, ok, detail }); if (!ok) failures++; };

function watch(page) {
  page.on("console", (m) => {
    if (m.type() === "error" && !m.text().includes("Report Only") && !m.text().includes("report-only"))
      results.consoleErrors.push(m.text().slice(0, 200));
  });
  page.on("requestfailed", (r) => {
    const f = r.failure() && r.failure().text;
    if (!f) return; // webkit: in-flight beacon cancelled by navigation, no failure reason
    if (f.includes("ERR_ABORTED")) return;
    const u = r.url();
    if (u.startsWith(URL)) results.failedRequests.push(`FAILED ${r.method()} ${u.slice(URL.length)} ${f}`);
  });
  page.on("response", (r) => {
    const u = r.request().url();
    if (u.startsWith(URL) && r.status() >= 400)
      results.failedRequests.push(`${r.status()} ${r.request().method()} ${u.slice(URL.length)}`);
  });
}

async function checkOverflow(page, label) {
  const { w, vw, bad } = await page.evaluate(() => {
    const w = document.documentElement.scrollWidth;
    const vw = window.innerWidth;
    const bad = [];
    document.querySelectorAll("body *").forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width > 2 && (r.right > vw + 2 || r.left < -2)) {
        const cs = getComputedStyle(el);
        if (cs.position === "fixed" || cs.position === "absolute") return;
        if (el.closest("svg")) return; // SVG internals are clipped by their viewBox
        if (bad.length < 5) bad.push(el.tagName + "." + String(el.className).slice(0, 40));
      }
    });
    return { w, vw, bad };
  });
  const ok = w <= vw + 2 && bad.length === 0;
  if (!ok) {
    failures++;
    // only failing entries go in the report, in the platform's el/width/viewport shape
    results.overflow.push({ el: label, width: w, viewport: vw, name: "overflow " + label, ok: false, detail: `viewport ${vw}${bad.length ? " over: " + bad.join(", ") : ""}` });
  }
}

const engine = browser === "webkit" ? webkit : chromium;
const ctx = await engine.launch();
const page = await ctx.newPage();
await page.setViewportSize({ width: 1440, height: 900 });
watch(page);

// --- every route answers ---
for (const path of ["/", "/pricing/", "/about/", "/contact/", "/privacy/", "/terms/", "/cookies/", "/refund/", "/methodology/"]) {
  const res = await page.goto(URL + path, { waitUntil: "load", timeout: 45000 });
  rec("route " + path, !!res && res.status() === 200, "status " + (res ? res.status() : "none"));
}

// --- Home tool flow ---
await page.goto(URL + "/", { waitUntil: "load", timeout: 45000 });

// not-ready start points at the missing input
const prim = page.locator("button:has-text('Convert to MIDI'), button:has-text('Add a score')").first();
if (await prim.count()) {
  await prim.click();
  await page.waitForTimeout(400);
  const out = await page.locator("[data-tool-output]").innerText().catch(() => "");
  rec("not-ready press", /add a score|choose/i.test(out), out.slice(0, 60));
} else {
  rec("not-ready press", false, "primary button not found");
}

// file picker really opens (P39) and accepts a picked file
const fsMod = await import("fs");
fsMod.mkdirSync(".cache/fixtures", { recursive: true });
const pdf = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\nxref\n0 4\n0000000000 65535 f \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n9\n%%EOF\n";
fsMod.writeFileSync(".cache/fixtures/score.pdf", pdf);
const fileInputs = page.locator("input[type=file]");
rec("file input present", (await fileInputs.count()) >= 1, "count " + (await fileInputs.count()));
const chooserP = page.waitForEvent("filechooser", { timeout: 8000 });
await page.locator("button:has-text('Choose'), [data-dropzone] button, .ss-drop button").first().click().catch(() => {});
let chooserOpened = false;
try { await chooserP; chooserOpened = true; } catch {}
rec("file picker opens", chooserOpened, "filechooser event");
if (chooserOpened) {
  await fileInputs.first().setInputFiles(".cache/fixtures/score.pdf");
  await page.waitForTimeout(600);
  rec("file name shown", /score\.pdf/i.test(await page.locator("body").innerText()), "score.pdf visible");
}

// reset the file, then run the tool's own sample score through the real convert path
const resetBtn = page.locator("button:has-text('Start over'), button:has-text('Try another')").first();
if (await resetBtn.count()) { await resetBtn.click().catch(() => {}); }
else {
  await fileInputs.first().setInputFiles(".cache/fixtures/score.pdf").catch(() => {});
}
const sample = page.locator("button.smtm-sample, button:has-text('sample score'), button:has-text('Try the sample')").first();
if (!(await sample.count())) {
  rec("sample button present", false, "no sample control");
} else {
  await sample.click();
  let ok = false;
  let outText = "";
  for (let i = 0; i < 60; i++) {
    await page.waitForTimeout(1000);
    const state = await page.locator("[data-tool-output]").getAttribute("data-state").catch(() => null);
    if (state === "success") { ok = true; break; }
    if (state === "error") break;
  }
  outText = await page.locator("[data-tool-output]").innerText().catch(() => "");
  rec("convert produces result", ok && /note/i.test(outText), outText.slice(0, 80).replace(/\n/g, " "));

  // playback toggles play -> pause -> play, seek moves
  const play = page.locator("button.smtm-play, [aria-label='Play'], [aria-label='Pause']").first();
  if (!(await play.count())) {
    rec("play control present", false, "no play button after result");
  } else {
    await play.click();
    await page.waitForTimeout(600);
    const label1 = (await play.evaluate((el) => el.getAttribute("aria-label") || el.innerText)) || "";
    const audioMoving = await page.evaluate(() => {
      const a = document.querySelector("audio");
      return a ? !a.paused && a.currentTime > 0 : null;
    });
    rec("play starts", /pause/i.test(label1) || audioMoving === true, "label after click: " + label1);
    await play.click();
    await page.waitForTimeout(300);
    const label2 = (await play.evaluate((el) => el.getAttribute("aria-label") || el.innerText)) || "";
    rec("play pauses", !/pause/i.test(label2), "label: " + label2);
    const seek = page.locator("input[type=range]").first();
    if (await seek.count()) {
      const before = await seek.inputValue();
      await seek.evaluate((el) => { el.value = el.max * 0.5; el.dispatchEvent(new Event("input", { bubbles: true })); });
      await page.waitForTimeout(300);
      const after = await seek.inputValue();
      rec("seek bar responds", after !== before || Number(after) > 0, `${before} -> ${after}`);
    } else rec("seek bar responds", false, "no range input");
  }

  // downloads: MIDI and MusicXML, checked by header bytes and length
  for (const fmt of ["midi", "musicxml"]) {
    const dl = page.locator(`a[data-shipsite-export='${fmt}']`).first();
    if (!(await dl.count())) { rec(fmt + " download", false, "no link"); continue; }
    try {
      // the blob href lands one tick after the success render; wait for it
      await dl.waitFor({ state: "visible" });
      await page.waitForFunction(
        (sel) => { const a = document.querySelector(sel); return !!a && (a.getAttribute("href") || "").startsWith("blob:"); },
        `a[data-shipsite-export='${fmt}']`,
        { timeout: 8000 },
      );
      const [d] = await Promise.all([page.waitForEvent("download", { timeout: 12000 }), dl.click()]);
      const p = await d.path();
      const buf = fsMod.readFileSync(p);
      const head = buf.slice(0, 4).toString("latin1");
      const good = fmt === "midi" ? head === "MThd" && buf.length > 40 : /<?xml|score/.test(buf.slice(0, 60).toString("utf8")) && buf.length > 40;
      rec(fmt + " download", good, `${head || "text"} ${buf.length}B`);
    } catch (e) { rec(fmt + " download", false, String(e).slice(0, 60)); }
  }
}

await checkOverflow(page, "desktop 1440");

// --- Contact form ---
await page.goto(URL + "/contact/", { waitUntil: "load" });
await page.fill("input[name=email]", "qa@example.com");
await page.fill("textarea[name=message]", "QA verify-live message");
await page.click("button[type=submit]");
await page.waitForTimeout(3000);
const status = await page.locator("[data-shipsite-status]").innerText().catch(() => "");
rec("contact stores", /stored|received|thank|sent/i.test(status), status.slice(0, 70));

// --- Pricing: sales are paused on this site, so no checkout control may show ---
await page.goto(URL + "/pricing/", { waitUntil: "load" });
const nCheckout = await page.locator("a[data-shipsite-checkout], button[data-shipsite-checkout]").count();
rec("no checkout while sales paused", nCheckout === 0, `${nCheckout} checkout control(s)`);
const body = await page.locator("body").innerText();
rec("pricing shows plans", /free|\$|plan/i.test(body), "plan/price text present");

// --- Phone width run (no WebGPU as on most phones) ---
const phone = await ctx.newPage();
await phone.setViewportSize({ width: 390, height: 844 });
await phone.addInitScript(() => { delete Navigator.prototype.gpu; });
watch(phone);
await phone.goto(URL + "/", { waitUntil: "load" });
await checkOverflow(phone, "phone 390 idle");
const toolVisible = await phone.evaluate(() => {
  const el = document.querySelector("[data-capability][data-operation]") || document.querySelector("[data-tool-output]");
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.bottom <= window.innerHeight + 40;
});
rec("tool on phone first screen", toolVisible, "tool root within viewport");
const psample = phone.locator("button.smtm-sample, button:has-text('sample score'), button:has-text('Try the sample')").first();
if (await psample.count()) {
  await psample.click();
  let pok = false;
  for (let i = 0; i < 60; i++) {
    await phone.waitForTimeout(1000);
    const st = await phone.locator("[data-tool-output]").getAttribute("data-state").catch(() => null);
    if (st === "success") { pok = true; break; }
    if (st === "error") break;
  }
  const ptxt = await phone.locator("[data-tool-output]").innerText().catch(() => "");
  rec("phone convert produces result", pok && /note/i.test(ptxt), ptxt.slice(0, 60).replace(/\n/g, " "));
} else rec("phone convert produces result", false, "no sample control");
await checkOverflow(phone, "phone after run");

// first screen contains inputs + start at 1440
await page.goto(URL + "/", { waitUntil: "load" });
const inScreen = await page.evaluate(() => {
  const root = document.querySelector("[data-capability][data-operation]") || document.querySelector("[data-tool-output]");
  if (!root) return "no root";
  const items = [...root.querySelectorAll("input[type=file], button")].map((el) => el.getBoundingClientRect().bottom);
  return items.length && Math.max(...items) <= window.innerHeight ? "ok" : "below fold: " + Math.round(Math.max(...items));
});
rec("loop fits first screen 1440", inScreen === "ok", String(inScreen));

await ctx.close();
console.log("VERIFY_LIVE " + JSON.stringify({
  controls: results.controls,
  overflow: results.overflow,
  consoleErrors: results.consoleErrors,
  failedRequests: results.failedRequests,
}));
process.exit(failures === 0 && results.consoleErrors.length === 0 && results.failedRequests.length === 0 ? 0 : 1);
