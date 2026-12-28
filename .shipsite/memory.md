# Site memory

<!-- site-memory/1 -->

What this site's agents (the engineer, its repairs, the designer and the maker) decided and learned, so a mistake fixed once stays fixed.
Every build, repair and design run reads it first. It is your file: edit, add or delete any line, and add sections of your own.
One line per entry: `- date · what — why: reason (from where)`.
An owner decision that relays your words reads `- date · intent — owner's words: "…" — examples, not rules: … — why: …`: your words kept verbatim, the intent in one sentence, and what you named only as an example.

## Owner decisions
_(none yet)_

## Never do
_(none yet)_

## Product decisions
_(none yet)_

## Open issues
- 2026-12-28 · 转化专项请核查：正式站手机和桌面样例均显示13音而非15音，结果提示每月5页与首页每月30份每份4页不同；站内事件同步失败，开始3次完成4次，勿据此推断完成率。 (from dijiang:turn_257dab0a565c491cb062)
- 2026-12-21 · QA keeps finding: honest-selling:price-shown-not-charged: /pricing/: "Pro $20.99 a month 10 saved songs Desk" shows Pro at $20.99 a month, but the approved plan, and the price checkout charges, is $6 a month. A visitor m — why: it blocked 2 QA rounds; fix its cause, and check an earlier fix did not bring it back [seen 2×] (from run_5c71bd4b-0de-infra-qa)
- 2026-12-21 · Home first-screen visual render for sheetmusictomidi.xyz still has never run: 4th consecutive daily_allowance_spent refusal this run (2026-12-22). Design contract passes all checks; draft / is self_check-clean with ready — why: The owner's Cloudflare browser allowance is spent each turn before the render lands; only visual confirmation of the home first screen remains outstanding. (from run_2361f64b-6c0-design)
- 2026-12-21 · Home first-screen render for sheetmusictomidi.xyz still never ran (owner Cloudflare browser daily allowance spent again); the design draft / is complete and self_check-clean with all 4 tool states (ready/working/result-p — why: render_draft refused twice more this run with owner_browser_unavailable:daily_allowance_spent (3rd run in a row); next design/QA run should render / first thing before spending allowance elsewhere. (from run_2361f64b-6c0-design)
- 2026-12-18 · QA keeps finding: build-gate:/:tool-sample-failing:score-to-midi/printed-staff-converts-and-plays: the built tool does not give what this acceptance sample expects (download length unmeasurable in this test browser: prin — why: it blocked 2 QA rounds; fix its cause, and check an earlier fix did not bring it back [seen 2×] (from run_24127ae1-fe5-infra-qa)
- 2026-12-15 · Home first-screen render for this site still never ran (owner Cloudflare daily allowance spent each design turn); draft is written and self_check-clean — the next design/QA run should render / first thing, checking the b — why: render_draft refused 3× with owner_browser_unavailable:daily_allowance_spent (run_81edcb7e-46d lesson, still true 2026-12-13); visual confirmation is the only outstanding design item. (from run_83d5a74b-b9b-design)
- 2026-12-12 · Resolved 2026-12: components/ShipsitePlanAction.tsx (checkout-retry chrome, data-shipsite-checkout-retry marker) was deleted and Layout.tsx renders plan actions as plain <div className="ss-plan-action">; free_first_entry (from run_ebc6d92a-eb7)
- 2026-12-12 · The free_first_entry_points floor flags components/ShipsitePlanAction.tsx:54 (platform-owned, read-only): its retry-hint dedupe marker data-shipsite-checkout-retry substring-matches the floor's data-shipsite-checkout sca — why: run_build_check refuses while any floor stands, so every check on this site is held by a platform file, not by site code; only the platform renaming that attribute (e.g. data-shipsite-retry-hint) unblocks it. (from run_789e954d-171)
- 2026-12-12 · QA keeps finding: real-use-run:score-to-midi: the tool showed its error state 0.6 s after the start with water-lilies.jpg (6.2 MB) ("No staff lines found. This doesn't look like printed sheet music — try a clearer photo  — why: it blocked 3 QA rounds; fix its cause, and check an earlier fix did not bring it back [seen 3×] (from run_6a95cc02-97d)

## Lessons
- 2026-12-18 · score-to-midi acceptance sample printed-staff-converts-and-plays: the "download length unmeasurable … not judged" note for a .mid download is the probe's own blind step, not a tool failure — the platform probe now files  — why: run_6a95cc02-97d and run_24127ae1-fe5 both spent rounds on it; recheck_item B1 on the unchanged tree passed on 2026-12-18. (from run_4b8b774d-dae)
- 2026-12-18 · score-to-midi acceptance sample printed-staff-converts-and-plays: its minSeconds:1 step targets a type:"midi" download, which QA's tool-sample probe cannot ever measure (it skips decoding .mid and reads seconds only from — why: Measured: buildMidi on the sample's E4 F4 G4 A4 quarters at 120 BPM gives 1.96 s ≥ 1 s of valid MIDI; probe source (tool-sample-probe.generated.mjs, skip list ["mp3","flac","mp4","midi"], savedAudioSeconds → null for midi, line 2535 "not judged") proves no too (from run_22000463-dba)
- 2026-12-17 · score-to-midi Für Elise failure is measured, not guessed: findStaffRuns drops ~half the staves (staff-line ink threshold + flushGroup needs exactly 5 line runs; per-staff scan window bottom+3.2ls overlaps the next staff  — why: Three owner requests (garbled, wrong-melody MIDI vs a competitor's clean piano output, P25) ran through 2 versions; a whole diagnostic run measured 0% pitch accuracy on the Mutopia Für Elise PDF before any fix, and the root causes above cost 3 turns to find —  (from run_b59d4347-9c0)
- 2026-12-11 · Attempt the home render_draft on the first turn of a run: the owner's Cloudflare browser daily allowance may be spent by late turns, and a render refused for it cannot be retried until the allowance resets. Also: check_d — why: Home render was refused four times with owner_browser_unavailable:daily_allowance_spent across turns 1-3, and two edit attempts failed on encoding/ambiguity before a read_draft-verified block applied. (from run_81edcb7e-46d)
