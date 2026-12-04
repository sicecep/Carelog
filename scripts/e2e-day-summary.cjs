// CGR-007 (day-end count-based summary) end-to-end, per the standing rule
// that stateful flows must be verified in real headless Chromium asserting
// RENDERED output before the PR is opened.
//
//   1. Caregiver (writer) sees the "Ringkasan Akhir Hari" trigger; a VIEWER
//      does not (hidden, not disabled — the API 403s them: symmetric check)
//   2. Sheet (variant B, "tick what happened"): chips per option for the
//      enabled modules (note excluded), save disabled and explained until a
//      tick, ＋ for repeats
//   3. Tick lunch ×3, wet ×2 + note → one entry per repeat + a note entry,
//      all is_summary, contributor = caregiver
//   4. Timeline folds them into a "Ringkasan akhir hari" group ("×3");
//      OWNER sees it too
//   5. Server rejects: no items, count>99, note, unknown category, missing
//      option, a day other than today/yesterday → 400; diaper for elderly is
//      accepted (any module may be enabled for any care type)
//   6. Viewer POST → 403
//   7. GET /summary read side counts the entries (3 lunches)
//   8. EN locale renders English; logged chips are greyed; 56px chips;
//      no pageerror events

const { chromium } = require("./lib/playwright.cjs");
const { sql, signIn } = require("./lib/e2e-auth.cjs");
const { execFileSync } = require("child_process");
const crypto = require("crypto");

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const API = process.env.E2E_API || "http://localhost:8080";


const results = [];
function check(name, passed, detail = "") {
  results.push({ name, passed });
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  :: ${detail}` : ""}`);
}




