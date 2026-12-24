// IncidentSheet brand v2 (docs/design/incident-sheet.md, variant A "call
// first, report after") end to end at 360px.
//
//   1. "Catat insiden" opens on "Seberapa serius?" with the recipient named,
//      four 72px levels and the new descriptions (no "112 segera dihubungi")
//   2. Kirim with nothing: "Pilih salah satu jenis." and focus on the first
//      tile; a short description shows "minimal 20 huruf (baru n)"; nothing saved
//   3. Sedang report: success names the owner, then the sheet closes itself
//   4. Close with input asks "Buang laporan insiden?"; Lanjutkan keeps it,
//      Buang closes without saving
//   5. DARURAT: the call screen (tel:119, tel:112) comes first; the report
//      takes 5 letters; Kapan? sets occurred_at; a failed send repeats the call
//      buttons and offers "Coba kirim lagi"; the retry ends on the share step,
//      which ignores Escape
//   6. Server: 5 letters pass for high, fail for medium
//   7. 56px targets, no horizontal scroll, no page errors
//
// Run: node scripts/e2e-incident-sheet.cjs   (E2E_SHOTS=dir saves screenshots)

const path = require("node:path");
const { chromium } = require("./lib/playwright.cjs");
const { sql, signIn } = require("./lib/e2e-auth.cjs");

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const SHOTS = process.env.E2E_SHOTS || "";
const VIEWPORT = { width: 360, height: 780 };
const TOUCH_TARGET_PX = 56;
const SEVERITY_PX = 72;
const AUTO_CLOSE_WAIT_MS = 2500;
const results = [];
function check(name, passed, detail = "") {
  results.push({ name, passed });
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  :: ${detail}` : ""}`);
}

