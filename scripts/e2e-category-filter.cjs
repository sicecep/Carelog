// Linimasa category filter (?category=) + owner Hari Ini tiles end-to-end.
//
// hari-ini-pengelola.md §1.6: a summary tile opens the recipient Linimasa
// filtered to that category. The filter is a URL param (like ?contributor=)
// so back/reload/shared links keep it, and a chip clears it.
//
//   1. Owner tile links carry ?date=<today>&category=<id>
//   2. Tapping a tile lands on the filtered Linimasa (URL + rendered)
//   3. Other categories' entries are hidden; the clear chip is shown
//   4. Reload keeps the filter
//   5. The clear chip drops ?category= but keeps ?date=
//   6. A category with no entries shows the category empty state
//   7. An unknown ?category= falls back to every entry, no chip
//   8. The date arrows keep ?category= when the day changes
//
// Run: node scripts/e2e-category-filter.cjs
// E2E_SHOTS=<dir> also saves 360px screenshots there.

const path = require("path");
const { chromium } = require("./lib/playwright.cjs");
const { sql, signIn } = require("./lib/e2e-auth.cjs");

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const SHOTS = process.env.E2E_SHOTS;
const VIEWPORT = { width: 360, height: 800 };
const results = [];
function check(name, passed, detail = "") {
  results.push({ name, passed });
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  :: ${detail}` : ""}`);
}

