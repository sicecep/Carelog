// Health records step 2, medication schedule (docs/design/health-records.md) at 360px.
//
//   1. Owner adds "Obat tensi", 1 tablet, at two times (30 minutes ago and in
//      3 hours); the list shows it and the Kesehatan row reads "0 dari 2"
//   2. Caregiver's Hari Ini shows the card; "Diberikan" takes 2 taps and the
//      row reads "Diberikan {jam} · Anda"
//   3. The timeline shows the entry once; the WhatsApp summary counts 1
//   4. A second caregiver opening the same dose sees "Sudah dicatat"
//   5. Undo reopens it; "Ditolak" with a note shows on the timeline; the
//      owner has one medication_not_given notification
//   6. The owner edits the dose to "2 tablet"; the recorded dose keeps "1 tablet"
//   7. The owner stops the plan; it moves to "Sudah berhenti", history stays
//   8. Viewer: 403 on medications and doses, a health tab with charts only
//      (step 4), sees the dose on the timeline
//   9. 56px targets, no horizontal scroll at 360px, no page errors
//  10. A failed doses load shows an error on Hari Ini, never an empty day
//
// Times are computed from Date.now() in Asia/Jakarta. A plan starts when it is
// saved, so the script backdates effective_from by a day to stand in for a
// plan added earlier; otherwise the dose 30 minutes ago would not belong to it.
//
// Run: node scripts/e2e-medication.cjs   (E2E_SHOTS=dir saves screenshots,
// light and dark). Needs an API with HEALTH_DATA_KEYS set.

const path = require("node:path");
const { chromium } = require("./lib/playwright.cjs");
const { sql, signIn } = require("./lib/e2e-auth.cjs");

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const SHOTS = process.env.E2E_SHOTS || "";
const VIEWPORT = { width: 360, height: 780 };
const TOUCH_TARGET_PX = 56;
const TZ = "Asia/Jakarta";
const MINUTE_MS = 60 * 1000;
const results = [];
function check(name, passed, detail = "") {
  results.push({ name, passed });
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  :: ${detail}` : ""}`);
}

// jakarta returns {day: "YYYY-MM-DD", time: "HH:MM", dot: "HH.MM"} for a moment.
function jakarta(ms) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value])
  );
  const time = `${parts.hour}:${parts.minute}`;
  return { day: `${parts.year}-${parts.month}-${parts.day}`, time, dot: time.replace(":", ".") };
}

