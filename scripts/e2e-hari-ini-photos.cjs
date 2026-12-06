// Recipient photos on Hari Ini (docs/design/hari-ini-pengelola.md §1,
// docs/design/hari-ini-pengasuh.md) at 360px.
//
//   1. Owner: the recipient card shows the photo as a 72px circle; a
//      recipient without one keeps the initial
//   2. Owner "Lainnya" sheet: 48px photo per row where set, initial otherwise
//   3. Caregiver: the recipient card shows the photo as a 64px square;
//      without one, the initial
//   4. No horizontal scroll, no page errors
//
// Needs the API on the dev uploader (IMAGEKIT_* unset): photo URLs are
// under https://images.dev.carelog.test, served here by a route stub.
//
// Run: node scripts/e2e-hari-ini-photos.cjs   (E2E_SHOTS=dir saves screenshots)

const path = require("node:path");
const { chromium } = require("./lib/playwright.cjs");
const { sql, signIn } = require("./lib/e2e-auth.cjs");

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const SHOTS = process.env.E2E_SHOTS || "";
const VIEWPORT = { width: 360, height: 780 };
const DEV_PHOTO_HOST = "https://images.dev.carelog.test";
const OWNER_CARD_PX = 72;
const PICKER_ROW_PX = 48;
const CAREGIVER_CARD_PX = 64;
// A 2×2 PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==",
  "base64"
);
const results = [];
function check(name, passed, detail = "") {
  results.push({ name, passed });
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  :: ${detail}` : ""}`);
}

// photoOf describes the recipient photo inside `scope`: its src, rendered
// size, border radius and whether the image actually loaded.
async function photoOf(scope) {
  const img = scope.locator("img[data-testid='recipient-photo']");
  if ((await img.count()) === 0) return null;
  return img.first().evaluate((el) => ({
    src: el.getAttribute("src"),
    w: Math.round(el.getBoundingClientRect().width),
    h: Math.round(el.getBoundingClientRect().height),
    radius: getComputedStyle(el).borderTopLeftRadius,
    fit: getComputedStyle(el).objectFit,
    loaded: el.complete && el.naturalWidth > 0,
  }));
}

async function main() {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const stamp = Date.now();
  const pageErrors = [];
  const prepare = async (p) => {
    p.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
    await p.route(`${DEV_PHOTO_HOST}/**`, (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
  };
  const shot = async (p, name) => {
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  };

  try {
    const ownerEmail = `hiphowner${stamp}@carelog.test`;
    const owner = await signIn(browser, ownerEmail, { viewport: VIEWPORT });
    await prepare(owner.page);
    const ownerId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${ownerEmail}')`)[0][0];
    const ws = sql(`SELECT workspace_id FROM workspace_members WHERE user_id='${ownerId}'`)[0][0];
    sql(`UPDATE workspaces SET plan='starter' WHERE id='${ws}'`);
    const add = (name, photo) =>
      sql(`INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by, photo_url)
           VALUES ('${ws}','${name}','child','["meal"]'::jsonb,'${ownerId}', ${photo ? `'${photo}'` : "NULL"}) RETURNING id`)[0][0];
    const photo = (n) => `${DEV_PHOTO_HOST}/carelog/${ws}/e2e-${stamp}-${n}.png`;
    const budi = add(`Budi ${stamp}`, photo("budi"));
    const siti = add(`Siti ${stamp}`, null);
    const andi = add(`Andi ${stamp}`, photo("andi"));
    add(`Dewi ${stamp}`, null);

    // ── 1. Owner card ────────────────────────────────────────────────────
    const page = owner.page;
    await page.goto(`${WEB}/id/dashboard?r=${budi}`, { waitUntil: "networkidle" });
    const card = page.locator("[data-testid='owner-recipient-card']");
    const p1 = await photoOf(card);
    check("1a. owner card shows the photo, 72px circle",
      !!p1 && p1.src === photo("budi") && p1.loaded && p1.fit === "cover" &&
        p1.w === OWNER_CARD_PX && p1.h === OWNER_CARD_PX && p1.radius !== "0px",
      JSON.stringify(p1));
    await shot(page, "1-owner-photo");
    await page.goto(`${WEB}/id/dashboard?r=${siti}`, { waitUntil: "networkidle" });
    check("1b. no photo → initial",
      !(await photoOf(card)) && (await card.locator("span[aria-hidden='true']").first().innerText()).trim() === "S");
    await shot(page, "2-owner-initial");

    // ── 2. Lainnya sheet ─────────────────────────────────────────────────
    await page.locator("[data-testid='owner-recipient-more']").click();
    const sheet = page.locator("[role='dialog']");
    await sheet.waitFor();
    const row = (name) => sheet.locator("li").filter({ hasText: name });
    const pb = await photoOf(row(`Budi ${stamp}`));
    const pa = await photoOf(row(`Andi ${stamp}`));
    check("2a. picker rows show photos, 48px",
      !!pb && !!pa && pb.src === photo("budi") && pa.src === photo("andi") && pb.loaded &&
        pb.w === PICKER_ROW_PX && pb.h === PICKER_ROW_PX,
      JSON.stringify([pb, pa]));
    check("2b. picker row without photo keeps the initial", !(await photoOf(row(`Siti ${stamp}`))));
    await shot(page, "3-owner-picker");
    await page.keyboard.press("Escape");

    // ── 3. Caregiver card ────────────────────────────────────────────────
    const cgEmail = `hiphcg${stamp}@carelog.test`;
    const cg = await signIn(browser, cgEmail, { viewport: VIEWPORT });
    await prepare(cg.page);
    const cgId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${cgEmail}')`)[0][0];
    sql(`DELETE FROM workspace_members WHERE user_id='${cgId}'`);
    sql(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES ('${ws}','${cgId}','caregiver', now())`);
    for (const r of [budi, siti]) {
      sql(`INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id) VALUES ('${ws}','${r}','${cgId}')`);
    }
    const home = cg.page.locator("[data-testid='home-recipient-card']");
    await cg.page.goto(`${WEB}/id/dashboard?r=${budi}`, { waitUntil: "networkidle" });
    const p3 = await photoOf(home);
    check("3a. caregiver card shows the photo, 64px rounded square",
      !!p3 && p3.src === photo("budi") && p3.loaded && p3.w === CAREGIVER_CARD_PX && p3.h === CAREGIVER_CARD_PX,
      JSON.stringify(p3));
    await shot(cg.page, "4-caregiver-photo");
    await cg.page.goto(`${WEB}/id/dashboard?r=${siti}`, { waitUntil: "networkidle" });
    check("3b. caregiver card without photo → initial",
      (await home.count()) === 1 && !(await photoOf(home)) &&
        (await home.locator("span[aria-hidden='true']").first().innerText()).trim() === "S");
    await shot(cg.page, "5-caregiver-initial");

    // ── 4. Width, errors ─────────────────────────────────────────────────
    for (const [who, p] of [["owner", page], ["caregiver", cg.page]]) {
      const width = await p.evaluate(() => document.documentElement.scrollWidth);
      check(`4a. ${who}: no horizontal scroll at 360px`, width <= VIEWPORT.width, `${width}px`);
    }
    check("4b. no page errors", pageErrors.length === 0, pageErrors.join(" | "));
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
