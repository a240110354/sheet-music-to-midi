// The words the site's own code writes, in every language the site serves.
//
// Page copy lives in content/*.json. Everything else a visitor reads comes
// from here: a tool's labels, buttons, placeholders, progress and result
// states, error messages and their fixes, aria-labels, the header's and the
// footer's own words. A component never writes a sentence inline.
//
// How a page uses it: the page (a server component) knows its language
// (the resolved locale's code, or siteConfig.language) and passes
// `uiStringsFor(language)` to its "use client" tool as a prop; the tool
// renders `t.someKey`. This module imports nothing, so a client component
// that does import it ships only these strings, never lib/site-config.json.
// A new language is then a data change: add its entry below and its pages
// under /{code}/, and no component changes.
//
// The site's to write and extend: the starter ships it empty.

/** Every string the site's code uses, in the primary language. */
const primary = {
  // Chrome
  skipToContent: "Skip to content",
  menuOpen: "Menu",
  menuClose: "Close menu",
  footerRights: "© {year} Sheet Music to MIDI. All rights reserved.",
  lastUpdated: "Last updated {date}.",

  // Tool — input
  toolIntro: "Choose a page of printed music to hear it as MIDI.",
  chooseFile: "Choose score file",
  dropHint: "Drop a page of printed music here",
  fileTypes: "JPG, PNG or PDF of printed sheet music, up to 12 MB.",
  tempoLabel: "Tempo (BPM)",
  tempoPlaceholder: "120",
  tempoInvalid: "Tempo must be between 40 and 240.",
  tempoFixTitle: "Fix the tempo",
  tempoFixLine: "Set a tempo between 40 and 240 BPM, then convert again.",
  startConvert: "Convert to MIDI",
  startNotReady: "Add a score",
  trySample: "Try the sample score",
  seekAria: "Playback position",
  pageLabel: "Page {n} of {total}",
  changeFile: "Choose a different file",
  previewAlt: "The page you uploaded",

  // Tool — working
  workingLine: "Running on your device — the file never leaves your browser.",
  stage1: "Reading the page",
  stage2: "Finding the staves",
  stage3: "Placing the noteheads",
  stage4: "Writing the files",
  progressLabel: "Recognizing your page",

  // Tool — result
  resultSummary: "{notes} notes, {measures} measures ({key}), played at {tempo} BPM.",
  play: "Play",
  pause: "Pause",
  playAria: "Play the recognized notes",
  pauseAria: "Pause playback",
  noteAria: "{pitch}, {beats} beats at beat {beat} — play from here",
  downloadMidi: "Download MIDI",
  downloadMusicXml: "Download MusicXML",
  correctionsTitle: "Check the notes",
  adjustNotes: "Adjust notes",
  correctionsHint: "Wrong pitch? Drag the note up or down the staff to fix it — playback and both downloads follow.",
  pitchLabel: "Pitch",
  beatsLabel: "Beats",
  removeNote: "Remove note {n}",
  startOver: "Convert another page",
  quotaLeft: "{left} of {limit} free pages left this month.",

  // Tool — free limit reached (sales are paused, so no offer card yet)
  limitTitle: "This month's five free pages are used",
  limitBody: "Your allowance resets on {date}. Come back then to convert more pages.",
  limitFree: "5 pages a month",
  limitPaid: "100 pages a month",

  // Entry offer — rendered only when the owner has opened sales; the words
  // are the pricing contract's entry tier (Pro, 10-day free trial).
  offerTitle: "Keep the pages coming with Pro",
  offerBullet1: "100 pages a month instead of 5",
  offerBullet2: "A score library that keeps every conversion",
  offerBullet3: "Batch conversion for whole books",
  offerButton: "Start Pro — first 10 days free",
  offerTerms: "Then $6 a month. Cancel anytime. New customers only.",

  // Tool — errors
  errUnsupported: "That file type isn't supported. Use a JPG, PNG or PDF of printed music.",
  errTooLarge: "This file is over 12 MB. Trim the page or export a smaller copy.",
  errNoStaves: "No staff lines found. This doesn't look like printed sheet music — try a clearer photo of the page.",
  errNoNotes: "Staves found, but no noteheads on them. Try a sharper photo with the whole staff visible.",
  errCorrupt: "This PDF couldn't be opened. Export it again, or use a photo of the page.",
  errGeneric: "Something went wrong reading this page. Try again, or use a different file.",

  // Page sections' own words
  faqTitle: "Questions before you convert",
  closingLink: "Add a score",

  // Pricing page
  ctaStartFree: "Start free",
  ctaGetPro: "Get Pro",
  ctaGetProYearly: "Get Pro yearly",
  ctaGetStudio: "Get Studio",
  ctaGetStudioYearly: "Get Studio yearly",
  tableChecked: "Prices checked {date}.",
  planFreeNote: "No account needed for your first conversion.",

  // Pricing page — plans grid and billing toggle
  billingToggleLabel: "Billing period",
  billingMonthly: "Monthly",
  billingYearly: "Annual",
  billingYearlySave: "2 months free",
  planPerMonth: "/ month",
  planFreeForever: "Free forever",
  planTermsProMonth: "First 10 days free, then $6 a month. Cancel anytime.",
  planTermsProYear: "$5 a month, billed $60 once a year — ten months' price.",
  planTermsStudioMonth: "First 10 days free, then $15 a month. Cancel anytime.",
  planTermsStudioYear: "$12.50 a month, billed $150 once a year — ten months' price.",
  planFeatureFree1: "5 pages a month",
  planFeatureFree2: "MIDI and MusicXML downloads",
  planFeatureFree3: "Runs in your browser — nothing is uploaded",
  planFeaturePro1: "100 pages a month",
  planFeaturePro2: "Score library keeps every conversion",
  planFeaturePro3: "Batch conversion for whole books",
  planFeatureStudio1: "400 pages a month",
  planFeatureStudio2: "Everything in Pro",
  planFeatureStudio3: "Priority email support",
  salesPausedNote: "Checkout is not open yet, so the paid plans above are a preview. The converter is free and needs no account, and it stays free.",
  salesPausedBadge: "Sales open soon",
  pricingAsk: "Questions about a plan? Write to us",
  writeToOwner: "Write to the owner",

  // Document pages
  docBackToTool: "Back to the converter",

  // Contact form
  contactFormRegion: "Contact form",
  contactEmailLabel: "Your email",
  contactEmailPlaceholder: "you@example.com",
  contactMessageLabel: "Your message",
  contactMessagePlaceholder: "What happened, and what did you expect?",
  contactSend: "Send the message",
  contactSending: "Sending…",
  contactSent: "Thank you — your message is stored. We reply by email.",
  contactFailed: "That did not go through. Check the address and try again.",
} satisfies Record<string, string>;