async function main() {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const stamp = Date.now();
  const OWNER = `isowner${stamp}@carelog.test`;
  const CG = `iscg${stamp}@carelog.test`;
  const CHILD = `Budi ${stamp}`;
  const pageErrors = [];

  try {
    const owner = await signIn(browser, OWNER, { viewport: VIEWPORT });
    const ownerId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${OWNER}')`)[0][0];
    sql(`UPDATE users SET full_name='Rina Pemilik' WHERE id='${ownerId}'`);
    const ws = sql(`SELECT workspace_id FROM workspace_members WHERE user_id='${ownerId}'`)[0][0];

    const cg = await signIn(browser, CG, { viewport: VIEWPORT });
    cg.page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
    const cgId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${CG}')`)[0][0];
    sql(`DELETE FROM workspace_members WHERE user_id='${cgId}'`);
    sql(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES ('${ws}','${cgId}','caregiver', now())`);
    sql(`INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by)
         VALUES ('${ws}','${CHILD}','child','["meal"]'::jsonb,'${ownerId}')`);
    const rec = sql(`SELECT id FROM care_recipients WHERE workspace_id='${ws}'`)[0][0];
    sql(`INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id) VALUES ('${ws}','${rec}','${cgId}')`);

    const incidents = () =>
      sql(`SELECT severity, type, description, to_char(occurred_at AT TIME ZONE 'Asia/Jakarta', 'HH24.MI')
           FROM incidents WHERE recipient_id='${rec}' ORDER BY created_at`);
    const shot = async (name) => {
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
    };

    const page = cg.page;
    const dialog = page.locator("[role='dialog']");
    const submit = page.locator("[data-testid='incident-submit']");
    const openSheet = async () => {
      await page.locator("[data-testid='home-open-incident']").click();
      await dialog.waitFor();
    };

    // ── 1. Severity ──────────────────────────────────────────────────────
    await page.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    await openSheet();
    const text1 = await dialog.innerText();
    check("1a. header names the recipient", text1.includes("Catat insiden") && text1.includes(`untuk ${CHILD}`));
    check("1b. asks Seberapa serius?", text1.includes("Seberapa serius?"));
    check("1c. new copy, no 112 promise",
      text1.includes("Pengelola langsung diberi tahu") && text1.includes("Nyawa atau keselamatan terancam") &&
        !text1.includes("112 segera"));
    const heights = await page.locator("[data-testid^='incident-severity-']").evaluateAll((els) =>
      els.map((e) => Math.round(e.getBoundingClientRect().height))
    );
    check("1d. four levels, each ≥72px", heights.length === 4 && heights.every((h) => h >= SEVERITY_PX), JSON.stringify(heights));
    await shot("1-severity");

    // ── 2. Validation ────────────────────────────────────────────────────
    await page.locator("[data-testid='incident-severity-medium']").click();
    check("2a. helper says minimal 20 huruf", (await dialog.innerText()).includes("Minimal 20 huruf."));
    await submit.click();
    check("2b. missing type error", (await dialog.innerText()).includes("Pilih salah satu jenis."));
    check("2c. focus moves to the first tile",
      (await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))) === "incident-type-fall");
    await page.locator("[data-testid='incident-type-behavioral']").click();
    await page.locator("#incident-description").fill("Rewel terus");
    await submit.click();
    const short = await dialog.innerText();
    check("2d. too-short copy with the count", short.includes("minimal 20 huruf (baru 11)"));
    check("2e. nothing saved", incidents().length === 0);
    await shot("2-incomplete");

    // ── 3. Sedang sent, auto-close ───────────────────────────────────────
    await page.locator("#incident-description").fill("Rewel terus sejak bangun tidur siang");
    await submit.click();
    await page.locator("[data-testid='incident-sent']").waitFor({ timeout: 10000 });
    const sent = await dialog.innerText();
    check("3a. success names the owner", sent.includes("Laporan terkirim") && sent.includes("Rina (Pengelola) akan melihatnya"), sent.replace(/\s+/g, " "));
    await shot("3-sent");
    await page.waitForTimeout(AUTO_CLOSE_WAIT_MS);
    check("3b. closes by itself", (await dialog.count()) === 0);
    const row = incidents()[0];
    check("3c. saved as medium/behavioral", row?.[0] === "medium" && row?.[1] === "behavioral", JSON.stringify(row));

    // ── 4. Discard ───────────────────────────────────────────────────────
    await openSheet();
    await page.locator("[data-testid='incident-severity-low']").click();
    await page.locator("[data-testid='incident-type-fall']").click();
    await page.keyboard.press("Escape");
    check("4a. Escape with input asks Buang laporan insiden?", (await dialog.innerText()).includes("Buang laporan insiden?"));
    await page.locator("[data-testid='incident-discard-keep']").click();
    check("4b. Lanjutkan laporan keeps the type",
      (await page.locator("[data-testid='incident-type-fall']").getAttribute("aria-pressed")) === "true");
    await dialog.getByRole("button", { name: "Tutup" }).click();
    await page.locator("[data-testid='incident-discard-confirm']").click();
    await page.waitForTimeout(300);
    check("4c. Buang closes", (await dialog.count()) === 0);
    check("4d. nothing saved by Buang", incidents().length === 1);

    // ── 5. DARURAT ───────────────────────────────────────────────────────
    await openSheet();
    await page.locator("[data-testid='incident-severity-emergency']").click();
    const help = await dialog.innerText();
    check("5a. call screen first", help.includes(`DARURAT · ${CHILD}`) && help.includes("Minta bantuan dulu"));
    check("5b. tel:119 and tel:112",
      (await page.locator("[data-testid='incident-call-119']").getAttribute("href")) === "tel:119" &&
        (await page.locator("[data-testid='incident-call-112']").getAttribute("href")) === "tel:112");
    await shot("4-emergency-call");
    await page.locator("[data-testid='incident-continue']").click();
    check("5c. pill says DARURAT", (await page.locator("[data-testid='incident-severity-pill']").innerText()).includes("DARURAT"));
    check("5d. short-form label and 5-letter helper",
      (await dialog.innerText()).includes("Ceritakan singkat (boleh pakai suara)") && (await dialog.innerText()).includes("Minimal 5 huruf."));
    check("5e. footer says Kirim laporan darurat", (await submit.innerText()).includes("Kirim laporan darurat"));
    await page.locator("[data-testid='incident-type-medical']").click();
    await page.locator("#incident-description").fill("Kejang");

    await page.locator("[data-testid='incident-time-row']").click();
    const openPart = page.locator("[data-testid^='incident-time-step-part-']:not([disabled])").last();
    if ((await openPart.count()) > 0) await openPart.click();
    const slot = page.locator("[data-testid^='incident-time-step-slot-']").last();
    let slotLabel = "";
    if ((await slot.count()) > 0) {
      slotLabel = (await slot.innerText()).trim();
      await slot.click();
      check("5f. time row shows the slot", (await page.locator("[data-testid='incident-time-row']").innerText()).includes(slotLabel));
    } else {
      check("5f. (skipped: just after midnight)", true);
      await page.locator("[data-testid='incident-back']").click();
    }
    await shot("5-emergency-details");

    await page.route("**/api/v1/recipients/*/incidents", (route) => route.abort(), { times: 1 });
    await submit.click();
    await page.locator("[data-testid='incident-failed']").waitFor({ timeout: 10000 });
    check("5g. failed banner repeats the call buttons",
      (await page.locator("[data-testid='incident-failed'] [data-testid='incident-call-119']").count()) === 1);
    check("5h. footer offers Coba kirim lagi", (await submit.innerText()).includes("Coba kirim lagi"));
    await shot("6-emergency-failed");
    await submit.click();
    await page.locator("[data-testid='incident-share-whatsapp']").waitFor({ timeout: 10000 });
    const urgent = await dialog.innerText();
    check("5i. emergency sent copy names who was notified",
      urgent.includes("Laporan darurat terkirim") && urgent.includes("Rina (Pengelola) sudah dikirimi notifikasi dan email."));
    check("5j. Kabari keluarga juga?", urgent.includes("Kabari keluarga juga?"));
    await shot("7-emergency-sent");
    await page.keyboard.press("Escape");
    check("5k. Escape ignored on the share step", (await dialog.count()) === 1);
    const urgentRow = incidents()[1];
    check("5l. saved as emergency with 5+ letters", urgentRow?.[0] === "emergency" && urgentRow?.[2] === "Kejang", JSON.stringify(urgentRow));
    if (slotLabel) check("5m. occurred_at is the picked slot", urgentRow?.[3] === slotLabel, `${urgentRow?.[3]} vs ${slotLabel}`);
    await page.locator("[data-testid='incident-done']").click();
    check("5n. Selesai closes", (await dialog.count()) === 0);

    // ── 6. Server minimum by severity ────────────────────────────────────
    const post = (severity) =>
      page.evaluate(async ({ rec, ws, severity }) => {
        const r = await fetch(`/api/v1/recipients/${rec}/incidents`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Workspace-ID": ws },
          credentials: "include",
          body: JSON.stringify({ type: "fall", severity, description: "Jatuh" }),
        });
        return r.status;
      }, { rec, ws, severity });
    check("6a. high accepts 5 letters", (await post("high")) === 201);
    check("6b. medium rejects 5 letters", (await post("medium")) === 400);

    // ── 7. Targets, width, errors ────────────────────────────────────────
    await openSheet();
    await page.locator("[data-testid='incident-severity-high']").click();
    const small = await dialog.locator("button, a, label[for='incident-photo-input']").evaluateAll(
      (els, min) =>
        els
          .map((e) => ({ t: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 20), r: e.getBoundingClientRect() }))
          .filter((x) => x.r.width > 0 && (x.r.height < min || x.r.width < min))
          .map((x) => `${x.t}:${Math.round(x.r.width)}x${Math.round(x.r.height)}`),
      TOUCH_TARGET_PX
    );
    check("7a. every control in the sheet is ≥56px", small.length === 0, small.join(", "));
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    check("7b. no horizontal scroll at 360px", width <= VIEWPORT.width, `${width}px`);
    check("7c. no page errors", pageErrors.length === 0, pageErrors.join(" | "));
  } catch (e) {
    const open = browser.contexts().flatMap((c) => c.pages());
    if (SHOTS && open.length) {
      await open[open.length - 1].screenshot({ path: path.join(SHOTS, "fatal.png") }).catch(() => {});
      console.log(`last page: ${open[open.length - 1].url()}`);
    }
    check("FATAL: run completed without throwing", false, String(e).slice(0, 400));
  } finally {
    await browser.close();
  }

  const failed = results.filter((r) => !r.passed).length;
  console.log(`\n${"=".repeat(60)}\nTOTAL ${results.length}  PASSED ${results.length - failed}  FAILED ${failed}`);
  process.exit(failed ? 1 : 0);
}

main();
