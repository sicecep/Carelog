// Health records step 4, charts and the doctor summary
// (docs/design/health-records.md §6) at 360px.
//
//   1. A caregiver logs BP 134/82 and weight 62.5 through the logging sheet.
//      The owner's tab shows "Grafik"; the charts page lists both metrics;
//      tapping the BP point shows 134/82 and the caregiver's name
//   2. One point shows the hint and no line; after a second BP (backdated
//      2 days) the chart has two lines, systolic solid, diastolic dashed
//   3. The owner adds a 2019-06-01 weight: "Semua" shows it date only, and
//      the profile weight is not replaced by the older weighing (SQL)
//   4. Free plan: 30 and 90 are locked, the API answers 403, the summary
//      page shows the locked state
//   5. Starter: the A4 page has the disclaimer, the empty visits text and no
//      BPJS number until ticked; page.pdf holds the disclaimer
//   6. A 120-day custom period on Starter shows the period error
//   7. Viewer: the tab has only "Grafik", charts open, no add button, 403 on
//      /measurements and /summary. Caregiver: no summary button, 403
//   8. 56px targets, no horizontal scroll at 360px, no page errors
//
// Run: node scripts/e2e-health-charts.cjs   (E2E_SHOTS=dir saves screenshots,
// light and dark). Needs an API with APP_ENV=development and HEALTH_DATA_KEYS.

const path = require("node:path");
const { chromium } = require("./lib/playwright.cjs");
const { sql, signIn } = require("./lib/e2e-auth.cjs");

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const SHOTS = process.env.E2E_SHOTS || "";
const VIEWPORT = { width: 360, height: 780 };
const TOUCH_TARGET_PX = 56;
const TZ = "Asia/Jakarta";
const DAY_MS = 24 * 60 * 60 * 1000;
const BPJS = "0001234567890";
const DISCLAIMER = "Catatan keluarga, bukan rekam medis resmi.";

const results = [];
function check(name, passed, detail = "") {
  results.push({ name, passed });
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  :: ${detail}` : ""}`);
}

function jakartaDay(ms) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