export type UiStringKey = keyof typeof primary;
export type UiStrings = Record<UiStringKey, string>;

/** Each secondary language, keyed by its locale code ("es", "pt"). Written
 * for that market, not translated word for word: its examples, units and
 * genres are the ones its visitors know. A key left out shows the primary
 * text, which QA reports on that locale's pages. */
const translations: Record<string, Partial<UiStrings>> = {
};

/** The strings of one language, the primary text filling any key it lacks. */
export function uiStringsFor(language: string): UiStrings {
  const code = (language || "").trim().toLowerCase();
  const own = translations[code] ?? translations[code.split("-")[0]] ?? {};
  return { ...primary, ...own } as UiStrings;
}

/** Fill "{name}" slots: formatMessage(t.toolErrorTooLarge, { limit: "50 MB" }). */
export function formatMessage(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (slot, name: string) => (name in values ? String(values[name]) : slot));
}

/** A number as this language writes it (1,234.5 or 1.234,5). */
export function formatNumber(value: number, language: string, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(language || "en", options).format(value);
}

/** A price in its own currency, as this language writes it (R$ 29,90, 9,99 €). */
export function formatPrice(amount: number, currency: string, language: string): string {
  return new Intl.NumberFormat(language || "en", { style: "currency", currency }).format(amount);
}
