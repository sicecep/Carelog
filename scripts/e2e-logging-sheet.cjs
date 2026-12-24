// LoggingSheet brand v2 (docs/design/logging-sheet.md, variant B "pick, then
// Simpan") end to end at 360px.
//
//   1. Owner logs Vitamin D; the caregiver's Obat tile opens the sheet on its
//      options with "untuk {name}" and the "Sudah dicatat hari ini" banner
//   2. "Simpan" with nothing picked shakes and says "Pilih salah satu dulu";
//      nothing is saved
//   3. Picking an option selects it (aria-pressed) and the footer reads
//      "Simpan {option}"; nothing is saved until the footer is tapped
//   4. "Ubah" opens "Kapan?"; one tap on a slot returns to the options with the
//      time in the row; the save stores that time and toasts "… tersimpan · …"
//   5. A failed save keeps the choice, shows the error banner and "Coba simpan
//      lagi"; the retry saves
//   6. Typed note + close → "Buang catatan ini?"; "Lanjutkan menulis" keeps the
//      text; "Buang" closes without saving
//   7. Vital: "48" shows the spec copy; "37,8" (decimal comma) saves 37.8
//   8. Note counter appears only from 80% of the limit
//   9. Recipient page: "Catat kegiatan" opens the 3-column category picker
//      with a back arrow on the options step; no banner for Makan
//  10. 56px targets, no horizontal scroll, no page errors
//
// Run: node scripts/e2e-logging-sheet.cjs   (E2E_SHOTS=dir saves screenshots)

const path = require("node:path");
const { chromium } = require("./lib/playwright.cjs");
const { sql, signIn } = require("./lib/e2e-auth.cjs");

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const SHOTS = process.env.E2E_SHOTS || "";
const VIEWPORT = { width: 360, height: 780 };
const TOUCH_TARGET_PX = 56;
const NOTE_MAX = 500;
const results = [];
function check(name, passed, detail = "") {
  results.push({ name, passed });
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  :: ${detail}` : ""}`);
}

