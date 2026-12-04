// Recipient page, Profil tab, brand v2 (docs/design/recipient-page.md §3)
// at 360px. Behaviour of the instruction editor and of assign/revoke is in
// e2e-parent-notes.cjs and e2e-assignments.cjs; this covers the layout.
//
//   1. Owner: profile card (name, "{care type} · {age}", 2×2 facts,
//      "Yang dicatat" badges, "Ubah profil"), instruction cards, care team
//      with "Anda (…)", role and "sejak …", revoke buttons, "Tugaskan pengasuh"
//   2. Sheets: instruction editor, assign (with candidates), revoke confirm
//   3. Caregiver: no "Ubah profil" but the owner-only line, no instruction
//      cards, no team controls, "Anda (…)" on their own row
//   4. 56px targets, no horizontal scroll, no page errors
//
// Run: node scripts/e2e-recipient-profil.cjs   (E2E_SHOTS=dir saves screenshots)

const path = require("node:path");
const { chromium } = require("./lib/playwright.cjs");
const { sql, signIn } = require("./lib/e2e-auth.cjs");

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const SHOTS = process.env.E2E_SHOTS || "";
const VIEWPORT = { width: 360, height: 780 };
const TOUCH_TARGET_PX = 56;
const results = [];
function check(name, passed, detail = "") {
  results.push({ name, passed });
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  :: ${detail}` : ""}`);
}