function jakartaDay(offsetDays = 0) {
  const now = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

async function shot(page, name) {
  if (!SHOTS) return;
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}

async function main() {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const stamp = Date.now();
  const OWNER = `catfilter${stamp}@carelog.test`;
  const TODAY = jakartaDay(0);
  const YESTERDAY = jakartaDay(-1);
  const pageErrors = [];

  try {
    const { page } = await signIn(browser, OWNER, { viewport: VIEWPORT });
    page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));

    const ws = sql(
      `SELECT w.id FROM workspaces w
       JOIN workspace_members m ON m.workspace_id=w.id
       JOIN users u ON u.id=m.user_id
       WHERE LOWER(u.email)=LOWER('${OWNER}')`,
    )[0][0];
    const ownerId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${OWNER}')`)[0][0];
    sql(`UPDATE users SET full_name='Ibu Rina' WHERE id='${ownerId}'`);

    const child = `Anak Kategori ${stamp}`;
    sql(
      `INSERT INTO care_recipients (workspace_id, full_name, display_name, care_type, enabled_modules, created_by, is_active, created_at)
       VALUES ('${ws}','${child}','Bima','child','["meal","sleep","mood","note"]'::jsonb,'${ownerId}',true,now())`,
    );
    const rec = sql(`SELECT id FROM care_recipients WHERE full_name='${child}'`)[0][0];

    const reportFor = (day) => {
      sql(
        `INSERT INTO daily_reports (workspace_id, recipient_id, report_date, contributor_id, contributor_role, status)
         VALUES ('${ws}','${rec}','${day}','${ownerId}','owner','submitted')`,
      );
      return sql(
        `SELECT id FROM daily_reports WHERE recipient_id='${rec}' AND report_date='${day}'`,
      )[0][0];
    };
    const rid = reportFor(TODAY);
    const ridYesterday = reportFor(YESTERDAY);
    const MEAL_A = `Bubur ayam ${stamp}`;
    const MEAL_B = `Pisang kukus ${stamp}`;
    const SLEEP = `Tidur siang ${stamp}`;
    const NOTE = `Catatan sore ${stamp}`;
    const entry = (category, text, utcTime, report = rid, day = TODAY) =>
      sql(
        `INSERT INTO report_entries (report_id, category, value_text, photo_urls, occurred_at)
         VALUES ('${report}','${category}','${text}','{}','${day}T${utcTime}Z')`,
      );
    const MEAL_Y = `Nasi tim ${stamp}`;
    const SLEEP_Y = `Tidur malam ${stamp}`;
    entry("meal", MEAL_Y, "01:00:00", ridYesterday, YESTERDAY);
    entry("sleep", SLEEP_Y, "06:00:00", ridYesterday, YESTERDAY);
    entry("meal", MEAL_A, "00:30:00");
    entry("sleep", SLEEP, "05:00:00");
    entry("meal", MEAL_B, "07:15:00");
    entry("note", NOTE, "08:00:00");

    const recipientPath = `/id/recipients/${rec}`;
    const clearChip = page.locator("[data-testid='category-filter-clear']");

    // ── 1. Tile links carry the category ─────────────────────────────────
    await page.goto(`${WEB}/id/dashboard?r=${rec}`, { waitUntil: "networkidle" });
    const mealTile = page.locator("[data-testid='owner-tile-meal']");
    const href = await mealTile.getAttribute("href");
    check("1. meal tile links to the filtered Linimasa",
      href === `${recipientPath}?date=${TODAY}&category=meal`, href);
    await shot(page, "1-owner-hari-ini");

    // ── 2–3. Tap a tile → filtered Linimasa ───────────────────────────────
    await mealTile.click();
    await page.waitForURL(/category=meal/);
    await page.locator("[data-testid='date-nav']").waitFor();
    await page.waitForLoadState("networkidle");
    let body = await page.innerText("body");
    check("2a. URL carries ?category=meal", page.url().includes("category=meal"));
    check("2b. both meal entries visible", body.includes(MEAL_A) && body.includes(MEAL_B), body.replace(/\s+/g, " ").slice(0, 600));
    check("3a. sleep and note entries hidden", !body.includes(SLEEP) && !body.includes(NOTE));
    check("3b. clear chip shown", (await clearChip.count()) === 1);
    const chipBox = await clearChip.boundingBox();
    check("3c. clear chip is a 56px target", chipBox && chipBox.height >= 56, JSON.stringify(chipBox));
    await shot(page, "2-linimasa-filtered-meal");

    // ── 4. Reload keeps the filter ────────────────────────────────────────
    await page.reload({ waitUntil: "networkidle" });
    body = await page.innerText("body");
    check("4. reload keeps the filter", !body.includes(SLEEP) && (await clearChip.count()) === 1);

    // ── 5. Clear chip drops ?category=, keeps ?date= ──────────────────────
    await clearChip.click();
    await page.waitForURL((u) => !u.searchParams.has("category"));
    await page.locator("[data-testid='date-nav']").waitFor();
    await page.waitForLoadState("networkidle");
    const cleared = new URL(page.url());
    check("5a. clear keeps ?date=", cleared.searchParams.get("date") === TODAY, page.url());
    body = await page.innerText("body");
    check("5b. every entry visible again",
      [MEAL_A, MEAL_B, SLEEP, NOTE].every((m) => body.includes(m)));
    check("5c. no chip once cleared", (await clearChip.count()) === 0);

    // ── 6. Empty category ─────────────────────────────────────────────────
    await page.goto(`${WEB}${recipientPath}?date=${TODAY}&category=mood`, { waitUntil: "networkidle" });
    const empty = page.locator("[data-testid='timeline-empty']");
    check("6. empty category shows the category empty state",
      (await empty.innerText()).includes("Suasana hati"), await empty.innerText());
    await shot(page, "3-linimasa-filtered-empty");

    // ── 7. Unknown category falls back ────────────────────────────────────
    await page.goto(`${WEB}${recipientPath}?date=${TODAY}&category=bogus`, { waitUntil: "networkidle" });
    body = await page.innerText("body");
    check("7. unknown category shows every entry, no chip",
      body.includes(SLEEP) && body.includes(MEAL_A) && (await clearChip.count()) === 0);

    // ── 8. Date arrows keep the category ──────────────────────────────────
    await page.goto(`${WEB}${recipientPath}?date=${TODAY}&category=meal`, { waitUntil: "networkidle" });
    const prevHref = await page.locator("[data-testid='date-prev']").getAttribute("href");
    check("8a. prev arrow keeps ?category=",
      prevHref === `${recipientPath}?date=${YESTERDAY}&category=meal`, prevHref);
    await page.locator("[data-testid='date-prev']").click();
    await page.waitForURL((u) => u.searchParams.get("date") === YESTERDAY);
    await page.locator("[data-testid='date-nav']").waitFor();
    await page.waitForLoadState("networkidle");
    body = await page.innerText("body");
    check("8b. yesterday shows only its meal",
      body.includes(MEAL_Y) && !body.includes(SLEEP_Y) && (await clearChip.count()) === 1);
    const nextHref = await page.locator("[data-testid='date-next']").getAttribute("href");
    check("8c. next arrow keeps ?category=",
      nextHref === `${recipientPath}?date=${TODAY}&category=meal`, nextHref);
    const todayHref = await page.locator("[data-testid='date-today']").getAttribute("href");
    check("8d. 'Hari ini' keeps ?category=",
      todayHref === `${recipientPath}?date=${TODAY}&category=meal`, todayHref);

    check("no page errors", pageErrors.length === 0, pageErrors.join(" | "));
  } finally {
    await browser.close();
  }

  const failed = results.filter((r) => !r.passed).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