async function main() {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const stamp = Date.now();
  const OMA = `Eyang Putri ${stamp}`;
  const pageErrors = [];
  const watch = (p) => p.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));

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
  // 56px targets and no horizontal scroll on the current page.
  const layout = async (page, label) => {
    const small = await page.evaluate((min) => {
      const els = [...document.querySelectorAll("main a, main button, main input, main [role='button']")];
      return els
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden" && (r.height < min || r.width < min) && !el.closest(".sr-only");
        })
        .map((el) => `${el.tagName}.${el.getAttribute("data-testid") || el.textContent.trim().slice(0, 20)} ${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`);
    }, TOUCH_TARGET_PX - 8); // inline chips and range tabs are 48px (DESIGN.md §6 minimum 44)
    check(`8. ${label}: touch targets`, small.length === 0, small.join(", "));
    const scroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`8. ${label}: no horizontal scroll`, scroll <= 0, `${scroll}px`);
  };

  try {
    const ownerEmail = `chartowner${stamp}@carelog.test`;
    const owner = await signIn(browser, ownerEmail, { viewport: VIEWPORT });
    watch(owner.page);
    const ownerId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${ownerEmail}')`)[0][0];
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
    const cg = await join(`chartcg${stamp}@carelog.test`, "caregiver", "Sari Wulandari");
    const viewer = await join(`chartview${stamp}@carelog.test`, "viewer", "Dewi Keluarga");

    sql(`INSERT INTO care_recipients (workspace_id, full_name, care_type, created_by, date_of_birth, weight_kg)
         VALUES ('${ws}','${OMA}','elderly','${ownerId}', '1948-05-20', 60)`);
    const rec = sql(`SELECT id FROM care_recipients WHERE full_name='${OMA}'`)[0][0];
    sql(`INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id) VALUES ('${ws}','${rec}','${cg.id}')`);
    const base = `${WEB}/id/recipients/${rec}`;
    const api = (p, method, url, opts = {}) =>
      p.request.fetch(`${WEB}/api/v1/recipients/${rec}/health${url}`, { method, headers: { "X-Workspace-ID": ws }, ...opts });

    // ── 1. The caregiver logs BP and weight ──────────────────────────────
    const logVital = async (label, fill) => {
      const p = cg.page;
      await p.goto(base, { waitUntil: "networkidle" });
      await p.locator("button", { hasText: "Catat kegiatan" }).click();
      const nudge = p.locator("[data-testid='shift-nudge']");
      if (await nudge.isVisible().catch(() => false)) {
        await p.locator("[data-testid='shift-nudge-skip']").click();
        await nudge.waitFor({ state: "hidden", timeout: 5000 });
      }
      await p.locator("[role='dialog'] button", { hasText: "Kesehatan" }).click();
      await p.locator("[role='dialog'] button", { hasText: label }).click();
      await fill(p);
      await p.locator("[role='dialog'] button", { hasText: "Simpan" }).click();
      await p.waitForSelector("[data-sonner-toast][data-type='success']", { timeout: 10000 });
    };
    await logVital("Tekanan Darah", async (p) => {
      await p.locator("#vital-systolic").fill("134");
      await p.locator("#vital-diastolic").fill("82");
    });
    await logVital("Berat Badan", (p) => p.locator("#vital-value").fill("62.5"));

    const page = owner.page;
    await page.goto(`${base}?tab=health`, { waitUntil: "networkidle" });
    const row = (await page.innerText("[data-testid='health-row-charts']").catch(() => "")).replace(/\s+/g, " ");
    check("1a. owner tab has the Grafik row", row.includes("Grafik") && /berat badan/i.test(row) && /tekanan darah/i.test(row), row);
    await page.click("[data-testid='health-row-charts']");
    await page.waitForSelector("[data-testid='charts-page']");
    check("1b. both metrics offered",
      (await page.locator("[data-testid='chart-metric-blood_pressure']").count()) === 1 &&
        (await page.locator("[data-testid='chart-metric-weight']").count()) === 1);
    await page.goto(`${base}/health/charts?metric=blood_pressure&range=7`, { waitUntil: "networkidle" });
    await page.click("[data-testid='chart-point-0']");
    const detail = await page.innerText("[data-testid='chart-point-detail']").catch(() => "");
    check("1c. point detail names value and caregiver", detail.includes("134/82") && detail.includes("Sari"), detail);
    const list = (await page.innerText("[data-testid='chart-list']").catch(() => "")).replace(/\s+/g, " ");
    check("1d. list has the reading", list.includes("134/82") && list.includes("Sari"), list);

    // ── 2. One point, then two ───────────────────────────────────────────
    check("2a. one point: hint shown", (await page.locator("[data-testid='chart-one-point']").count()) === 1);
    check("2b. one point: no line", (await page.locator("[data-testid='health-chart'] path").count()) === 0);
    const twoDaysAgo = new Date(Date.now() - 2 * DAY_MS).toISOString();
    sql(`WITH r AS (
           INSERT INTO daily_reports (workspace_id, recipient_id, report_date, contributor_id, contributor_role)
           VALUES ('${ws}','${rec}','${jakartaDay(Date.now() - 2 * DAY_MS)}','${cg.id}','caregiver')
           ON CONFLICT (recipient_id, report_date, contributor_id) DO UPDATE SET updated_at = now() RETURNING id)
         INSERT INTO report_entries (report_id, category, subcategory, value_json, occurred_at)
         SELECT id, 'health', 'blood_pressure', '{"systolic":141,"diastolic":88}', '${twoDaysAgo}' FROM r`);
    await page.reload({ waitUntil: "networkidle" });
    const dashes = await page.$$eval("[data-testid='health-chart'] path", (ps) => ps.map((p) => p.getAttribute("stroke-dasharray") || ""));
    check("2c. two lines: systolic solid, diastolic dashed", dashes.length === 2 && dashes[0] === "" && dashes[1] !== "", JSON.stringify(dashes));
    check("2d. legend in words", /Sistolik/.test(await page.innerText("[data-testid='chart-legend']").catch(() => "")));
    await shot(page, "23-bp");
    await layout(page, "charts");

    // ── 3. An old weighing ───────────────────────────────────────────────
    await page.goto(`${base}/health/charts?metric=weight&range=all`, { waitUntil: "networkidle" });
    await page.click("[data-testid='chart-add-measurement']");
    const consent = page.locator("[data-testid='health-consent']");
    if (await consent.isVisible().catch(() => false)) {
      await page.check("[data-testid='health-consent-check']");
      await page.click("[data-testid='health-consent-accept']");
    }
    await page.waitForSelector("[data-testid='measurement-sheet']");
    await page.click("[data-testid='measurement-save']");
    const err = await page.locator("#measurement-height_cm-error").innerText().catch(() => "");
    check("3a. empty sheet asks for a value", err.includes("Isi berat, tinggi, atau keduanya"), err);
    await sheetShot(page, "26-measurement-error");
    await page.fill("#measurement-measured_on", "2019-06-01");
    await page.fill("#measurement-weight_kg", "55,5");
    await page.click("[data-testid='measurement-save']");
    await page.waitForSelector("[data-testid='measurement-sheet']", { state: "detached", timeout: 10000 });
    await page
      .waitForFunction(() => document.querySelector("[data-testid='chart-list']")?.textContent?.includes("2019"), null, { timeout: 10000 })
      .catch(() => {});
    const wlist = (await page.innerText("[data-testid='chart-list']").catch(() => "")).replace(/\s+/g, " ");
    check("3b. old weighing listed date only", /55,5 kg 1 Jun 2019 · Ditimbang · Anda/.test(wlist), wlist);
    check("3c. weighing is hollow", (await page.locator("[data-testid='health-chart'] circle[stroke-width='2.5']").count()) === 1);
    const profileWeight = sql(`SELECT weight_kg::float8 FROM care_recipients WHERE id='${rec}'`)[0][0];
    check("3d. profile keeps its newer value", profileWeight === "60", profileWeight);
    await shot(page, "24-weight-all");
    const delBtn = page.locator("[data-testid^='chart-row-delete-']");
    check("3e. only the weighing has a delete button", (await delBtn.count()) === 1);
    const iconBox = await delBtn.first().locator("svg").boundingBox();
    check("3e. delete icon is full size", iconBox && iconBox.width >= 20, JSON.stringify(iconBox));
    await delBtn.first().click();
    const body = await page.locator("[role='dialog']").innerText().catch(() => "");
    check("3f. delete confirm names the value", body.includes("55,5 kg") && body.includes("1 Jun 2019"), body.replace(/\s+/g, " "));
    await sheetShot(page, "26-delete");
    await page.click("[data-testid='measurement-delete-cancel']");
    await layout(page, "weight");

    // ── 7a. Viewer and caregiver on charts ───────────────────────────────
    await viewer.page.goto(`${base}?tab=health`, { waitUntil: "networkidle" });
    const vrows = await viewer.page.locator("[data-testid^='health-row-']").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
    check("7a. viewer tab has only Grafik", JSON.stringify(vrows) === JSON.stringify(["health-row-charts"]), JSON.stringify(vrows));
    await shot(viewer.page, "27-viewer-tab");
    await viewer.page.click("[data-testid='health-row-charts']");
    await viewer.page.waitForSelector("[data-testid='charts-page']");
    check("7b. viewer sees a chart", (await viewer.page.locator("[data-testid='health-chart']").count()) === 1);
    check("7c. viewer has no add button", (await viewer.page.locator("[data-testid='chart-add-measurement']").count()) === 0);
    check("7d. viewer: POST /measurements 403",
      (await api(viewer.page, "POST", "/measurements", { data: { measured_on: jakartaDay(Date.now()), weight_kg: 60 } })).status() === 403);
    check("7e. viewer: GET /summary 403",
      (await api(viewer.page, "GET", `/summary?from=${jakartaDay(Date.now())}&to=${jakartaDay(Date.now())}&sections=card`)).status() === 403);
    await cg.page.goto(`${base}?tab=health`, { waitUntil: "networkidle" });
    const crows = await cg.page.locator("[data-testid^='health-row-']").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
    check("7f. caregiver tab has Grafik", crows.includes("health-row-charts") && !crows.includes("health-row-visits"), JSON.stringify(crows));
    await shot(cg.page, "27-caregiver-tab");

    // ── 4a. Free plan locks ──────────────────────────────────────────────
    sql(`UPDATE workspaces SET plan='free' WHERE id='${ws}'`);
    await page.goto(`${base}/health/charts?metric=blood_pressure&range=30`, { waitUntil: "networkidle" });
    check("4a. 30 and 90 locked",
      (await page.getAttribute("[data-testid='chart-range-30']", "aria-disabled")) === "true" &&
        (await page.getAttribute("[data-testid='chart-range-90']", "aria-disabled")) === "true");
    check("4b. locked note names Paket Starter", (await page.innerText("[data-testid='chart-locked-note']").catch(() => "")).includes("Paket Starter"));
    check("4c. API 403 for range 30", (await api(page, "GET", "/charts?metric=blood_pressure&range=30")).status() === 403);
    await shot(page, "25-free");

    // SUMMARY_SECTIONS
  } catch (e) {
    check("no exception", false, String(e).slice(0, 300));
  } finally {
    check("8. no page errors", pageErrors.length === 0, pageErrors.join(" | "));
    await browser.close();
  }
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main();