async function main() {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const stamp = Date.now();
  const OMA = `Eyang Putri ${stamp}`;
  const MED = "Obat tensi";
  const pageErrors = [];
  const watch = (p) => p.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
  const text = async (page, sel = "main") => (await page.innerText(sel)).replace(/\s+/g, " ");

  const shot = async (page, name) => {
    if (!SHOTS) return;
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
    const url = new URL(page.url());
    await page.context().addCookies([{ name: "cl_appearance", value: "system", domain: url.hostname, path: "/" }]);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.reload({ waitUntil: "networkidle" });
    await page.screenshot({ path: path.join(SHOTS, `${name}-dark.png`), fullPage: true });
    await page.context().clearCookies({ name: "cl_appearance" });
    await page.emulateMedia({ colorScheme: "light" });
    await page.reload({ waitUntil: "networkidle" });
  };
  const sheetShot = async (page, name) => {
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  };

  const now = Date.now();
  const today = jakarta(now).day;
  const early = jakarta(now - 30 * MINUTE_MS);
  const later = jakarta(now + 180 * MINUTE_MS);

  try {
    const owner = await signIn(browser, `medowner${stamp}@carelog.test`, { viewport: VIEWPORT });
    watch(owner.page);
    const ownerId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('medowner${stamp}@carelog.test')`)[0][0];
    sql(`UPDATE users SET full_name='Rina Pemilik' WHERE id='${ownerId}'`);
    const ws = sql(`SELECT workspace_id FROM workspace_members WHERE user_id='${ownerId}'`)[0][0];
    sql(`UPDATE workspaces SET plan='pro', timezone='${TZ}' WHERE id='${ws}'`);

    const join = async (email, role, name) => {
      const s = await signIn(browser, email, { viewport: VIEWPORT });
      watch(s.page);
      const id = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${email}')`)[0][0];
      sql(`UPDATE users SET full_name='${name}' WHERE id='${id}'`);
      sql(`DELETE FROM workspace_members WHERE user_id='${id}'`);
      sql(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES ('${ws}','${id}','${role}', now())`);
      return { ...s, id };
    };
    const cg = await join(`medcg${stamp}@carelog.test`, "caregiver", "Sari Wulandari");
    const cg2 = await join(`medcg2${stamp}@carelog.test`, "caregiver", "Tuti Rahayu");
    const viewer = await join(`medview${stamp}@carelog.test`, "viewer", "Dewi Keluarga");

    sql(`INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by, date_of_birth)
         VALUES ('${ws}','${OMA}','elderly','["meal","medication","note"]'::jsonb,'${ownerId}', '1948-05-20')`);
    const rec = sql(`SELECT id FROM care_recipients WHERE full_name='${OMA}'`)[0][0];
    for (const c of [cg, cg2]) {
      sql(`INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id) VALUES ('${ws}','${rec}','${c.id}')`);
    }
    const base = `${WEB}/id/recipients/${rec}`;
    const apiGet = (p, url) => p.request.get(`${WEB}/api/v1${url}`, { headers: { "X-Workspace-ID": ws } });
    const doseEntries = () =>
      sql(`SELECT e.id, e.value_json->>'status', e.value_json->>'dose', coalesce(e.value_text,'')
           FROM report_entries e JOIN daily_reports r ON r.id=e.report_id
           WHERE r.recipient_id='${rec}' AND e.value_json ? 'plan_id' ORDER BY e.created_at`);

    // ── 1. Owner adds the plan ──────────────────────────────────────────
    const page = owner.page;
    await page.goto(`${base}/health/medications`, { waitUntil: "networkidle" });
    check("1a. empty state", (await page.locator("[data-testid='plan-empty']").count()) === 1);
    await page.click("[data-testid='plan-add']");
    await page.waitForSelector("[data-testid='health-consent']");
    await page.check("[data-testid='health-consent-check']");
    await page.click("[data-testid='health-consent-accept']");
    await page.waitForSelector("[data-testid='plan-sheet']");
    await page.fill("#plan-name", MED);
    await page.fill("#plan-dose_text", "1 tablet");
    for (const [i, d] of [early, later].entries()) {
      await page.click("[data-testid='plan-add-time']");
      await page.fill(`[data-testid='plan-time-${i}'] input`, d.time);
    }
    await sheetShot(page, "1-plan-sheet");
    await page.click("[data-testid='plan-save']");
    await page.waitForSelector("[data-testid='plan-sheet']", { state: "detached" });
    await page.waitForSelector("[data-testid='plan-card']");
    const card = (await page.innerText("[data-testid='plan-card']")).replace(/\s+/g, " ");
    check("1b. list shows the plan", card.includes(MED) && card.includes("1 tablet"), card);
    // Stand in for a plan added yesterday, so the dose 30 minutes ago is its own.
    sql(`UPDATE medication_plans SET effective_from = effective_from - interval '1 day' WHERE recipient_id='${rec}'`);
    await page.reload({ waitUntil: "networkidle" });
    await shot(page, "2-plans-owner");

    await page.goto(`${base}?tab=health`, { waitUntil: "networkidle" });
    const row = await page.innerText("[data-testid='health-row-medications']");
    // Backdated and daily, so both times fall on today whatever the clock says.
    check('1c. tab row reads "0 dari 2"', row.includes("0 dari 2 dosis"), row.replace(/\s+/g, " "));
    check("1d. tab lists today's doses", (await page.locator("[data-testid='health-doses'] [data-testid='dose-row']").count()) >= 1);

    // ── 2. Caregiver records from Hari Ini ──────────────────────────────
    // The second caregiver opens the page now, so its view is stale in 4.
    const p2 = cg2.page;
    await p2.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });

    const cgPage = cg.page;
    await cgPage.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    const next = await cgPage.innerText("[data-testid='today-next-dose']");
    check("2a. Hari Ini card names the dose", next.includes(MED) && next.includes(`Berikutnya, ${early.dot}`), next.replace(/\s+/g, " "));
    await shot(cgPage, "3-today-caregiver");
    await cgPage.click("[data-testid='today-record-dose']");
    await cgPage.waitForSelector("[data-testid='dose-sheet']");
    await sheetShot(cgPage, "4-dose-sheet");
    await cgPage.click("[data-testid='dose-given']");
    await cgPage.waitForSelector("[data-testid='dose-sheet']", { state: "detached" });
    const given = cgPage.locator("[data-testid='today-doses'] [data-testid='dose-row'][data-status='given']");
    await given.waitFor();
    const givenText = (await given.innerText()).replace(/\s+/g, " ");
    check("2b. row reads Diberikan … · Anda", /Diberikan \d{2}\.\d{2} · Anda/.test(givenText), givenText);
    if (SHOTS) await given.screenshot({ path: path.join(SHOTS, "5-given-row.png") });
    await shot(cgPage, "5-today-given");

    // ── 3. Timeline and summary ─────────────────────────────────────────
    const entries = doseEntries();
    check("3a. one dose entry, given, 1 tablet", entries.length === 1 && entries[0][1] === "given" && entries[0][2] === "1 tablet", JSON.stringify(entries));
    await cgPage.goto(base, { waitUntil: "networkidle" });
    check("3b. timeline shows it once", (await cgPage.locator(`[data-testid='timeline-entry-${entries[0][0]}']`).count()) === 1 &&
      (await text(cgPage)).split(MED).length - 1 === 1);
    const sum = (await (await apiGet(cgPage, `/recipients/${rec}/summary?date=${today}`)).json()).data ?? [];
    const meds = sum.filter((i) => i.category === "medication").reduce((n, i) => n + i.count, 0);
    check("3c. WhatsApp summary counts medication 1", meds === 1, JSON.stringify(sum));

    // ── 4. Second caregiver, stale view ─────────────────────────────────
    const stale = p2.locator("[data-testid='today-record-dose']");
    if (await stale.count()) {
      await stale.click();
      await p2.waitForSelector("[data-testid='dose-sheet']");
      await p2.click("[data-testid='dose-given']");
      await p2.waitForSelector("[data-testid='dose-already']");
      const already = (await p2.innerText("[data-testid='dose-already']")).replace(/\s+/g, " ");
      check("4a. second caregiver sees Sudah dicatat", already.includes("Sudah dicatat") && already.includes("Sari"), already);
      await sheetShot(p2, "6-dose-already");
      await p2.click("[data-testid='dose-already-close']");
    } else {
      check("4a. second caregiver sees Sudah dicatat", false, "no record button on the stale page");
    }
    check("4b. still one entry", doseEntries().length === 1);

    // ── 5. Undo, then Ditolak with a note ───────────────────────────────
    await cgPage.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    await cgPage.click("[data-testid='today-doses'] [data-testid='dose-undo']");
    await cgPage.waitForSelector("[data-testid='today-record-dose']");
    check("5a. undo reopens the dose", doseEntries().length === 0);
    await cgPage.click("[data-testid='today-record-dose']");
    await cgPage.waitForSelector("[data-testid='dose-sheet']");
    await cgPage.fill("#dose-note", "Muntah setelah sarapan");
    await cgPage.click("[data-testid='dose-refused']");
    await cgPage.waitForSelector("[data-testid='dose-sheet']", { state: "detached" });
    await cgPage.locator("[data-testid='dose-row'][data-status='refused']").waitFor();
    const refused = doseEntries();
    check("5b. refused entry with the note", refused.length === 1 && refused[0][1] === "refused" && refused[0][3] === "Muntah setelah sarapan",
      JSON.stringify(refused));
    await cgPage.goto(base, { waitUntil: "networkidle" });
    const timeline = await text(cgPage);
    check("5c. timeline shows Ditolak and the note", timeline.includes(MED) && timeline.includes("Muntah setelah sarapan"));
    await cgPage.click(`[data-testid='timeline-entry-${refused[0][0]}']`);
    await cgPage.waitForSelector("[data-testid='entry-sheet']");
    const detail = await cgPage.innerText("[data-testid='timeline-dose-detail']");
    check("5d. entry detail reads 1 tablet · Ditolak, no edit", detail.includes("1 tablet · Ditolak") &&
      (await cgPage.locator("[data-testid='entry-edit']").count()) === 0, detail);
    await sheetShot(cgPage, "7-timeline-dose");
    await cgPage.keyboard.press("Escape");

    let notGiven = 0;
    for (let i = 0; i < 10 && notGiven === 0; i++) {
      const list = (await (await apiGet(page, "/notifications")).json()).data?.notifications ?? [];
      notGiven = list.filter((n) => n.type === "medication_not_given").length;
      if (!notGiven) await page.waitForTimeout(500);
    }
    check("5e. owner has one medication_not_given", notGiven === 1, String(notGiven));

    // ── 6. Owner edits the dose ─────────────────────────────────────────
    await page.goto(`${base}/health/medications`, { waitUntil: "networkidle" });
    await page.click("[data-testid='plan-edit']");
    await page.waitForSelector("[data-testid='plan-sheet']");
    await page.fill("#plan-dose_text", "2 tablet");
    await page.click("[data-testid='plan-save']");
    await page.waitForSelector("[data-testid='plan-sheet']", { state: "detached" });
    await page.waitForFunction(() => document.querySelector("[data-testid='plan-card']")?.textContent?.includes("2 tablet"));
    check("6a. plan shows 2 tablet", (await page.innerText("[data-testid='plan-card']")).includes("2 tablet"));
    const kept = doseEntries();
    check("6b. recorded dose keeps 1 tablet", kept.length === 1 && kept[0][2] === "1 tablet", JSON.stringify(kept));
    const doses = (await (await apiGet(page, `/recipients/${rec}/health/doses`)).json()).data ?? [];
    const recorded = doses.find((d) => d.entry_id === kept[0][0]);
    check("6c. dose list keeps 1 tablet for the recorded dose", recorded?.dose_text === "1 tablet", JSON.stringify(recorded ?? {}));

    // ── 7. Owner stops the plan ─────────────────────────────────────────
    await page.click("[data-testid='plan-stop']");
    check("7a. Batal is focused", await page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "plan-stop-cancel"));
    await page.click("[data-testid='plan-stop-confirm']");
    await page.waitForSelector("[data-testid='plan-past']");
    check("7b. moves to Sudah berhenti", (await page.locator("[data-testid='plan-card']").count()) === 0 &&
      (await text(page)).includes("Sudah berhenti") && (await page.innerText("[data-testid='plan-past-list']")).includes(MED));
    await shot(page, "8-plans-stopped");
    await page.goto(base, { waitUntil: "networkidle" });
    check("7c. history stays on the timeline", (await page.locator(`[data-testid='timeline-entry-${kept[0][0]}']`).count()) === 1);

    // ── 8. Viewer ───────────────────────────────────────────────────────
    const vp = viewer.page;
    for (const p of ["medications", "doses"]) {
      const res = await apiGet(vp, `/recipients/${rec}/health/${p}`);
      check(`8a. viewer ${p} API is 403`, res.status() === 403, String(res.status()));
    }
    await vp.goto(`${base}?tab=health`, { waitUntil: "networkidle" });
    const vrows = await vp.locator("[data-testid^='health-row-']").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
    check("8b. viewer's health tab has charts only, no medicines", JSON.stringify(vrows) === JSON.stringify(["health-row-charts"]), JSON.stringify(vrows));
    await vp.goto(base, { waitUntil: "networkidle" });
    check("8c. viewer sees the dose on the timeline", (await vp.locator(`[data-testid='timeline-entry-${kept[0][0]}']`).count()) === 1);
    await vp.goto(`${base}/health/medications`, { waitUntil: "networkidle" });
    check("8d. viewer opening the page is sent back", !vp.url().includes("/health/"), vp.url());

    // ── 9. Targets, width, errors ───────────────────────────────────────
    const smallOn = async (p, url) => {
      await p.goto(url, { waitUntil: "networkidle" });
      return p.locator("main a, main button").evaluateAll(
        (els, min) =>
          els
            .map((e) => ({ t: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 24), r: e.getBoundingClientRect() }))
            .filter((x) => x.r.width > 0 && x.r.height > 0 && x.r.height < min)
            .map((x) => `${x.t}:${Math.round(x.r.height)}`),
        TOUCH_TARGET_PX
      );
    };
    const small = [
      ...(await smallOn(page, `${base}/health/medications`)),
      ...(await smallOn(page, `${base}?tab=health`)),
      ...(await smallOn(cgPage, `${WEB}/id/dashboard`)),
    ];
    check("9a. controls ≥56px tall", small.length === 0, small.join(", "));
    const widths = [];
    for (const [p, url] of [[page, `${base}/health/medications`], [page, `${base}?tab=health`], [cgPage, `${WEB}/id/dashboard`]]) {
      await p.goto(url, { waitUntil: "networkidle" });
      widths.push(await p.evaluate(() => document.documentElement.scrollWidth));
    }
    check("9b. no horizontal scroll at 360px", widths.every((w) => w <= VIEWPORT.width), widths.join(","));
    check("9c. no page errors", pageErrors.length === 0, pageErrors.join(" | "));

    // ── 10. Doses fail to load on Hari Ini ──────────────────────────────
    // A missing card could read as "no medicine today"; it must say it failed.
    sql("ALTER TABLE medication_doses RENAME TO medication_doses_e2e_off");
    try {
      await cgPage.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
      const err = cgPage.locator("[data-testid='today-doses'] [data-testid='health-load-error']");
      check("10a. Hari Ini shows the doses load error", (await err.count()) === 1 &&
        (await err.innerText()).includes("Obat hari ini belum bisa dimuat."));
    } finally {
      sql("ALTER TABLE medication_doses_e2e_off RENAME TO medication_doses");
    }
  } catch (e) {
    check("FATAL: run completed without throwing", false, String(e).slice(0, 400));
  } finally {
    await browser.close();
  }

  const failed = results.filter((r) => !r.passed).length;
  console.log(`\n${"=".repeat(60)}\nTOTAL ${results.length}  PASSED ${results.length - failed}  FAILED ${failed}`);
  process.exit(failed ? 1 : 0);
}

main();
