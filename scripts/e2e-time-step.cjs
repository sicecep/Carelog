// "Kapan?" parts of the day + manual time
// (docs/superpowers/specs/2026-12-24-time-picker-ranges-design.md), 360px.
//
// The browser clock is frozen at 16.40 today for the UI checks:
//   1. Four parts; Malam disabled; no tiles until a part is tapped
//   2. Sore selects 16.00 at once, stays open, shows 15.00–16.30
//   3. "Lebih awal" adds Siang's tiles; a tile picks and closes
//   4. Reopening shows the picked part expanded with the tile on
//   5. Pagi + "Pakai Pagi · 08.00" sets the row to "Pagi · 08.00"
//   6. Manual 17.15 is refused with the spec copy; 14.07 is used
//   7. The incident sheet shows the same step
//   8. 56px targets, no horizontal scroll, no page errors
// A second context on the real clock saves a manual time and checks
// occurred_at.
//
// Run: node scripts/e2e-time-step.cjs   (E2E_SHOTS=dir saves screenshots)

const path = require("node:path");
const { chromium } = require("./lib/playwright.cjs");
const { sql, signIn } = require("./lib/e2e-auth.cjs");

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const SHOTS = process.env.E2E_SHOTS || "";
const VIEWPORT = { width: 360, height: 780 };
const TOUCH_TARGET_PX = 56;
const FROZEN_HOUR = 16;
const FROZEN_MINUTE = 40;
const results = [];
function check(name, passed, detail = "") {
  results.push({ name, passed });
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  :: ${detail}` : ""}`);
}
const pad = (n) => String(n).padStart(2, "0");

