// SummarySheet brand v2 states (docs/design/summary-sheet.md §1, §3) at
// 360px. The submit, the API rules and the timeline result are in
// e2e-day-summary.cjs; this covers the sheet's other states.
//
//   1. Opens from Hari Ini; header names the recipient and the day; "Kategori
//      lain" is collapsed and expands to "Terjadi" chips
//   2. ＋ stays beside its chip; "Simpan {n} catatan" counts repeats
//   3. Close with ticks → "Buang ringkasan?" (Lanjutkan keeps the ticks)
//   4. A failed save keeps the ticks and offers "Coba simpan lagi · n catatan"
//   5. Everything logged → "Semua kegiatan hari ini sudah tercatat."
//   6. 56px targets, no horizontal scroll, no page errors
//
// Run: node scripts/e2e-summary-sheet.cjs   (E2E_SHOTS=dir saves screenshots)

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
  const CHILD = `Budi ${stamp}`;
  const pageErrors = [];

  try {
    const owner = await signIn(browser, `ssowner${stamp}@carelog.test`, { viewport: VIEWPORT });
    const ownerId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('ssowner${stamp}@carelog.test')`)[0][0];
    const ws = sql(`SELECT workspace_id FROM workspace_members WHERE user_id='${ownerId}'`)[0][0];
    const cg = await signIn(browser, `sscg${stamp}@carelog.test`, { viewport: VIEWPORT });
    cg.page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
    const cgId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('sscg${stamp}@carelog.test')`)[0][0];
    sql(`DELETE FROM workspace_members WHERE user_id='${cgId}'`);
    sql(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES ('${ws}','${cgId}','caregiver', now())`);
    sql(`INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by)
         VALUES ('${ws}','${CHILD}','child','["meal","diaper","sleep","learning","therapy","note"]'::jsonb,'${ownerId}')`);
    const rec = sql(`SELECT id FROM care_recipients WHERE full_name='${CHILD}'`)[0][0];
    sql(`INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id) VALUES ('${ws}','${rec}','${cgId}')`);

    const page = cg.page;
    const dialog = page.locator("[role='dialog']");
    const save = page.locator("[data-testid='summary-save']");
    const shot = async (name) => {
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
    };
    const openFromHome = async () => {
      await page.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
      await page.locator("[data-testid='home-day-summary']").click();
      await page.locator("[data-testid='summary-sheet']").waitFor();
      await page.waitForTimeout(600); // the day's entries load
    };

    // Log breakfast and a nap first: they must come up greyed.
    await page.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    for (const body of [{ category: "meal", subcategory: "breakfast" }, { category: "sleep", subcategory: "afternoon_nap" }]) {
      await page.evaluate(
        async ({ rec, ws, body }) =>
          fetch(`/api/v1/recipients/${rec}/entries`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Workspace-ID": ws },
            credentials: "include",
            body: JSON.stringify(body),
          }),
        { rec, ws, body }
      );
    }

    // ── 1. Opens from Hari Ini ───────────────────────────────────────────
    await openFromHome();
    const head = await dialog.innerText();
    check("1a. header names recipient and day", /Ringkasan (hari ini|kemarin)/.test(head) && head.includes(CHILD));
    check("1b. logged breakfast is greyed", (await page.locator("[data-testid='summary-chip-meal:breakfast']").isDisabled()) === true);
    check("1c. other categories collapsed", (await page.locator("#summary-other").count()) === 0);
    await page.locator("[data-testid='summary-other-toggle']").click();
    check("1d. Terjadi chips for learning/therapy",
      (await page.locator("[data-testid='summary-chip-learning:']").innerText()).includes("Terjadi") &&
        (await page.locator("[data-testid='summary-chip-therapy:']").count()) === 1);
    await page.locator("[data-testid='summary-other-toggle']").click();

    // ── 2. Ticks and repeats ─────────────────────────────────────────────
    await page.locator("[data-testid='summary-chip-meal:lunch']").click();
    await page.locator("[data-testid='summary-chip-meal:snack']").click();
    await page.locator("[data-testid='summary-plus-meal:snack']").click();
    await page.locator("[data-testid='summary-chip-diaper:wet']").click();
    const chipBox = await page.locator("[data-testid='summary-chip-meal:snack']").boundingBox();
    const plusBox = await page.locator("[data-testid='summary-plus-meal:snack']").boundingBox();
    check("2a. ＋ sits on the chip's row", !!chipBox && !!plusBox && Math.abs(chipBox.y - plusBox.y) < 4,
      `chip y=${chipBox?.y} plus y=${plusBox?.y}`);
    check("2b. footer counts repeats", (await save.innerText()).includes("Simpan 4 catatan"));
    await shot("1-ticked");

    // ── 3. Discard step ──────────────────────────────────────────────────
    await page.keyboard.press("Escape");
    check("3a. Buang ringkasan? with the count",
      (await dialog.innerText()).includes("Buang ringkasan?") && (await dialog.innerText()).includes("4 kegiatan"));
    await shot("3-discard");
    await page.locator("[data-testid='summary-discard-keep']").click();
    check("3b. Lanjutkan keeps the ticks", (await save.innerText()).includes("Simpan 4 catatan"));

    // ── 4. Failed save ───────────────────────────────────────────────────
    await page.route("**/api/v1/recipients/*/summary", (route) => route.abort(), { times: 1 });
    await save.click();
    await page.locator("[role='dialog'] [role='alert']").waitFor({ timeout: 10000 });
    check("4a. failure banner", (await dialog.innerText()).includes("Ringkasan belum tersimpan"));
    check("4b. retry keeps the count", (await save.innerText()).includes("Coba simpan lagi · 4 catatan"));
    await shot("4-failed");
    await page.keyboard.press("Escape");
    await page.locator("[data-testid='summary-discard-confirm']").click();

    // ── 5. Everything logged ─────────────────────────────────────────────
    await openFromHome();
    await shot("2-nothing-ticked");
    check("5a. nothing ticked explains the disabled save",
      (await save.isDisabled()) && (await dialog.innerText()).includes("Centang minimal satu kegiatan"));
    await page.locator("[data-testid='summary-other-toggle']").click(); // the "Terjadi" chips too
    const free = await page.locator("[data-testid^='summary-chip-']:not([disabled])").evaluateAll((els) =>
      els.map((e) => e.getAttribute("data-testid").replace("summary-chip-", ""))
    );
    await page.keyboard.press("Escape");
    const items = free.map((k) => {
      const [category, subcategory] = k.split(":");
      return { category, subcategory: subcategory || undefined, count: 1 };
    });
    const day = sql(`SELECT ((now() AT TIME ZONE 'Asia/Jakarta') - interval '4 hours')::date::text`)[0][0];
    const res = await page.evaluate(
      async ({ rec, ws, items, day }) => {
        const r = await fetch(`/api/v1/recipients/${rec}/summary`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Workspace-ID": ws },
          credentials: "include",
          body: JSON.stringify({ items, day }),
        });
        return r.status;
      },
      { rec, ws, items, day }
    );
    check("5b. seeded every free item", res === 201, String(res));
    await openFromHome();
    check("5c. all-logged hint", (await dialog.innerText()).includes("Semua kegiatan hari ini sudah tercatat."));
    await shot("5-all-logged");
    await page.keyboard.press("Escape");
    await page.goto(`${WEB}/id/recipients/${rec}?date=${day}`, { waitUntil: "networkidle" });
    check("5d. Linimasa shows the summary group",
      (await page.locator("[data-testid='timeline-summary-group']").count()) >= 1);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "6-timeline.png"), fullPage: true });

    // ── 6. Targets, width, errors ────────────────────────────────────────
    const small = await dialog.locator("button").evaluateAll(
      (els, min) =>
        els
          .map((e) => ({ t: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 24), r: e.getBoundingClientRect() }))
          .filter((x) => x.r.width > 0 && x.r.height < min)
          .map((x) => `${x.t}:${Math.round(x.r.height)}`),
      TOUCH_TARGET_PX
    );
    check("6a. controls ≥56px tall", small.length === 0, small.join(", "));
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    check("6b. no horizontal scroll at 360px", width <= VIEWPORT.width, `${width}px`);
    check("6c. no page errors", pageErrors.length === 0, pageErrors.join(" | "));
    void owner;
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
