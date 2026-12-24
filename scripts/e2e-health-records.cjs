// Health records step 1 (docs/design/health-records.md) at 360px.
//
//   1. Owner: Kesehatan tab says "Alergi belum diisi"; consent, then the card
//      with allergy Penisilin and contact 112; consent is not asked again
//      when adding a vaccine
//   2. Owner: a month-only MR vaccine shows "Mar 2026" style; edit, delete
//   3. Database: details_enc does not contain Penisilin
//   4. Caregiver: reads both pages without edit controls; opens the card from
//      an Emergency incident and comes back with the description intact
//   5. Viewer: the health tab shows charts only (step 4); the card and
//      vaccine APIs answer 403
//   6. Empty card: the caregiver sees the owner's phone link
//   7. A corrupted details_enc shows the load error, never "Belum diisi"
//   8. 56px targets, no horizontal scroll at 360px, no page errors
//
// Run: node scripts/e2e-health-records.cjs   (E2E_SHOTS=dir saves screenshots,
// light and dark). Needs an API with HEALTH_DATA_KEYS set.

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
  const OMA = `Eyang Putri ${stamp}`;
  const OPA = `Eyang Kakung ${stamp}`;
  const pageErrors = [];
  const watch = (p) => p.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
  const text = async (page, sel = "main") => (await page.innerText(sel)).replace(/\s+/g, " ");

  const shot = async (page, name) => {
    if (!SHOTS) return;
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
    // Dark: the appearance cookie plus the OS preference (appearance.ts).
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

  try {
    const owner = await signIn(browser, `hrowner${stamp}@carelog.test`, { viewport: VIEWPORT });
    watch(owner.page);
    const ownerId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('hrowner${stamp}@carelog.test')`)[0][0];
    const ownerPhone = `+62812${String(stamp).slice(-7)}`;
    sql(`UPDATE users SET full_name='Rina Pemilik', phone='${ownerPhone}' WHERE id='${ownerId}'`);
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
    const cg = await join(`hrcg${stamp}@carelog.test`, "caregiver", "Sari Wulandari");
    const viewer = await join(`hrview${stamp}@carelog.test`, "viewer", "Dewi Keluarga");

    const addRecipient = (name) => {
      sql(`INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by, date_of_birth)
           VALUES ('${ws}','${name}','elderly','["meal","medication","note"]'::jsonb,'${ownerId}', '1948-05-20')`);
      const id = sql(`SELECT id FROM care_recipients WHERE full_name='${name}'`)[0][0];
      sql(`INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id) VALUES ('${ws}','${id}','${cg.id}')`);
      return id;
    };
    const rec = addRecipient(OMA);
    const rec2 = addRecipient(OPA);
    const base = `${WEB}/id/recipients/${rec}`;

    // ── 1. Owner: tab, consent, card ────────────────────────────────────
    const page = owner.page;
    await page.goto(`${base}?tab=health`, { waitUntil: "networkidle" });
    const tabRights = await page.$$eval("[data-testid^='recipient-tab-']", (els) => els.map((e) => e.getBoundingClientRect().right));
    check("1a. four tabs fit, Kesehatan active",
      tabRights.length === 4 && tabRights.every((r) => r <= VIEWPORT.width) &&
      (await page.locator("[data-testid='recipient-tab-health'][aria-current='page']").count()) === 1, tabRights.join(","));
    const banner = page.locator("[data-testid='allergy-banner']");
    check("1b. Alergi belum diisi", (await banner.getAttribute("data-status")) === "unknown" &&
      (await banner.innerText()).includes("Alergi belum diisi"));
    check("1c. rows for card and vaccines", (await text(page)).includes("Kartu kesehatan") && (await text(page)).includes("Belum ada catatan"));
    await shot(page, "1-tab-empty");

    await page.click("[data-testid='health-row-card']");
    await page.waitForURL(/\/health\/card/);
    await page.click("[data-testid='health-card-edit']");
    await page.waitForSelector("[data-testid='health-consent']");
    check("1d. consent first", (await page.isDisabled("[data-testid='health-consent-accept']")));
    await sheetShot(page, "2-consent");
    await page.check("[data-testid='health-consent-check']");
    await page.click("[data-testid='health-consent-accept']");
    await page.waitForSelector("[data-testid='health-card-sheet']");
    await page.click("[data-testid='health-chip-allergy-listed']");
    await page.fill("#health-allergies-0-name", "Penisilin");
    await page.fill("#health-allergies-0-reaction", "Ruam dan sesak napas");
    await page.click("[data-testid='health-contact-add']");
    await page.fill("#health-contacts-0-name", "Hendra");
    await page.fill("#health-contacts-0-relation", "Anak");
    await page.fill("#health-contacts-0-phone", "112");
    await page.click("[data-testid='health-chip-blood-O']");
    await page.click("[data-testid='health-chip-rhesus-positive']");
    await page.fill("#health-insurance-bpjs_number", "0001234560123");
    await sheetShot(page, "3-edit-sheet");
    await page.click("[data-testid='health-card-save']");
    await page.waitForSelector("[data-testid='health-card-sheet']", { state: "detached" });
    await page.waitForFunction(() => document.querySelector("main")?.textContent?.includes("Penisilin"));
    const cardText = await text(page);
    check("1e. card shows allergy and contact", cardText.includes("Penisilin: Ruam dan sesak napas") && cardText.includes("Hendra") && cardText.includes("112"));
    check("1f. tel link", (await page.locator("a[href='tel:112']").count()) === 1);
    check("1g. BPJS masked until Tampilkan", (await page.innerText("[data-testid='health-bpjs']")).includes("•••• 0123"));
    await page.click("[data-testid='health-bpjs-show']");
    check("1h. Tampilkan reveals it", (await page.innerText("[data-testid='health-bpjs']")).includes("0001234560123"));
    check("1i. blood type", cardText.includes("O, rhesus positif"));
    await shot(page, "4-card-owner");

    await page.goto(`${base}?tab=health`, { waitUntil: "networkidle" });
    check("1j. banner lists the allergy",
      (await banner.getAttribute("data-status")) === "listed" && (await banner.innerText()).includes("Alergi: Penisilin"));
    await shot(page, "5-tab-filled");

    // Another device saves while this sheet is open: the save must not
    // overwrite it, and the sheet offers a reload instead.
    await page.goto(`${base}/health/card`, { waitUntil: "networkidle" });
    await page.click("[data-testid='health-card-edit']");
    await page.waitForSelector("[data-testid='health-card-sheet']");
    await page.fill("#health-other_notes", "Dari ponsel ini");
    const cardApi = `${WEB}/api/v1/recipients/${rec}/health/card`;
    const current = (await (await page.request.get(cardApi, { headers: { "X-Workspace-ID": ws } })).json()).data;
    const { version, updated_at: _u, ...fields } = current;
    const other = await page.request.put(cardApi, {
      headers: { "X-Workspace-ID": ws },
      data: { ...fields, other_notes: "Dari perangkat lain", expected_version: version },
    });
    check("1l. other device saved", other.status() === 200, String(other.status()));
    await page.click("[data-testid='health-card-save']");
    await page.waitForSelector("[data-testid='health-card-conflict']");
    check("1m. conflict shown, save disabled", await page.isDisabled("[data-testid='health-card-save']"));
    await page.click("[data-testid='health-card-conflict'] button");
    await page.click("[data-testid='health-reload-confirm']");
    await page.waitForSelector("[data-testid='health-card-sheet']", { state: "detached" });
    await page.waitForFunction(() => document.querySelector("main")?.textContent?.includes("Dari perangkat lain"));
    check("1n. reload shows the other device's save", !(await text(page)).includes("Dari ponsel ini"));
    await page.goto(`${base}?tab=health`, { waitUntil: "networkidle" });

    // ── 2. Owner: vaccines ──────────────────────────────────────────────
    await page.click("[data-testid='health-row-vaccines']");
    await page.waitForURL(/\/health\/vaccines/);
    await page.waitForSelector("[data-testid='vaccine-empty']");
    check("2a. empty state", (await text(page)).includes("Belum ada catatan vaksin."));
    await page.click("[data-testid='vaccine-add']");
    await page.waitForSelector("[data-testid='vaccine-sheet']");
    check("1k. consent not asked again", (await page.locator("[data-testid='health-consent']").count()) === 0);
    await page.click("[data-testid='vaccine-suggest-MR']");
    check("2b. suggestion fills the name", (await page.inputValue("#vaccine-name")) === "MR");
    await page.click("[data-testid='vaccine-precision-month']");
    await page.selectOption("#vaccine-month", "03");
    await page.selectOption("#vaccine-year", "2026");
    await page.fill("#vaccine-place", "Posyandu");
    await sheetShot(page, "6-vaccine-sheet");
    await page.click("[data-testid='vaccine-save']");
    await page.waitForSelector("[data-testid='vaccine-sheet']", { state: "detached" });
    await page.waitForSelector("[data-testid='vaccine-row-0']");
    const row = await page.innerText("[data-testid='vaccine-row-0']");
    check("2c. month precision shown", row.includes("MR") && row.includes("Mar 2026") && row.includes("Posyandu"), row.replace(/\s+/g, " "));
    await shot(page, "7-vaccines-owner");

    await page.click("[data-testid='vaccine-row-0']");
    await page.waitForSelector("[data-testid='vaccine-sheet']");
    await page.fill("#vaccine-dose", "Dosis 2");
    await page.click("[data-testid='vaccine-save']");
    await page.waitForSelector("[data-testid='vaccine-sheet']", { state: "detached" });
    await page.waitForFunction(() => document.querySelector("[data-testid='vaccine-row-0']")?.textContent?.includes("Dosis 2"));
    check("2d. edit saved", (await page.innerText("[data-testid='vaccine-row-0']")).includes("Dosis 2"));

    // Keep one record for the caregiver, then delete a second one.
    await page.click("[data-testid='vaccine-add']");
    await page.waitForSelector("[data-testid='vaccine-sheet']");
    await page.fill("#vaccine-name", "BCG");
    await page.click("[data-testid='vaccine-precision-year']");
    await page.selectOption("#vaccine-year", "1949");
    await page.click("[data-testid='vaccine-save']");
    await page.waitForSelector("[data-testid='vaccine-sheet']", { state: "detached" });
    await page.waitForFunction(() => document.querySelectorAll("[data-testid^='vaccine-row-']").length === 2);
    await page.click("[data-testid='vaccine-row-1']");
    await page.click("[data-testid='vaccine-delete']");
    check("2e. Batal is focused", await page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "vaccine-delete-cancel"));
    check("2f. confirm names the vaccine", (await page.innerText("[role='dialog']")).includes("Hapus catatan vaksin BCG?"));
    await page.click("[data-testid='vaccine-delete-confirm']");
    await page.waitForFunction(() => document.querySelectorAll("[data-testid^='vaccine-row-']").length === 1);
    check("2g. deleted", !(await text(page)).includes("BCG"));

    // ── 3. Database ─────────────────────────────────────────────────────
    const plain = sql(`SELECT position(convert_to('Penisilin','UTF8') in details_enc) FROM health_cards WHERE recipient_id='${rec}'`)[0][0];
    check("3a. details_enc is encrypted", plain === "0", `position=${plain}`);

    // ── 4. Caregiver ────────────────────────────────────────────────────
    const cgPage = cg.page;
    await cgPage.goto(`${base}?tab=health`, { waitUntil: "networkidle" });
    check("4a. caregiver has the tab", (await cgPage.locator("[data-testid='recipient-tab-health']").count()) === 1);
    await cgPage.goto(`${base}/health/card`, { waitUntil: "networkidle" });
    const cgCard = await text(cgPage);
    check("4b. reads the card", cgCard.includes("Penisilin") && cgCard.includes("Ada yang keliru? Beri tahu pengelola."));
    check("4c. no edit control", (await cgPage.locator("[data-testid='health-card-edit']").count()) === 0);
    await shot(cgPage, "8-card-caregiver");
    await cgPage.goto(`${base}/health/vaccines`, { waitUntil: "networkidle" });
    check("4d. reads vaccines, rows are not buttons",
      (await text(cgPage)).includes("MR") && (await cgPage.locator("button[data-testid^='vaccine-row-']").count()) === 0 &&
      (await cgPage.locator("[data-testid='vaccine-add']").count()) === 0);

    await cgPage.goto(base, { waitUntil: "networkidle" });
    await cgPage.click("[data-testid='open-incident']");
    await cgPage.click("[data-testid='incident-severity-emergency']");
    await cgPage.click("[data-testid='incident-continue']");
    await cgPage.fill("#incident-description", "Jatuh di kamar mandi");
    await cgPage.click("[data-testid='incident-open-health-card']");
    await cgPage.waitForSelector("[role='dialog'] [data-testid='health-card-view']");
    const inSheet = (await cgPage.innerText("[role='dialog']")).replace(/\s+/g, " ");
    check("4e. card inside the incident sheet", inSheet.includes("Penisilin") && inSheet.includes("Hendra") && !inSheet.includes("Nomor BPJS"));
    await sheetShot(cgPage, "9-incident-card");
    await cgPage.click("[data-testid='incident-health-back']");
    check("4f. description kept", (await cgPage.inputValue("#incident-description")) === "Jatuh di kamar mandi");
    await cgPage.keyboard.press("Escape");
    const discard = cgPage.locator("[data-testid='incident-discard-confirm'], button:has-text('Buang')").first();
    if (await discard.count()) await discard.click();

    // ── 5. Viewer ───────────────────────────────────────────────────────
    await viewer.page.goto(`${base}?tab=health`, { waitUntil: "networkidle" });
    const vrows = await viewer.page.locator("[data-testid^='health-row-']").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
    check("5a. viewer's health tab has charts only, no card or vaccines", JSON.stringify(vrows) === JSON.stringify(["health-row-charts"]), JSON.stringify(vrows));
    for (const p of ["card", "vaccinations"]) {
      const res = await viewer.page.request.get(`${WEB}/api/v1/recipients/${rec}/health/${p}`, { headers: { "X-Workspace-ID": ws } });
      check(`5b. viewer ${p} API is 403`, res.status() === 403, String(res.status()));
    }
    for (const p of ["card", "vaccines"]) {
      await viewer.page.goto(`${base}/health/${p}`, { waitUntil: "networkidle" });
      check(`5c. viewer opening /health/${p} is sent back`, !viewer.page.url().includes("/health/"), viewer.page.url());
    }

    // ── 6. Empty card: owner's phone ────────────────────────────────────
    await cgPage.goto(`${WEB}/id/recipients/${rec2}/health/card`, { waitUntil: "networkidle" });
    const call = cgPage.locator("[data-testid='health-owner-call']");
    check("6a. owner phone link", (await call.count()) > 0 && (await call.first().getAttribute("href")) === `tel:${ownerPhone}`);
    check("6b. says it is not filled in", (await text(cgPage)).includes("Kartu kesehatan belum diisi."));
    await shot(cgPage, "10-empty-caregiver");

    // ── 7. Corrupted card ───────────────────────────────────────────────
    sql(`UPDATE health_cards SET details_enc = decode('0464657631000000','hex') WHERE recipient_id='${rec}'`);
    await page.goto(`${base}/health/card`, { waitUntil: "networkidle" });
    const broken = await text(page);
    check("7a. card page shows the load error", (await page.locator("[data-testid='health-load-error']").count()) === 1 &&
      broken.includes("Jangan anggap tidak ada alergi") && !broken.includes("Belum diisi"));
    await page.goto(`${base}?tab=health`, { waitUntil: "networkidle" });
    check("7b. tab shows the load error, no banner", (await page.locator("[data-testid='health-load-error']").count()) === 1 &&
      (await page.locator("[data-testid='allergy-banner']").count()) === 0);
    await shot(page, "11-load-error");

    // ── 8. Targets, width, errors ───────────────────────────────────────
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
    sql(`DELETE FROM health_cards WHERE recipient_id='${rec}'`);
    const small = [
      ...(await smallOn(page, `${base}?tab=health`)),
      ...(await smallOn(page, `${base}/health/vaccines`)),
      ...(await smallOn(cgPage, `${WEB}/id/recipients/${rec2}/health/card`)),
    ];
    check("8a. controls ≥56px tall", small.length === 0, small.join(", "));
    const widths = [];
    for (const url of [`${base}?tab=health`, `${base}/health/card`, `${base}/health/vaccines`]) {
      await page.goto(url, { waitUntil: "networkidle" });
      widths.push(await page.evaluate(() => document.documentElement.scrollWidth));
    }
    check("8b. no horizontal scroll at 360px", widths.every((w) => w <= VIEWPORT.width), widths.join(","));
    check("8c. no page errors", pageErrors.length === 0, pageErrors.join(" | "));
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