async function main() {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const stamp = Date.now();
  const OWNER = `tsowner${stamp}@carelog.test`;
  const CG = `tscg${stamp}@carelog.test`;
  const CHILD = `Nadia ${stamp}`;
  const pageErrors = [];

  try {
    const owner = await signIn(browser, OWNER, { viewport: VIEWPORT });
    const ownerId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${OWNER}')`)[0][0];
    const ws = sql(`SELECT workspace_id FROM workspace_members WHERE user_id='${ownerId}'`)[0][0];
    sql(`INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by)
         VALUES ('${ws}','${CHILD}','child','["meal","medication","health","note"]'::jsonb,'${ownerId}')`);
    const rec = sql(`SELECT id FROM care_recipients WHERE workspace_id='${ws}'`)[0][0];
    const cg = await signIn(browser, CG, { viewport: VIEWPORT });
    const cgId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${CG}')`)[0][0];
    sql(`DELETE FROM workspace_members WHERE user_id='${cgId}'`);
    sql(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES ('${ws}','${cgId}','caregiver', now())`);
    sql(`INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id) VALUES ('${ws}','${rec}','${cgId}')`);
    await owner.ctx.close();

    const page = cg.page;
    page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
    const frozen = new Date();
    frozen.setHours(FROZEN_HOUR, FROZEN_MINUTE, 0, 0);
    await page.clock.setFixedTime(frozen);
    const shot = async (name) => {
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
    };

    const step = page.locator("[data-testid='logging-time-step']");
    const row = page.locator("[data-testid='logging-time-row']");
    const id = (s) => page.locator(`[data-testid='logging-time-step-${s}']`);
    const tiles = async () =>
      (await step.locator("[data-testid^='logging-time-step-slot-']").allInnerTexts()).map((t) => t.trim());
    const openStep = async () => {
      await row.click();
      await step.waitFor();
    };

    await page.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    await page.locator("[data-testid='quick-log-meal']").click();
    await page.locator("[role='dialog']").waitFor();
    await openStep();

    // ── 1. Parts ─────────────────────────────────────────────────────────
    for (const key of ["morning", "midday", "afternoon", "evening"]) {
      check(`1a. part ${key} shown`, (await id(`part-${key}`).count()) === 1);
    }
    check("1b. Malam disabled at 16.40", await id("part-evening").isDisabled());
    check("1c. Sore enabled", !(await id("part-afternoon").isDisabled()));
    check("1d. no tiles before a part is tapped", (await tiles()).length === 0);
    await shot("1-parts");

    // ── 2. Sore ──────────────────────────────────────────────────────────
    await id("part-afternoon").click();
    check("2a. Sore pressed", (await id("part-afternoon").getAttribute("aria-pressed")) === "true");
    check("2b. step still open", await step.isVisible());
    const sore = await tiles();
    check("2c. Sore tiles 15.00–16.30", sore.join(" ") === "15.00 15.30 16.00 16.30", sore.join(" "));
    check("2d. 16.00 tile on", (await id("slot-16-0").getAttribute("aria-pressed")) === "true");
    const usePart = (await id("use-part").innerText()).trim();
    check("2e. Pakai Sore · 16.00", usePart === "Pakai Sore · 16.00", usePart);
    await shot("2-sore");

    // ── 3. Lebih awal ────────────────────────────────────────────────────
    const earlier = (await id("earlier").innerText()).trim();
    check("3a. Lebih awal names Siang's tiles", earlier === "Lebih awal (11.00–14.30)", earlier);
    await id("earlier").click();
    const more = await tiles();
    check("3b. tiles now start at 11.00", more[0] === "11.00" && more.length === 12, more.join(" "));
    await id("slot-15-30").click();
    check("3c. tile closes the step", (await step.count()) === 0);
    check("3d. row shows 15.30", (await row.innerText()).includes("15.30"));

    // ── 4. Reopen ────────────────────────────────────────────────────────
    await openStep();
    check("4a. Sore expanded again", (await tiles()).includes("15.30"));
    check("4b. 15.30 still on", (await id("slot-15-30").getAttribute("aria-pressed")) === "true");

    // ── 5. Pagi as a whole ───────────────────────────────────────────────
    await id("part-morning").click();
    const pagi = await tiles();
    check("5a. Pagi tiles 05.00–10.30", pagi[0] === "05.00" && pagi[pagi.length - 1] === "10.30" && pagi.length === 12);
    check("5b. Lebih awal from Pagi is 00.00–04.30", (await id("earlier").innerText()).trim() === "Lebih awal (00.00–04.30)");
    await id("use-part").click();
    check("5c. row shows Pagi · 08.00", (await row.innerText()).includes("Pagi · 08.00"), await row.innerText());

    // ── 5d. An early tile (via Pagi → Lebih awal) is shown again on reopen ─
    await openStep();
    await id("part-morning").click();
    await id("earlier").click();
    await id("slot-2-0").click();
    await openStep();
    check("5d. reopen: 02.00 tile still on", (await id("slot-2-0").getAttribute("aria-pressed").catch(() => null)) === "true");
    check("5e. reopen: Pagi marked", (await id("part-morning").getAttribute("aria-pressed")) === "true");
    await id("now").click();

    // ── 6. Manual ────────────────────────────────────────────────────────
    await openStep();
    check("6a. Pakai disabled while empty", await id("manual-use").isDisabled());
    await id("manual").fill("17:15");
    await id("manual-use").click();
    const err = (await id("manual-error").innerText().catch(() => "")).trim();
    check("6b. future time refused with the spec copy", err === "Jam 17.15 belum lewat. Pilih jam sebelum 16.40.", err);
    check("6c. step still open", await step.isVisible());
    await page.waitForTimeout(300); // .input-base transitions border-color over 0.15s
    const border = await id("manual").evaluate((el) => getComputedStyle(el).borderTopColor);
    check("6c2. refused field has the error border", border === "rgb(185, 58, 46)", border);
    const onScreen = await id("manual-error").evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= window.innerHeight ? true : `${r.top}-${r.bottom}`;
    });
    check("6c3. error is on screen", onScreen === true, String(onScreen));
    await shot("6-manual-error");
    await id("part-afternoon").click();
    check("6c4. picking a part clears the error", (await id("manual-error").count()) === 0);
    await id("manual").fill("14:07");
    await id("manual-use").click();
    check("6d. manual closes the step", (await step.count()) === 0);
    check("6e. row shows 14.07", (await row.innerText()).includes("14.07"));

    // ── 6f. A typed time reopens in the field, with no part claimed ───────
    await openStep();
    const pressedParts = await step.locator("[data-testid^='logging-time-step-part-'][aria-pressed='true']").count();
    check("6f. reopen after a typed time: no part marked", pressedParts === 0, String(pressedParts));
    check("6g. reopen after a typed time: field holds 14:07", (await id("manual").inputValue()) === "14:07");
    await id("now").click();

    // ── 8a. Targets and scroll in the logging step ───────────────────────
    await openStep();
    await id("part-afternoon").click();
    const small = await step.locator("button, input").evaluateAll((els, min) =>
      els.filter((e) => e.getBoundingClientRect().height < min).map((e) => e.getAttribute("data-testid") || e.textContent),
      TOUCH_TARGET_PX
    );
    check("8a. controls are touch-sized", small.length === 0, small.join(", "));
    const scrollX = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check("8b. no horizontal scroll", scrollX <= 0, String(scrollX));

    // ── 7. Incident sheet shares the step ────────────────────────────────
    await page.keyboard.press("Escape");
    await page.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    await page.locator("[data-testid='home-open-incident']").click();
    await page.locator("[data-testid='incident-severity-medium']").click();
    await page.locator("[data-testid='incident-time-row']").click();
    const inc = page.locator("[data-testid='incident-time-step']");
    await inc.waitFor();
    check("7a. incident step has four parts",
      (await inc.locator("[data-testid^='incident-time-step-part-']").count()) === 4);
    check("7b. incident Malam disabled", await page.locator("[data-testid='incident-time-step-part-evening']").isDisabled());

    // ── 9. Save on the real clock ────────────────────────────────────────
    const real = new Date(Date.now() - 2 * 60 * 1000);
    if (real.getDate() !== new Date().getDate()) {
      check("9. (skipped: too close to midnight)", true);
    } else {
      const ctx2 = await browser.newContext({ viewport: VIEWPORT, storageState: await cg.ctx.storageState() });
      const p2 = await ctx2.newPage();
      p2.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
      await p2.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
      await p2.locator("[data-testid='quick-log-meal']").click();
      await p2.locator("[data-testid='logging-time-row']").click();
      const hhmm = `${pad(real.getHours())}:${pad(real.getMinutes())}`;
      await p2.locator("[data-testid='logging-time-step-manual']").fill(hhmm);
      await p2.locator("[data-testid='logging-time-step-manual-use']").click();
      await p2.locator("[data-testid^='log-option-']").first().click();
      await p2.locator("[data-testid='logging-save']").click();
      await p2.waitForTimeout(1500);
      const stored = sql(`SELECT to_char(e.occurred_at AT TIME ZONE 'Asia/Jakarta', 'HH24:MI')
                          FROM report_entries e JOIN daily_reports r ON r.id=e.report_id
                          WHERE r.recipient_id='${rec}' ORDER BY e.created_at DESC LIMIT 1`);
      check("9. saved at the manual minute", stored[0]?.[0] === hhmm, `${stored[0]?.[0]} vs ${hhmm}`);
      await ctx2.close();
    }

    check("8c. no page errors", pageErrors.length === 0, pageErrors.join(" | "));
  } finally {
    await browser.close();
  }

  const failed = results.filter((r) => !r.passed);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