async function main() {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const stamp = Date.now();
  const OWNER = `lsowner${stamp}@carelog.test`;
  const CG = `lscg${stamp}@carelog.test`;
  const CHILD = `Budi ${stamp}`;
  const pageErrors = [];

  try {
    const owner = await signIn(browser, OWNER, { viewport: VIEWPORT });
    owner.page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
    const ownerId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${OWNER}')`)[0][0];
    sql(`UPDATE users SET full_name='Rina Pemilik' WHERE id='${ownerId}'`);
    const ws = sql(`SELECT workspace_id FROM workspace_members WHERE user_id='${ownerId}'`)[0][0];

    const cg = await signIn(browser, CG, { viewport: VIEWPORT });
    cg.page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
    const cgId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${CG}')`)[0][0];
    sql(`DELETE FROM workspace_members WHERE user_id='${cgId}'`);
    sql(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES ('${ws}','${cgId}','caregiver', now())`);

    sql(`INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by)
         VALUES ('${ws}','${CHILD}','child','["meal","medication","health","note"]'::jsonb,'${ownerId}')`);
    const rec = sql(`SELECT id FROM care_recipients WHERE workspace_id='${ws}'`)[0][0];
    sql(`INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id) VALUES ('${ws}','${rec}','${cgId}')`);

    const entries = (where = "") =>
      sql(`SELECT e.category, e.subcategory, coalesce(e.value_text,''), coalesce(e.value_json::text,''),
                  to_char(e.occurred_at AT TIME ZONE 'Asia/Jakarta', 'HH24.MI')
           FROM report_entries e JOIN daily_reports r ON r.id=e.report_id
           WHERE r.recipient_id='${rec}' ${where} ORDER BY e.created_at`);
    const shot = async (page, name) => {
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
    };

    // ── 1. Owner logs Vitamin D; caregiver opens Obat ─────────────────────
    await owner.page.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    const ownerLog = await owner.page.evaluate(async ({ rec, ws }) => {
      const r = await fetch(`/api/v1/recipients/${rec}/entries`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Workspace-ID": ws },
        credentials: "include",
        body: JSON.stringify({ category: "medication", subcategory: "vitamin_d" }),
      });
      return r.status;
    }, { rec, ws });
    check("1a. owner logged Vitamin D", ownerLog === 201, String(ownerLog));

    const page = cg.page;
    await page.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    await page.locator("[data-testid='quick-log-medication']").click();
    const dialog = page.locator("[role='dialog']");
    await dialog.waitFor();
    const head = await dialog.innerText();
    check("1b. header names the category and recipient", head.includes("Obat") && head.includes(`untuk ${CHILD}`));
    const banner = page.locator("[data-testid='already-logged']");
    const bannerText = (await banner.innerText().catch(() => "")).replace(/\s+/g, " ");
    check("1c. already-logged banner names option, person and role",
      bannerText.includes("Sudah dicatat hari ini") && bannerText.includes("Vitamin D") &&
        bannerText.includes("oleh Rina (Pengelola)"), bannerText);
    check("1d. time row says Sekarang", (await page.locator("[data-testid='logging-time-row']").innerText()).includes("Sekarang"));
    check("1e. no back arrow when opened from a tile", (await page.locator("[data-testid='logging-back']").count()) === 0);
    await shot(page, "1-options-banner");

    // ── 2. Simpan with nothing picked ────────────────────────────────────
    const save = page.locator("[data-testid='logging-save']");
    check("2a. footer reads Simpan before a pick", (await save.innerText()).trim() === "Simpan");
    await save.click();
    const hint = await dialog.locator("[role='alert']").first().innerText().catch(() => "");
    check("2b. nothing picked → Pilih salah satu dulu", hint.includes("Pilih salah satu dulu"), hint);
    check("2c. nothing saved", entries(`AND r.contributor_id='${cgId}'`).length === 0);

    // ── 3. Pick selects, doesn't save ────────────────────────────────────
    const iron = page.locator("[data-testid='log-option-iron']");
    await iron.click();
    check("3a. option marked selected", (await iron.getAttribute("aria-pressed")) === "true");
    check("3b. footer reads Simpan Zat besi", (await save.innerText()).includes("Simpan Zat besi"));
    check("3c. pick alone saves nothing", entries(`AND r.contributor_id='${cgId}'`).length === 0);
    await shot(page, "2-option-picked");

    // ── 4. Kapan? ────────────────────────────────────────────────────────
    await page.locator("[data-testid='logging-time-row']").click();
    await page.locator("[data-testid='logging-time-step']").waitFor();
    check("4a. time step titled Kapan?", (await dialog.innerText()).includes("Kapan?"));
    await shot(page, "3-time-step");
    // Open the latest part of the day that has started, then take its newest
    // half-hour tile ("14.00"); no part has started before 05.00.
    const openPart = page.locator("[data-testid^='logging-time-step-part-']:not([disabled])").last();
    if ((await openPart.count()) > 0) await openPart.click();
    const exact = page.locator("[data-testid^='logging-time-step-slot-']").last();
    const hasSlot = (await exact.count()) > 0;
    let slotLabel = "";
    if (hasSlot) {
      slotLabel = (await exact.innerText()).trim();
      await exact.click();
      check("4b. one tap returns to the options", (await page.locator("[data-testid='log-option-iron']").count()) === 1);
      check("4c. time row shows the slot", (await page.locator("[data-testid='logging-time-row']").innerText()).includes(slotLabel), slotLabel);
      check("4d. option still selected", (await iron.getAttribute("aria-pressed")) === "true");
    } else {
      check("4b. (skipped: just after midnight, no slots)", true);
      await page.locator("[data-testid='logging-back']").click();
    }

    // ── 5. Failed save, then retry ───────────────────────────────────────
    await page.route("**/api/v1/recipients/*/entries", (route) => route.abort(), { times: 1 });
    await save.click();
    await page.locator("[data-testid='logging-failed']").waitFor({ timeout: 10000 });
    const failText = await page.locator("[data-testid='logging-failed']").innerText();
    check("5a. failure banner names the option", failText.includes("Zat besi belum tersimpan"), failText.replace(/\s+/g, " "));
    check("5b. footer offers Coba simpan lagi", (await save.innerText()).includes("Coba simpan lagi"));
    check("5c. choice kept", (await iron.getAttribute("aria-pressed")) === "true");
    await shot(page, "4-save-failed");
    await save.click();
    await page.waitForSelector("[data-sonner-toast][data-type='success']", { timeout: 10000 });
    const toast = await page.innerText("[data-sonner-toast][data-type='success']");
    check("5d. toast says Zat besi tersimpan · time", /Zat besi tersimpan · \d{2}\.\d{2}/.test(toast), toast);
    const saved = entries(`AND r.contributor_id='${cgId}'`);
    check("5e. one entry saved", saved.length === 1 && saved[0][1] === "iron", JSON.stringify(saved));
    if (hasSlot) check("5f. saved at the picked time", saved[0]?.[4] === slotLabel, `${saved[0]?.[4]} vs ${slotLabel}`);
    check("5g. tile flashes", (await page.locator("[data-testid='quick-log-medication'][data-flash='true']").count()) === 1);
    await page.waitForSelector("[data-sonner-toast]", { state: "detached", timeout: 10000 }).catch(() => {});

    // ── 6. Discard step ──────────────────────────────────────────────────
    await page.locator("[data-testid='quick-log-meal']").click();
    await page.locator("[data-testid='log-option-lunch']").click();
    const NOTE = "Habis setengah porsi";
    await page.locator("#logging-note").fill(NOTE);
    await page.keyboard.press("Escape");
    check("6a. close with text asks Buang catatan ini?", (await dialog.innerText()).includes("Buang catatan ini?"));
    await shot(page, "5-discard");
    await page.locator("[data-testid='logging-discard-keep']").click();
    check("6b. Lanjutkan menulis keeps the text", (await page.locator("#logging-note").inputValue()) === NOTE);
    // A pick without text closes at once; with text it asks again, then Buang closes.
    await dialog.getByRole("button", { name: "Tutup" }).click();
    await page.locator("[data-testid='logging-discard-confirm']").click();
    await page.waitForTimeout(300);
    check("6c. Buang closes the sheet", (await page.locator("[role='dialog']").count()) === 0);
    check("6d. nothing saved by Buang", entries(`AND e.category='meal'`).length === 0);

    // ── 7. Vital with a decimal comma ────────────────────────────────────
    await page.locator("[data-testid='quick-log-health']").click();
    await page.locator("[data-testid='log-option-temperature']").click();
    const temp = page.locator("#vital-value");
    await temp.fill("48");
    const err = await page.locator("#vital-value-error").innerText().catch(() => "");
    check("7a. range error in spec copy", err.includes("Suhu Tubuh harus antara 34 dan 42 °C. Contoh: 37,8"), err);
    const tempBox = await temp.boundingBox();
    check("7b. vital input is 72px", !!tempBox && Math.round(tempBox.height) === 72, tempBox ? `h=${tempBox.height}` : "");
    check("7c. footer reads Simpan Suhu Tubuh", (await save.innerText()).includes("Simpan Suhu Tubuh"));
    await shot(page, "6-vital-error");
    await save.click();
    check("7d. invalid value not saved", entries(`AND e.subcategory='temperature'`).length === 0);
    await temp.fill("37,8");
    await save.click();
    await page.waitForSelector("[data-sonner-toast][data-type='success']", { timeout: 10000 });
    const vital = entries(`AND e.subcategory='temperature'`);
    check("7e. 37,8 saved as 37.8", vital.length === 1 && vital[0][3].replace(/\s/g, "") === '{"value":37.8}', JSON.stringify(vital));

    // ── 8. Counter only from 80% ─────────────────────────────────────────
    await page.locator("[data-testid='quick-log-note']").click();
    const note = page.locator("#logging-note");
    await note.fill("a".repeat(NOTE_MAX * 0.8 - 1));
    check("8a. no counter below 80%", !(await dialog.innerText()).includes(`/${NOTE_MAX}`));
    await note.fill("a".repeat(NOTE_MAX * 0.8));
    check("8b. counter from 80%", (await dialog.innerText()).includes(`${NOTE_MAX * 0.8}/${NOTE_MAX}`));
    await note.fill("");
    await save.click();
    check("8c. empty note → Tulis catatannya dulu", (await dialog.innerText()).includes("Tulis catatannya dulu"));
    await dialog.getByRole("button", { name: "Tutup" }).click();

    // ── 9. Recipient page: category picker ───────────────────────────────
    await page.goto(`${WEB}/id/recipients/${rec}`, { waitUntil: "networkidle" });
    await page.locator("[data-testid='open-logging']").click();
    await dialog.waitFor();
    const tiles = page.locator("[data-testid^='log-category-']");
    const boxes = await tiles.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
    check("9a. 3 tiles in the first row", boxes.filter((t) => t === boxes[0]).length === 3, JSON.stringify(boxes));
    await shot(page, "0-category-picker");
    await page.locator("[data-testid='log-category-meal']").click();
    check("9b. back arrow on the options step", (await page.locator("[data-testid='logging-back']").count()) === 1);
    check("9c. no banner for Makan", (await page.locator("[data-testid='already-logged']").count()) === 0);

    // ── 10. Targets, width, errors ───────────────────────────────────────
    const small = await dialog.locator("button, label[for^='logging-photo']").evaluateAll((els, min) =>
      els
        .map((e) => ({ t: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 20), r: e.getBoundingClientRect() }))
        .filter((x) => x.r.width > 0 && (x.r.height < min || x.r.width < min))
        .map((x) => `${x.t}:${Math.round(x.r.width)}x${Math.round(x.r.height)}`),
      TOUCH_TARGET_PX
    );
    check("10a. every control in the sheet is ≥56px", small.length === 0, small.join(", "));
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    check("10b. no horizontal scroll at 360px", width <= VIEWPORT.width, `${width}px`);
    check("10c. no page errors", pageErrors.length === 0, pageErrors.join(" | "));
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
