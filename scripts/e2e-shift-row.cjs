// SFT-001 / SFT-002: the shift row on the caregiver Hari Ini (option B,
// docs/design/hari-ini-pengasuh.md §7, 2026-11-28).
//
//   1. Owner and viewer never see the shift row
//   2. Off-shift caregiver sees "Belum bertugas" + "Mulai shift" (56px)
//   3. Tapping "Mulai shift" opens a shift row in the DB and the row flips
//      to "Bertugas sejak …"
//   4. Logging is never blocked: a tile opens the logging sheet directly
//   5. "Akhiri" opens the sheet; ending with a handoff note stores it and
//      closes the shift; the row is back to "Belum bertugas"
//   6. No page errors
//
// Run: node scripts/e2e-shift-row.cjs

const { chromium } = require("./lib/playwright.cjs");
const { sql, signIn } = require("./lib/e2e-auth.cjs");

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const VIEWPORT = { width: 360, height: 780 };
const TOUCH_TARGET_PX = 56;
const results = [];
function check(name, passed, detail = "") {
  results.push({ name, passed });
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  :: ${detail}` : ""}`);
}

const openShifts = (cgId) =>
  Number(sql(`SELECT COUNT(*) FROM shifts WHERE caregiver_id='${cgId}' AND checked_out_at IS NULL`)[0][0]);

async function main() {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const stamp = Date.now();
  const OWNER = `rowowner${stamp}@carelog.test`;
  const CG = `rowcg${stamp}@carelog.test`;
  const VIEWER = `rowview${stamp}@carelog.test`;
  const NOTE = `Sudah makan siang ${stamp}`;
  const pageErrors = [];

  try {
    const owner = await signIn(browser, OWNER, { viewport: VIEWPORT });
    owner.page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
    const ownerId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${OWNER}')`)[0][0];
    const ws = sql(`SELECT workspace_id FROM workspace_members WHERE user_id='${ownerId}'`)[0][0];
    // Shifts are a Pro feature (plan gating, 2026-12-24).
    sql(`UPDATE workspaces SET plan='pro' WHERE id='${ws}'`);

    const join = async (email, role) => {
      const s = await signIn(browser, email, { viewport: VIEWPORT });
      s.page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
      const id = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${email}')`)[0][0];
      sql(`DELETE FROM workspace_members WHERE user_id='${id}'`);
      sql(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES ('${ws}','${id}','${role}', now())`);
      return { ...s, id };
    };
    const cg = await join(CG, "caregiver");
    const viewer = await join(VIEWER, "viewer");

    sql(`INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by)
         VALUES ('${ws}','Anak Shift ${stamp}','child','["meal"]'::jsonb,'${ownerId}')`);
    const rec = sql(`SELECT id FROM care_recipients WHERE workspace_id='${ws}'`)[0][0];
    sql(`INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id) VALUES ('${ws}','${rec}','${cg.id}')`);
    sql(`INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id) VALUES ('${ws}','${rec}','${viewer.id}')`);

    // ── 1. Owner and viewer: no shift row ─────────────────────────────────
    await owner.page.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    check("1a. owner home has no shift row", (await owner.page.locator("[data-testid='shift-row']").count()) === 0);
    await viewer.page.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    check("1b. viewer home has no shift row", (await viewer.page.locator("[data-testid='shift-row']").count()) === 0);

    // ── 2. Off shift ─────────────────────────────────────────────────────
    await cg.page.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    const row = cg.page.locator("[data-testid='shift-row']");
    check("2a. caregiver sees the shift row off shift", (await row.getAttribute("data-shift-status")) === "off");
    check("2b. off-shift copy", (await row.innerText()).includes("Belum bertugas"));
    const start = cg.page.locator("[data-testid='start-shift-button']");
    const startBox = await start.boundingBox();
    check("2c. Mulai shift is a 56px target", !!startBox && startBox.height >= TOUCH_TARGET_PX,
      startBox ? `h=${Math.round(startBox.height)}` : "no box");

    // ── 3. Start ─────────────────────────────────────────────────────────
    await start.click();
    await cg.page.waitForSelector("[data-shift-status='active']", { timeout: 10000 }).catch(() => {});
    check("3a. check-in opened a shift in the DB", openShifts(cg.id) === 1, `open=${openShifts(cg.id)}`);
    check("3b. row flips to on shift", (await row.innerText()).includes("Bertugas sejak"));

    // ── 4. Logging is never blocked ──────────────────────────────────────
    await cg.page.locator("[data-testid='quick-log-meal']").click();
    check("4a. a tile opens the logging sheet directly (no nudge)",
      (await cg.page.locator("[role='dialog']").count()) >= 1 &&
        (await cg.page.locator("[data-testid='shift-nudge']").count()) === 0);
    await cg.page.keyboard.press("Escape");

    // ── 5. End with a handoff note ───────────────────────────────────────
    const end = cg.page.locator("[data-testid='end-shift-button']");
    const endBox = await end.boundingBox();
    check("5a. Akhiri is a 56px target", !!endBox && endBox.height >= TOUCH_TARGET_PX,
      endBox ? `h=${Math.round(endBox.height)}` : "no box");
    await end.click();
    await cg.page.locator("[data-testid='handoff-note']").fill(NOTE);
    await cg.page.locator("[data-testid='handoff-confirm']").click();
    await cg.page.waitForSelector("[data-shift-status='off']", { timeout: 10000 }).catch(() => {});
    check("5b. check-out closed the shift", openShifts(cg.id) === 0, `open=${openShifts(cg.id)}`);
    const stored = sql(`SELECT handoff_note FROM shifts WHERE caregiver_id='${cg.id}' ORDER BY checked_in_at DESC LIMIT 1`)[0]?.[0];
    check("5c. handoff note stored", stored === NOTE, String(stored));
    check("5d. row is back off shift", (await row.getAttribute("data-shift-status")) === "off");

    // ── 6. No page errors ────────────────────────────────────────────────
    check("6a. no uncaught page errors", pageErrors.length === 0, pageErrors.join(" | ").slice(0, 200));
  } catch (err) {
    check("FATAL: run completed without throwing", false, String(err).slice(0, 300));
  } finally {
    await browser.close();
    const passed = results.filter((r) => r.passed).length;
    console.log("=".repeat(60));
    console.log(`TOTAL ${results.length}  PASSED ${passed}  FAILED ${results.length - passed}`);
    process.exit(passed === results.length ? 0 : 1);
  }
}

main();