async function main() {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const stamp = Date.now();
  const CHILD = `Budi Santoso ${stamp}`;
  const pageErrors = [];
  const watch = (p) => p.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));

  try {
    const owner = await signIn(browser, `pfowner${stamp}@carelog.test`, { viewport: VIEWPORT });
    watch(owner.page);
    const ownerId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('pfowner${stamp}@carelog.test')`)[0][0];
    sql(`UPDATE users SET full_name='Rina Pemilik' WHERE id='${ownerId}'`);
    const ws = sql(`SELECT workspace_id FROM workspace_members WHERE user_id='${ownerId}'`)[0][0];
    sql(`UPDATE workspaces SET plan='pro' WHERE id='${ws}'`);

    const join = async (email, role, name) => {
      const s = await signIn(browser, email, { viewport: VIEWPORT });
      watch(s.page);
      const id = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${email}')`)[0][0];
      sql(`UPDATE users SET full_name='${name}' WHERE id='${id}'`);
      sql(`DELETE FROM workspace_members WHERE user_id='${id}'`);
      sql(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES ('${ws}','${id}','${role}', now())`);
      return { ...s, id };
    };
    const cg = await join(`pfcg${stamp}@carelog.test`, "caregiver", "Sari Wulandari");
    await join(`pfcg2${stamp}@carelog.test`, "caregiver", "Ani Lestari");

    sql(`INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by, date_of_birth, gender, weight_kg, height_cm)
         VALUES ('${ws}','${CHILD}','child','["meal","medication","sleep","note"]'::jsonb,'${ownerId}', '2023-03-12', 'male', 14.2, 96)`);
    const rec = sql(`SELECT id FROM care_recipients WHERE full_name='${CHILD}'`)[0][0];
    sql(`INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id) VALUES ('${ws}','${rec}','${cg.id}')`);
    sql(`INSERT INTO parent_notes (workspace_id, recipient_id, note_type, content, created_by)
         VALUES ('${ws}','${rec}','standing','Susu formula 150 ml tiap 3 jam.','${ownerId}')`);

    const shot = async (page, name) => {
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
    };

    // ── 1. Owner ─────────────────────────────────────────────────────────
    const page = owner.page;
    await page.goto(`${WEB}/id/recipients/${rec}?tab=profile`, { waitUntil: "networkidle" });
    const card = (await page.locator("[data-testid='profile-card']").innerText()).replace(/\s+/g, " ");
    check("1a. name and care type · age", card.includes(CHILD) && /Anak · \d+ tahun/.test(card), card.slice(0, 120));
    check("1b. facts grid", card.includes("12 Mar 2023") && card.includes("Laki-laki") && card.includes("14,2 kg") && card.includes("96 cm"));
    check("1c. Yang dicatat badges", card.includes("Yang dicatat") && card.includes("Obat"));
    check("1d. Ubah profil for the owner", card.includes("Ubah profil"));
    check("1e. instruction cards", (await page.locator("[data-testid^='instruction-card-']").count()) === 2);
    check("1f. empty today's note says so",
      (await page.locator("[data-testid='instruction-card-daily']").innerText()).includes("Belum ada. Hilang sendiri besok."));
    const team = (await page.locator("[data-testid='care-team']").innerText()).replace(/\s+/g, " ");
    check("1g. care team rows", team.includes("Anda (Rina Pemilik)") && team.includes("Sari Wulandari") && /Pengasuh · sejak \d+ \w+/.test(team), team);
    check("1h. heading counts the team", (await page.innerText("main")).includes(`Yang merawat ${CHILD} (2)`));
    check("1i. revoke on the caregiver only", (await page.locator("[data-testid^='revoke-']").count()) === 1);
    await shot(page, "1-owner");

    // ── 2. Sheets ────────────────────────────────────────────────────────
    await page.locator("[data-testid='instruction-edit-standing']").click();
    check("2a. instruction sheet pre-filled",
      (await page.locator("#instruction-standing").inputValue()) === "Susu formula 150 ml tiap 3 jam.");
    await shot(page, "2-instruction-sheet");
    await page.keyboard.press("Escape");
    await page.locator("[role='dialog']").waitFor({ state: "detached" });
    await page.locator("[data-testid='assign-open']").click();
    check("2b. assign sheet lists the unassigned caregiver",
      (await page.locator("[data-testid^='assign-candidate-']").count()) === 1);
    await page.locator("[data-testid^='assign-candidate-']").first().click();
    check("2c. footer names the pick", (await page.locator("[data-testid='assign-confirm']").innerText()).includes("Tugaskan Ani"));
    await shot(page, "3-assign-sheet");
    await page.keyboard.press("Escape");
    await page.locator("[role='dialog']").waitFor({ state: "detached" });
    await page.locator("[data-testid^='revoke-']").click();
    check("2d. revoke asks first", (await page.locator("[role='dialog']").innerText()).includes("Cabut akses Sari dari"));
    await shot(page, "4-revoke");
    await page.keyboard.press("Escape");

    // ── 3. Caregiver ─────────────────────────────────────────────────────
    await cg.page.goto(`${WEB}/id/recipients/${rec}?tab=profile`, { waitUntil: "networkidle" });
    const cgMain = (await cg.page.innerText("main")).replace(/\s+/g, " ");
    check("3a. owner-only line, no Ubah profil", cgMain.includes("Hanya pengelola yang bisa mengubah profil.") && !cgMain.includes("Ubah profil"));
    check("3b. no instruction cards", (await cg.page.locator("[data-testid^='instruction-card-']").count()) === 0);
    check("3c. no team controls",
      (await cg.page.locator("[data-testid^='revoke-'], [data-testid='assign-open']").count()) === 0);
    check("3d. own row says Anda", cgMain.includes("Anda (Sari Wulandari)"));
    await shot(cg.page, "5-caregiver");

    // ── 4. Targets, width, errors ────────────────────────────────────────
    const small = await page.locator("main a, main button").evaluateAll(
      (els, min) =>
        els
          .map((e) => ({ t: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 24), r: e.getBoundingClientRect() }))
          .filter((x) => x.r.width > 0 && x.r.height > 0 && x.r.height < min)
          .map((x) => `${x.t}:${Math.round(x.r.height)}`),
      TOUCH_TARGET_PX
    );
    check("4a. controls ≥56px tall", small.length === 0, small.join(", "));
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    check("4b. no horizontal scroll at 360px", width <= VIEWPORT.width, `${width}px`);
    check("4c. no page errors", pageErrors.length === 0, pageErrors.join(" | "));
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
