// Linimasa PDF export (docs/design/timeline-export.md) at 360px.
//
//   1. Starter owner: "Unduh PDF" opens the sheet with the last 7 days; the
//      download is a real file named linimasa-*.pdf that starts with %PDF-
//   2. A 40-day range shows "Paling banyak 31 hari per file." and sends no
//      request; the API answers 400 for it too
//   3. Caregiver: no button; the API answers 403
//   4. Free owner: the sheet shows the locked card and no download button;
//      the API answers upgrade_required
//   5. Touch targets, no horizontal scroll at 360px, no page errors
//
// Run: node scripts/e2e-timeline-export.cjs   (E2E_SHOTS=dir saves screenshots).
// Needs an API with APP_ENV=development.

const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("./lib/playwright.cjs");
const { sql, signIn } = require("./lib/e2e-auth.cjs");

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const SHOTS = process.env.E2E_SHOTS || "";
const VIEWPORT = { width: 360, height: 780 };
const MIN_TARGET_PX = 48;
const TZ = "Asia/Jakarta";
const DAY_MS = 24 * 60 * 60 * 1000;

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
  const today = jakartaDay(Date.now());
  const weekAgo = jakartaDay(Date.now() - 6 * DAY_MS);
  const pageErrors = [];
  const watch = (p) => p.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
  const shot = async (page, name) => {
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  };

  try {
    const ownerEmail = `exportowner${stamp}@carelog.test`;
    const owner = await signIn(browser, ownerEmail, { viewport: VIEWPORT });
    watch(owner.page);
    const ownerId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${ownerEmail}')`)[0][0];
    sql(`UPDATE users SET full_name='Rina Pemilik' WHERE id='${ownerId}'`);
    const ws = sql(`SELECT workspace_id FROM workspace_members WHERE user_id='${ownerId}'`)[0][0];
    sql(`UPDATE workspaces SET plan='starter', timezone='${TZ}' WHERE id='${ws}'`);

    const cgEmail = `exportcg${stamp}@carelog.test`;
    const cg = await signIn(browser, cgEmail, { viewport: VIEWPORT });
    watch(cg.page);
    const cgId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${cgEmail}')`)[0][0];
    sql(`UPDATE users SET full_name='Sari Wulandari' WHERE id='${cgId}'`);
    sql(`DELETE FROM workspace_members WHERE user_id='${cgId}'`);
    sql(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES ('${ws}','${cgId}','caregiver', now())`);

    sql(`INSERT INTO care_recipients (workspace_id, full_name, care_type, created_by) VALUES ('${ws}','${OMA}','elderly','${ownerId}')`);
    const rec = sql(`SELECT id FROM care_recipients WHERE full_name='${OMA}'`)[0][0];
    sql(`INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id) VALUES ('${ws}','${rec}','${cgId}')`);
    const report = sql(`INSERT INTO daily_reports (workspace_id, recipient_id, report_date, contributor_id, contributor_role)
         VALUES ('${ws}','${rec}','${today}','${cgId}','caregiver') RETURNING id`)[0][0];
    sql(`INSERT INTO report_entries (report_id, category, subcategory, value_text, occurred_at)
         VALUES ('${report}','meal','breakfast','Habis setengah', now())`);

    const base = `${WEB}/id/recipients/${rec}`;
    const exportURL = (from, to) => `${WEB}/api/v1/recipients/${rec}/timeline/export?from=${from}&to=${to}`;
    const exportRequests = [];
    owner.page.on("request", (r) => {
      if (r.url().includes("/timeline/export")) exportRequests.push(r.url());
    });

    // ── 1. Starter owner downloads ───────────────────────────────────────
    const page = owner.page;
    await page.goto(base, { waitUntil: "networkidle" });
    await shot(page, "1-linimasa");
    await page.click("[data-testid='timeline-export-trigger']");
    await page.waitForSelector("[data-testid='timeline-export-form']");
    check("1a. default range is the last 7 days",
      (await page.inputValue("[data-testid='timeline-export-from']")) === weekAgo &&
        (await page.inputValue("[data-testid='timeline-export-to']")) === today);
    await shot(page, "2-sheet");
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 15000 }),
      page.click("[data-testid='timeline-export-submit']"),
    ]);
    const name = download.suggestedFilename();
    check("1b. file is named linimasa-*.pdf", /^linimasa-eyang-putri-\d+-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.pdf$/.test(name), name);
    const file = await download.path();
    const head = fs.readFileSync(file).subarray(0, 5).toString();
    check("1c. the file is a PDF", head === "%PDF-", head);
    await page.waitForSelector("[data-testid='timeline-export-form']", { state: "detached" });
    check("1d. the sheet closes after the download", true);

    // ── 2. Too long ──────────────────────────────────────────────────────
    await page.click("[data-testid='timeline-export-trigger']");
    await page.fill("[data-testid='timeline-export-from']", jakartaDay(Date.now() - 39 * DAY_MS));
    const before = exportRequests.length;
    await page.click("[data-testid='timeline-export-submit']");
    const error = await page.innerText("#timeline-export-error").catch(() => "");
    check("2a. 40 days: says the limit", error.includes("Paling banyak 31 hari per file."), error);
    check("2b. 40 days: no request sent", exportRequests.length === before);
    await shot(page, "3-too-long");
    const tooLong = await page.request.get(exportURL(jakartaDay(Date.now() - 39 * DAY_MS), today), { headers: { "X-Workspace-ID": ws } });
    check("2c. API: 40 days is 400", tooLong.status() === 400, String(tooLong.status()));
    const small = await page.evaluate((min) =>
      [...document.querySelectorAll("[role='dialog'] button, [role='dialog'] input")]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && (r.height < min || r.width < min);
        })
        .map((el) => `${el.getAttribute("data-testid") || el.textContent.trim().slice(0, 20)} ${Math.round(el.getBoundingClientRect().height)}`),
    MIN_TARGET_PX);
    check("5a. sheet touch targets", small.length === 0, small.join(", "));
    await page.keyboard.press("Escape");

    const scroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check("5b. no horizontal scroll", scroll <= 0, `${scroll}px`);

    // ── 3. Caregiver ─────────────────────────────────────────────────────
    await cg.page.goto(base, { waitUntil: "networkidle" });
    check("3a. caregiver has no button", (await cg.page.locator("[data-testid='timeline-export-trigger']").count()) === 0);
    const cgRes = await cg.page.request.get(exportURL(weekAgo, today), { headers: { "X-Workspace-ID": ws } });
    check("3b. API: caregiver is 403", cgRes.status() === 403, String(cgRes.status()));

    // ── 4. Free ──────────────────────────────────────────────────────────
    sql(`UPDATE workspaces SET plan='free' WHERE id='${ws}'`);
    await page.goto(base, { waitUntil: "networkidle" });
    await page.click("[data-testid='timeline-export-trigger']");
    await page.waitForSelector("[data-testid='timeline-export-locked']");
    check("4a. Free: locked card", (await page.innerText("[data-testid='timeline-export-locked']")).includes("Unduh Linimasa ada di Paket Starter"));
    check("4b. Free: no download button", (await page.locator("[data-testid='timeline-export-submit']").count()) === 0);
    await shot(page, "4-free");
    const freeRes = await page.request.get(exportURL(today, today), { headers: { "X-Workspace-ID": ws } });
    const freeBody = await freeRes.json().catch(() => ({}));
    check("4c. API: Free is upgrade_required", freeBody?.error?.code === "upgrade_required", JSON.stringify(freeBody).slice(0, 120));
  } catch (e) {
    check("no exception", false, String(e).slice(0, 300));
  } finally {
    check("5c. no page errors", pageErrors.length === 0, pageErrors.join(" | "));
    await browser.close();
  }
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main();