async function main() {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const stamp = Date.now();
  const OWNER = `dsumowner${stamp}@carelog.test`;
  const CAREGIVER = `dsumcg${stamp}@carelog.test`;
  const VIEWER = `dsumview${stamp}@carelog.test`;
  const NOTE = `Anak rewel sore ${stamp}`;
  const pageErrors = [];

  try {
    // ── Workspace + recipients ────────────────────────────────────────────
    const owner = await signIn(browser, OWNER);
    owner.page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 120)));
    const ws = sql(
      `SELECT w.id FROM workspaces w
       JOIN workspace_members m ON m.workspace_id=w.id
       JOIN users u ON u.id=m.user_id
       WHERE LOWER(u.email)=LOWER('${OWNER}')`
    )[0][0];
    const uid = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${OWNER}')`)[0][0];

    const child = `Anak Ringkasan ${stamp}`;
    const elder = `Nenek Ringkasan ${stamp}`;
    // note is enabled on purpose: the sheet must NOT render a stepper for it.
    sql(
      `INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by, is_active, created_at)
       VALUES ('${ws}', '${child}', 'child', '["meal","diaper","note"]'::jsonb, '${uid}', true, now())`
    );
    sql(
      `INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by, is_active, created_at)
       VALUES ('${ws}', '${elder}', 'elderly', '["meal"]'::jsonb, '${uid}', true, now())`
    );
    const rec = sql(`SELECT id FROM care_recipients WHERE full_name='${child}'`)[0][0];
    const recElder = sql(`SELECT id FROM care_recipients WHERE full_name='${elder}'`)[0][0];

    // ── Caregiver + viewer join the owner's workspace ─────────────────────
    const cg = await signIn(browser, CAREGIVER);
    cg.page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 120)));
    const cgId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${CAREGIVER}')`)[0][0];
    sql(`DELETE FROM workspace_members WHERE user_id='${cgId}'`);
    sql(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES ('${ws}', '${cgId}', 'caregiver', now())`);
    const viewer = await signIn(browser, VIEWER);
    viewer.page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 120)));
    const viewId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${VIEWER}')`)[0][0];
    sql(`DELETE FROM workspace_members WHERE user_id='${viewId}'`);
    sql(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES ('${ws}', '${viewId}', 'viewer', now())`);

    // Assign the caregiver to BOTH recipients (OWN-008C scoping) via the
    // real API — the elder one is used for the diaper-for-elderly check, and the
    // scoping middleware fires before validation would.
    await owner.page.goto(`${WEB}/id/dashboard`, { waitUntil: "domcontentloaded" });
    for (const target of [rec, recElder]) {
      const res = await owner.page.evaluate(
        async ({ target, cgId, ws }) => {
          const r = await fetch(`/api/v1/recipients/${target}/caregivers`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Workspace-ID": ws },
            credentials: "include",
            body: JSON.stringify({ user_id: cgId }),
          });
          return r.status;
        },
        { target, cgId, ws }
      );
      if (res !== 201) throw new Error(`assign caregiver to ${target} failed: ${res}`);
    }

    // ── 1. Writer sees the trigger; viewer does not ───────────────────────
    await cg.page.goto(`${WEB}/id/recipients/${rec}`, { waitUntil: "networkidle" });
    const cgSeesTrigger = await cg.page
      .locator("[data-testid='day-summary-trigger']")
      .isVisible()
      .catch(() => false);
    check("1a. caregiver sees day-end summary trigger", cgSeesTrigger);

    await viewer.page.goto(`${WEB}/id/recipients/${rec}`, { waitUntil: "networkidle" });
    const viewerSeesTrigger = await viewer.page
      .locator("[data-testid='day-summary-trigger']")
      .isVisible()
      .catch(() => false);
    check("1b. viewer does NOT see the trigger (hidden, not disabled)", viewerSeesTrigger === false);

    // ── 2. Sheet: tick chips, disabled save ──────────────────────────────
    await cg.page.locator("[data-testid='day-summary-trigger']").click();
    await cg.page.locator("[data-testid='summary-sheet']").waitFor();
    const sheetTitle = await cg.page.locator("[role='dialog'] h2").innerText().catch(() => "");
    // Before 04.00 the sheet summarises yesterday (summary-sheet.md §3).
    check("2a. sheet title", /Ringkasan (hari ini|kemarin)/.test(sheetTitle), sheetTitle);
    check("2b. chips for meal + diaper",
      (await cg.page.locator("[data-testid='summary-chip-meal:lunch']").count()) === 1 &&
        (await cg.page.locator("[data-testid='summary-chip-diaper:wet']").count()) === 1);
    check("2c. NO chip for note (it has its own field)",
      (await cg.page.locator("[data-testid^='summary-chip-note']").count()) === 0);
    const saveBtn = cg.page.locator("[data-testid='summary-save']");
    check("2d. save disabled and explained with nothing ticked",
      (await saveBtn.isDisabled()) === true &&
        (await cg.page.locator("[role='dialog']").innerText()).includes("Centang minimal satu kegiatan"));
    const chipBox = await cg.page.locator("[data-testid='summary-chip-meal:lunch']").boundingBox();
    check("2f. chip ≥56px touch target", !!chipBox && chipBox.height >= 56, chipBox ? `${chipBox.height}px` : "");

    // ── 3. Tick lunch ×3, wet ×2 + note ──────────────────────────────────
    await cg.page.locator("[data-testid='summary-chip-meal:lunch']").click();
    await cg.page.locator("[data-testid='summary-plus-meal:lunch']").click();
    await cg.page.locator("[data-testid='summary-plus-meal:lunch']").click();
    await cg.page.locator("[data-testid='summary-chip-diaper:wet']").click();
    await cg.page.locator("[data-testid='summary-plus-diaper:wet']").click();
    check("2g. chip shows ×3", (await cg.page.locator("[data-testid='summary-chip-meal:lunch']").innerText()).includes("×3"));
    check("2h. footer counts 5", (await saveBtn.innerText()).includes("Simpan 5 catatan"));

    await cg.page.locator("#summary-note").fill(NOTE);
    await saveBtn.click();
    await cg.page.waitForSelector("[data-sonner-toast][data-type='success']", { timeout: 10000 });
    const savedMsg = await cg.page.innerText("[data-sonner-toast][data-type='success']").catch(() => "");
    check("3a. save confirmation shown", savedMsg.includes("Ringkasan tersimpan · 5 catatan"), savedMsg.slice(0, 60));

    const dbRows = sql(
      `SELECT e.category, COALESCE(e.subcategory,'-'), COALESCE(e.value_text,'-'), r.contributor_id, e.is_summary
       FROM report_entries e JOIN daily_reports r ON r.id=e.report_id
       WHERE r.recipient_id='${rec}' ORDER BY e.category`
    );
    const lunch = dbRows.filter((r) => r[0] === "meal" && r[1] === "lunch");
    const wet = dbRows.filter((r) => r[0] === "diaper" && r[1] === "wet");
    const noteRow = dbRows.find((r) => r[0] === "note");
    check("3b. one meal entry per repeat (3)", lunch.length === 3, JSON.stringify(dbRows));
    check("3c. one diaper entry per repeat (2)", wet.length === 2);
    check("3d. note entry persisted", noteRow && noteRow[2] === NOTE);
    check("3e. attributed to the caregiver, flagged summary",
      dbRows.every((r) => r[3] === cgId && r[4] === "t"), JSON.stringify(dbRows.map((r) => r[4])));

    // ── 4. Timeline groups and folds them; owner sees them too ───────────
    const viewDay = sql(`SELECT r.report_date::text FROM daily_reports r WHERE r.recipient_id='${rec}' LIMIT 1`)[0][0];
    await cg.page.goto(`${WEB}/id/recipients/${rec}?date=${viewDay}`, { waitUntil: "networkidle" });
    const group = await cg.page.locator("[data-testid='timeline-summary-group']").innerText().catch(() => "");
    check("4a. summary group folds repeats", group.includes("Makan siang ×3") && group.includes("Pipis ×2"), group.replace(/\s+/g, " "));
    check("4b. summary group shows the note", group.includes(NOTE));
    const cgBody = await cg.page.innerText("main");
    check("4c. heading and count line", /RINGKASAN AKHIR HARI · \d{2}\.\d{2}/i.test(cgBody) && cgBody.includes("dari ringkasan"));

    await owner.page.goto(`${WEB}/id/recipients/${rec}?date=${viewDay}`, { waitUntil: "networkidle" });
    const ownerGroup = await owner.page.locator("[data-testid='timeline-summary-group']").innerText().catch(() => "");
    check("4d. owner sees the same group", ownerGroup.includes("Makan siang ×3"));

    // ── 5. Server-side validation through the real API ────────────────────
    const post = (page) => async (recId, body) =>
      page.evaluate(
        async ({ recId, ws, body }) => {
          const r = await fetch(`/api/v1/recipients/${recId}/summary`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Workspace-ID": ws },
            credentials: "include",
            body: JSON.stringify(body),
          });
          return { status: r.status, code: (await r.json().catch(() => ({}))).error?.code ?? "" };
        },
        { recId, ws, body }
      );
    const cgPost = post(cg.page);

    const empty = await cgPost(rec, { items: [] });
    check("5a. no items → 400", empty.status === 400 && empty.code === "validation_error", JSON.stringify(empty));
    const tooHigh = await cgPost(rec, { items: [{ category: "meal", subcategory: "lunch", count: 150 }] });
    check("5b. count > 99 → 400", tooHigh.status === 400, JSON.stringify(tooHigh));
    const noteCat = await cgPost(rec, { items: [{ category: "note", count: 1 }] });
    check("5c. note can't be ticked → 400", noteCat.status === 400, JSON.stringify(noteCat));
    const unknown = await cgPost(rec, { items: [{ category: "hokkaido", count: 1 }] });
    check("5d. unknown category → 400", unknown.status === 400, JSON.stringify(unknown));
    const noSub = await cgPost(rec, { items: [{ category: "meal", count: 1 }] });
    check("5e. category with options needs one → 400", noSub.status === 400, JSON.stringify(noSub));
    const oldDay = await cgPost(rec, { items: [{ category: "meal", subcategory: "snack", count: 1 }], day: "2020-01-01" });
    check("5f. a day other than today/yesterday → 400", oldDay.status === 400, JSON.stringify(oldDay));
    const diaperElderly = await cgPost(recElder, { items: [{ category: "diaper", subcategory: "wet", count: 2 }] });
    check("5g. diaper for elderly is accepted", diaperElderly.status === 201, JSON.stringify(diaperElderly));

    // ── 6. Viewer POST → 403 (role symmetry on the API) ───────────────────
    await viewer.page.goto(`${WEB}/id/dashboard`, { waitUntil: "domcontentloaded" });
    const viewerPost = await post(viewer.page)(rec, { items: [{ category: "meal", subcategory: "snack", count: 1 }] });
    check("6a. viewer POST → 403", viewerPost.status === 403, JSON.stringify(viewerPost));

    // ── 7. Read side: GET /summary counts the entries ─────────────────────
    const summary = await cg.page.evaluate(
      async ({ rec, ws, day }) => {
        const r = await fetch(`/api/v1/recipients/${rec}/summary?date=${day}`, {
          headers: { "X-Workspace-ID": ws },
          credentials: "include",
        });
        return await r.json();
      },
      { rec, ws, day: viewDay }
    );
    const mealItem = (summary.data ?? []).find((i) => i.category === "meal" && i.subcategory === "lunch");
    check("7a. GET summary counts 3 lunches", mealItem && Number(mealItem.count) === 3, JSON.stringify(mealItem));

    // ── 8. EN locale renders English; already-logged chips are greyed ─────
    await owner.page.goto(`${WEB}/en/recipients/${rec}`, { waitUntil: "networkidle" });
    const enTrigger = await owner.page
      .locator("[data-testid='day-summary-trigger']", { hasText: "end-of-day summary" })
      .isVisible()
      .catch(() => false);
    check("8a. EN trigger label", enTrigger);
    await owner.page.locator("[data-testid='day-summary-trigger']").click();
    const enTitle = await owner.page.locator("[role='dialog'] h2").innerText().catch(() => "");
    check("8b. EN sheet title", /(Today|Yesterday)\u2019s summary/.test(enTitle), enTitle);
    if (viewDay === sql(`SELECT (now() AT TIME ZONE 'Asia/Jakarta')::date::text`)[0][0]) {
      await owner.page.locator("[data-testid='summary-chip-meal:lunch']").waitFor();
      await owner.page.waitForTimeout(800);
      check("8c. already-logged lunch is greyed out",
        (await owner.page.locator("[data-testid='summary-chip-meal:lunch']").isDisabled()) === true);
    } else {
      check("8c. (skipped: report day differs from today)", true);
    }

    // ── 9. No pageerror events ────────────────────────────────────────────
    check("9a. no pageerror events", pageErrors.length === 0, pageErrors.join(" | ").slice(0, 200));

    await browser.close();
  } catch (err) {
    check("FATAL: run completed without throwing", false, String(err).slice(0, 200));
    await browser.close().catch(() => {});
  } finally {
    const failed = results.filter((r) => !r.passed).length;
    console.log(`\n${"=".repeat(60)}\nTOTAL ${results.length}  PASSED ${results.length - failed}  FAILED ${failed}`);
    process.exitCode = failed > 0 ? 1 : 0;
    process.exit(process.exitCode);
  }
}

main();
