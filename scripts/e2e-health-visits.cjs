// Health records step 3, doctor visits and health photos
// (docs/design/health-records.md §5) at 360px.
//
//   1. Owner adds "Kontrol pascastroke" (dr. Ratna, next check-up in 4 days,
//      2 photos); the list shows 2 thumbnails, the tab row the next check-up
//   2. Database: the reason is encrypted; health_files keeps a path, no URL
//   3. A visit with 10 photos has no add button; an 11th upload is 409
//   4. The viewer deletes a photo: one outbox row, 1 thumbnail left
//   5. Vaccine photo: the owner adds one; the caregiver sees it read-only and
//      gets 403 uploading through the API
//   6. Expired link: the first image answers 401, the page refreshes once and
//      shows the photo
//   7. The bell shows the check-up reminder and links to the visits page
//   8. Deleting the visit queues its remaining photos in the outbox
//   9. Access: visits are owner-only (caregiver sent back, 403s for both)
//  10. 56px targets, no horizontal scroll at 360px, no page errors
//
// Images under https://images.dev.carelog.test are served by page.route with
// a 1x1 PNG. The reminder row is inserted through SQL as the sweep would
// write it; the sweep's timing is covered by the Go tests.
//
// Run: node scripts/e2e-health-visits.cjs   (E2E_SHOTS=dir saves screenshots,
// light and dark). Needs an API with APP_ENV=development (dev private store)
// and HEALTH_DATA_KEYS set.

const path = require("node:path");
const { chromium } = require("./lib/playwright.cjs");
const { sql, signIn } = require("./lib/e2e-auth.cjs");

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const SHOTS = process.env.E2E_SHOTS || "";
const VIEWPORT = { width: 360, height: 780 };
const TOUCH_TARGET_PX = 56;
const TZ = "Asia/Jakarta";
const DAY_MS = 24 * 60 * 60 * 1000;
const VISIT_PHOTO_LIMIT = 10;
// Signed URLs carry their expiry in whole seconds; holding the 401 past one
// second makes the refreshed URL differ, as it does after a real expiry.
const EXPIRED_DELAY_MS = 1100;
const IMAGE_HOST = "https://images.dev.carelog.test/**";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==",
  "base64"
);
const photoFile = (i) => ({ name: `resep-${i}.png`, mimeType: "image/png", buffer: PNG });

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
  const REASON = "Kontrol pascastroke";
  const pageErrors = [];
  const watch = (p) => p.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
  // Every session serves private images; a handler added later wins.
  const serveImages = (p) => p.route(IMAGE_HOST, (r) => r.fulfill({ status: 200, contentType: "image/png", body: PNG }));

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

  const today = jakartaDay(Date.now());
  const nextVisit = jakartaDay(Date.now() + 4 * DAY_MS);

  try {
    const ownerEmail = `visitowner${stamp}@carelog.test`;
    const owner = await signIn(browser, ownerEmail, { viewport: VIEWPORT });
    watch(owner.page);
    await serveImages(owner.page);
    const ownerId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${ownerEmail}')`)[0][0];
    sql(`UPDATE users SET full_name='Rina Pemilik' WHERE id='${ownerId}'`);
    const ws = sql(`SELECT workspace_id FROM workspace_members WHERE user_id='${ownerId}'`)[0][0];
    sql(`UPDATE workspaces SET plan='pro', timezone='${TZ}' WHERE id='${ws}'`);

    const join = async (email, role, name) => {
      const s = await signIn(browser, email, { viewport: VIEWPORT });
      watch(s.page);
      await serveImages(s.page);
      const id = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${email}')`)[0][0];
      sql(`UPDATE users SET full_name='${name}' WHERE id='${id}'`);
      sql(`DELETE FROM workspace_members WHERE user_id='${id}'`);
      sql(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES ('${ws}','${id}','${role}', now())`);
      return { ...s, id };
    };
    const cg = await join(`visitcg${stamp}@carelog.test`, "caregiver", "Sari Wulandari");
    const viewer = await join(`visitview${stamp}@carelog.test`, "viewer", "Dewi Keluarga");

    sql(`INSERT INTO care_recipients (workspace_id, full_name, care_type, created_by, date_of_birth)
         VALUES ('${ws}','${OMA}','elderly','${ownerId}', '1948-05-20')`);
    const rec = sql(`SELECT id FROM care_recipients WHERE full_name='${OMA}'`)[0][0];
    sql(`INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id) VALUES ('${ws}','${rec}','${cg.id}')`);
    const base = `${WEB}/id/recipients/${rec}`;
    const api = (p, method, url, opts = {}) =>
      p.request.fetch(`${WEB}/api/v1/recipients/${rec}/health${url}`, { method, headers: { "X-Workspace-ID": ws }, ...opts });
    const upload = (p, url, i) => api(p, "POST", url, { multipart: { photo: photoFile(i) } });
    const outbox = (ids) =>
      Number(sql(`SELECT count(*) FROM health_file_deletions WHERE provider_file_id IN (${ids.map((i) => `'${i}'`).join(",")})`)[0][0]);

    // ── 1. Owner adds a visit with 2 photos ─────────────────────────────
    const page = owner.page;
    await page.goto(`${base}/health/visits`, { waitUntil: "networkidle" });
    check("1a. empty state", (await page.locator("[data-testid='visit-empty']").count()) === 1);
    await page.click("[data-testid='visit-add']");
    await page.waitForSelector("[data-testid='health-consent']");
    await page.check("[data-testid='health-consent-check']");
    await page.click("[data-testid='health-consent-accept']");
    await page.waitForSelector("[data-testid='visit-sheet']");
    await page.fill("#visit-reason", REASON);
    await page.fill("#visit-doctor", "dr. Ratna, Sp.N");
    await page.fill("#visit-next_visit_on", nextVisit);
    await page.setInputFiles("#visit-photo-input", [photoFile(1), photoFile(2)]);
    check("1b. two photos wait for save", (await page.locator("[data-testid='visit-pending-waiting']").count()) === 2);
    await sheetShot(page, "1-visit-sheet");
    await page.click("[data-testid='visit-save']");
    await page.waitForSelector("[data-testid='visit-sheet']", { state: "detached", timeout: 20000 });
    await page.waitForSelector("[data-testid='visit-0-thumb-1']");
    const card = (await page.innerText("[data-testid='visit-row-0']")).replace(/\s+/g, " ");
    check("1c. list shows the visit", card.includes(REASON) && card.includes("dr. Ratna"), card);
    check("1d. two thumbnails", (await page.locator("[data-testid='visit-0-thumbs'] li").count()) === 2);
    check("1e. next check-up card", (await page.locator("[data-testid='visit-next']").count()) === 1);
    await shot(page, "2-visits-owner");
    // An older visit lands below the new one.
    const older = await api(page, "POST", "/visits", {
      data: { visited_on: jakartaDay(Date.now() - 30 * DAY_MS), next_visit_on: "", reason: "Cek gula darah", doctor: "", result: "", advice: "" },
    });
    check("1f. older visit added", older.status() === 201, String(older.status()));
    await page.reload({ waitUntil: "networkidle" });
    const first = await page.innerText("[data-testid='visit-row-0']");
    check("1g. newest first", first.includes(REASON), first.replace(/\s+/g, " "));
    await page.goto(`${base}?tab=health`, { waitUntil: "networkidle" });
    const row = (await page.innerText("[data-testid='health-row-visits']")).replace(/\s+/g, " ");
    check("1h. tab row shows the next check-up", row.includes("Kontrol berikutnya"), row);

    // ── 2. Database ─────────────────────────────────────────────────────
    const [visitId] = sql(`SELECT id FROM health_visits WHERE recipient_id='${rec}' AND visited_on='${today}'`)[0];
    const plain = sql(`SELECT position('pascastroke'::bytea in details_enc) FROM health_visits WHERE id='${visitId}'`)[0][0];
    check("2a. reason is encrypted", plain === "0", plain);
    const paths = sql(`SELECT file_path FROM health_files WHERE visit_id='${visitId}'`).map((r) => r[0]);
    check("2b. file_path holds a path, not a URL", paths.length === 2 && paths.every((p) => p && !p.includes("://") && !p.includes("?")), paths.join(","));

    // ── 3. Photo limit ──────────────────────────────────────────────────
    const full = await api(page, "POST", "/visits", {
      data: { visited_on: jakartaDay(Date.now() - 60 * DAY_MS), next_visit_on: "", reason: "Kontrol jantung", doctor: "", result: "", advice: "" },
    });
    const fullId = (await full.json()).data.id;
    const codes = [];
    for (let i = 0; i < VISIT_PHOTO_LIMIT; i++) codes.push((await upload(page, `/visits/${fullId}/files`, i)).status());
    check("3a. ten uploads accepted", codes.every((c) => c === 201), codes.join(","));
    const over = await upload(page, `/visits/${fullId}/files`, 11);
    check("3b. 11th upload is 409", over.status() === 409 && (await over.text()).includes("health_file_limit"), String(over.status()));
    await page.goto(`${base}/health/visits`, { waitUntil: "networkidle" });
    // Newest first: today's visit, the one 30 days ago, then this one.
    await page.click("[data-testid='visit-row-2']");
    await page.waitForSelector("[data-testid='visit-sheet']");
    const add = page.locator("[data-testid='visit-photo-add']");
    const addText = (await add.innerText()).replace(/\s+/g, " ");
    check("3c. adding is off at 10 photos", (await page.locator("#visit-photo-input").isDisabled()) &&
      (await add.getAttribute("aria-disabled")) === "true" && addText.includes("Maksimal 10 foto"), addText);
    await sheetShot(page, "3-visit-full");
    await page.keyboard.press("Escape");
    await page.waitForSelector("[data-testid='visit-sheet']", { state: "detached" });

    // ── 4. Viewer deletes a photo ───────────────────────────────────────
    const before = sql(`SELECT provider_file_id FROM health_files WHERE visit_id='${visitId}' ORDER BY created_at`).map((r) => r[0]);
    await page.click("[data-testid='visit-0-thumb-0']");
    await page.waitForSelector("[data-testid='photo-viewer']");
    await sheetShot(page, "4-viewer");
    await page.click("[data-testid='photo-delete']");
    await page.click("[data-testid='photo-delete-confirm']");
    await page.waitForSelector("[data-testid='photo-viewer']", { state: "detached" });
    await page.waitForFunction(() => document.querySelectorAll("[data-testid='visit-0-thumbs'] li").length === 1, null, { timeout: 10000 }).catch(() => {});
    const after = sql(`SELECT provider_file_id FROM health_files WHERE visit_id='${visitId}'`).map((r) => r[0]);
    const gone = before.filter((id) => !after.includes(id));
    check("4a. one photo removed", gone.length === 1 && after.length === 1, `${before.length}→${after.length}`);
    check("4b. outbox has its row", outbox(gone) === 1);
    check("4c. list shows 1 thumbnail", (await page.locator("[data-testid='visit-0-thumbs'] li").count()) === 1);

    // ── 5. Vaccine photos ───────────────────────────────────────────────
    await page.goto(`${base}/health/vaccines`, { waitUntil: "networkidle" });
    await page.click("[data-testid='vaccine-add']");
    await page.waitForSelector("[data-testid='vaccine-sheet']");
    await page.fill("#vaccine-name", "MR");
    await page.click("[data-testid='vaccine-precision-year']");
    await page.selectOption("#vaccine-year", today.slice(0, 4));
    await page.setInputFiles("#vaccine-photo-input", [photoFile(1)]);
    await page.click("[data-testid='vaccine-save']");
    await page.waitForSelector("[data-testid='vaccine-sheet']", { state: "detached", timeout: 20000 });
    await page.waitForSelector("[data-testid='vaccine-0-thumb-0']");
    const vacId = sql(`SELECT id FROM vaccinations WHERE recipient_id='${rec}'`)[0][0];
    check("5a. vaccine has 1 photo", sql(`SELECT count(*) FROM health_files WHERE vaccination_id='${vacId}'`)[0][0] === "1");
    const cgPage = cg.page;
    await cgPage.goto(`${base}/health/vaccines`, { waitUntil: "networkidle" });
    check("5b. caregiver sees the photo", (await cgPage.locator("[data-testid='vaccine-0-thumb-0']").count()) === 1);
    const controls = await cgPage.locator("[data-testid='vaccine-add'], [data-testid$='-photo-add'], [data-testid='photo-delete']").count();
    check("5c. caregiver has no add or delete control", controls === 0, String(controls));
    await shot(cgPage, "5-vaccines-caregiver");
    const cgUpload = await upload(cgPage, `/vaccinations/${vacId}/files`, 1);
    check("5d. caregiver upload is 403", cgUpload.status() === 403, String(cgUpload.status()));

    // ── 6. Expired link refreshes once ──────────────────────────────────
    let imageHits = 0;
    let refreshes = 0;
    await page.route(IMAGE_HOST, async (r) => {
      imageHits++;
      if (imageHits === 1) {
        await new Promise((res) => setTimeout(res, EXPIRED_DELAY_MS));
        return r.fulfill({ status: 401, body: "expired" });
      }
      return r.fulfill({ status: 200, contentType: "image/png", body: PNG });
    });
    const countRefresh = (req) => {
      if (req.headers()["rsc"] === "1" && req.url().includes("/health/visits")) refreshes++;
    };
    page.on("request", countRefresh);
    // Records whether "Foto belum bisa dibuka" ever appears on the page.
    await page.addInitScript(() => {
      new MutationObserver(() => {
        if (document.querySelector("[data-testid$='-broken'], [data-testid$='-thumb-broken']")) window.__sawBroken = true;
      }).observe(document, { childList: true, subtree: true });
    });
    await page.goto(`${base}/health/visits`, { waitUntil: "networkidle" });
    await page.waitForFunction(
      () => {
        const img = document.querySelector("[data-testid='visit-0-thumb-0'] img");
        return img && img.complete && img.naturalWidth > 0;
      },
      null,
      { timeout: 10000 }
    ).catch(() => {});
    await page.waitForTimeout(1500);
    page.off("request", countRefresh);
    // unroute drops every handler for the host; serve images normally again.
    await page.unroute(IMAGE_HOST);
    await serveImages(page);
    const loaded = await page.locator("[data-testid='visit-0-thumb-0'] img").evaluate((img) => img.complete && img.naturalWidth > 0).catch(() => false);
    check("6a. photo shows after the refresh", loaded && (await page.locator("[data-testid='visit-0-broken']").count()) === 0, `hits ${imageHits}`);
    check("6b. exactly one refresh", refreshes === 1, String(refreshes));
    check("6c. no broken notice during the silent refresh", !(await page.evaluate(() => window.__sawBroken === true)));

    // ── 7. Reminder in the bell ─────────────────────────────────────────
    const payload = JSON.stringify({ recipient_id: rec, recipient_name: OMA, next_visit_on: nextVisit });
    sql(`INSERT INTO notifications (workspace_id, user_id, type, subject_id, payload)
         VALUES ('${ws}','${ownerId}','health_visit_upcoming','${visitId}','${payload}'::jsonb)`);
    await page.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    await page.click("[data-testid='notification-bell']");
    await page.waitForSelector("[data-testid='notification-sheet']");
    const note = page.locator("[data-testid='notification-sheet'] li", { hasText: "Besok ada jadwal kontrol untuk" });
    check("7a. bell shows the reminder", (await note.count()) === 1 && (await note.innerText()).includes(OMA));
    const href = await note.locator("a").getAttribute("href");
    check("7b. reminder links to the visits page", href === `/id/recipients/${rec}/health/visits`, href);
    await sheetShot(page, "7-bell");
    await note.locator("a").click();
    await page.waitForURL(/\/health\/visits$/);
    check("7c. tapping it opens the visits page", page.url().endsWith(`/recipients/${rec}/health/visits`));

    // ── 8. Deleting the visit queues its photos ─────────────────────────
    const fullFiles = sql(`SELECT provider_file_id FROM health_files WHERE visit_id='${fullId}'`).map((r) => r[0]);
    await page.waitForLoadState("networkidle");
    await page.click("[data-testid='visit-row-2']");
    await page.waitForSelector("[data-testid='visit-sheet']");
    await page.click("[data-testid='visit-delete']");
    await page.waitForSelector("[data-testid='visit-delete-confirm']");
    const body = (await page.innerText("[role='dialog']")).replace(/\s+/g, " ");
    await sheetShot(page, "8-visit-delete");
    await page.click("[data-testid='visit-delete-confirm']");
    await page.waitForSelector("[role='dialog']", { state: "detached", timeout: 10000 });
    check("8a. delete confirm counts the photos", body.includes("10 foto"), body.slice(0, 160));
    check("8b. visit is gone", sql(`SELECT count(*) FROM health_visits WHERE id='${fullId}'`)[0][0] === "0");
    check("8c. its 10 photos are queued", outbox(fullFiles) === VISIT_PHOTO_LIMIT, String(outbox(fullFiles)));
    check("8d. no broken-photo notice", (await page.locator("[data-testid$='-broken']").count()) === 0);

    // ── 9. Access ───────────────────────────────────────────────────────
    await cgPage.goto(`${base}/health/visits`, { waitUntil: "networkidle" });
    check("9a. caregiver on /health/visits is sent back", !cgPage.url().includes("/health/visits"), cgPage.url());
    await cgPage.goto(`${base}?tab=health`, { waitUntil: "networkidle" });
    check("9b. caregiver's tab has no visits row", (await cgPage.locator("[data-testid='health-row-visits']").count()) === 0);
    const viewerList = await api(viewer.page, "GET", "/visits");
    check("9c. viewer GET /visits is 403", viewerList.status() === 403, String(viewerList.status()));
    const cgList = await api(cgPage, "GET", "/visits");
    check("9d. caregiver GET /visits is 403", cgList.status() === 403, String(cgList.status()));
    const visitFile = sql(`SELECT id FROM health_files WHERE visit_id='${visitId}'`)[0][0];
    const cgDelete = await api(cgPage, "DELETE", `/files/${visitFile}`);
    check("9e. caregiver DELETE of a visit photo is 403", cgDelete.status() === 403, String(cgDelete.status()));
    check("9f. the photo is still there", sql(`SELECT count(*) FROM health_files WHERE id='${visitFile}'`)[0][0] === "1");

    // ── 10. Targets, width, errors ──────────────────────────────────────
    const smallOn = async (p, url) => {
      await p.goto(url, { waitUntil: "networkidle" });
      return p.locator("main a, main button, main label[for]").evaluateAll(
        (els, min) =>
          els
            .map((e) => ({ t: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 24), r: e.getBoundingClientRect() }))
            .filter((x) => x.r.width > 0 && x.r.height > 0 && x.r.height < min)
            .map((x) => `${x.t}:${Math.round(x.r.height)}`),
        TOUCH_TARGET_PX
      );
    };
    const pages = [
      [page, `${base}/health/visits`],
      [page, `${base}/health/vaccines`],
      [page, `${base}?tab=health`],
      [cgPage, `${base}/health/vaccines`],
    ];
    const small = [];
    for (const [p, url] of pages) small.push(...(await smallOn(p, url)));
    check("10a. controls ≥56px tall", small.length === 0, small.join(", "));
    const widths = [];
    for (const [p, url] of pages) {
      await p.goto(url, { waitUntil: "networkidle" });
      widths.push(await p.evaluate(() => document.documentElement.scrollWidth));
    }
    check("10b. no horizontal scroll at 360px", widths.every((w) => w <= VIEWPORT.width), widths.join(","));

    // ── 11. Expired links in the viewer and the sheet ───────────────────
    // Every URL signed for the first load expires; a refresh signs new ones.
    for (const i of [2, 3]) await upload(page, `/vaccinations/${vacId}/files`, i);
    const expireAfterLoad = async (open) => {
      let expired = false;
      let loadMark = 0;
      const signedAt = (url) => Number(new URL(url).searchParams.get("ik-t") || 0);
      await page.route(IMAGE_HOST, async (r) => {
        const t = signedAt(r.request().url());
        if (!expired) loadMark = Math.max(loadMark, t);
        if (expired && t <= loadMark) return r.fulfill({ status: 401, body: "expired" });
        return r.fulfill({ status: 200, contentType: "image/png", body: PNG });
      });
      await page.goto(`${base}/health/vaccines`, { waitUntil: "networkidle" });
      loadMark = Math.max(loadMark, ...(await page.$$eval("[data-testid='vaccine-list'] img", (els) => els.map((e) => e.src))).map(signedAt));
      await page.waitForTimeout(EXPIRED_DELAY_MS);
      expired = true;
      await open();
      await page.waitForTimeout(3000);
    };
    const imagesLoaded = (sel) =>
      page.$$eval(sel, (els) => els.length > 0 && els.every((e) => e.complete && e.naturalWidth > 0));

    await expireAfterLoad(async () => {
      await page.click("[data-testid='vaccine-0-thumb-0']");
      await page.waitForSelector("[data-testid='photo-viewer']");
      await page.click("[data-testid='photo-next']");
    });
    check("11a. viewer re-signs an expired photo", await imagesLoaded("[data-testid='photo-viewer'] img"));
    await page.keyboard.press("Escape");
    await page.unroute(IMAGE_HOST);
    await serveImages(page);

    await expireAfterLoad(async () => {
      await page.click("[data-testid='vaccine-row-0']");
      await page.waitForSelector("[data-testid='vaccine-sheet']");
    });
    const sheetThumbs = "[data-testid='vaccine-thumbs'] img";
    check("11b. sheet re-signs expired photos", (await page.locator(sheetThumbs).count()) === 3 && (await imagesLoaded(sheetThumbs)) &&
      (await page.locator("[data-testid='vaccine-broken']").count()) === 0);
    await page.keyboard.press("Escape");
    await page.unroute(IMAGE_HOST);
    await serveImages(page);

    // ── 12. Picking while an upload runs ────────────────────────────────
    // Holds each upload so a second pick lands mid-flight.
    await page.route("**/health/visits/*/files", async (r) => {
      await new Promise((res) => setTimeout(res, 1500));
      await r.continue();
    });
    const savedBefore = Number(sql(`SELECT count(*) FROM health_files WHERE visit_id='${visitId}'`)[0][0]);
    await page.goto(`${base}/health/visits`, { waitUntil: "networkidle" });
    await page.click("[data-testid='visit-row-0']");
    await page.waitForSelector("[data-testid='visit-sheet']");
    await page.setInputFiles("#visit-photo-input", [photoFile("a"), photoFile("b")]);
    await page.waitForSelector("[data-testid='visit-pending-uploading']");
    await page.setInputFiles("#visit-photo-input", [photoFile("c"), photoFile("d")]);
    // Takes back the last photo while it still waits.
    await page.locator("[data-testid='visit-pending-waiting'] button").last().click();
    await page.waitForFunction(() => !document.querySelector("[data-testid^='visit-pending-']"), null, { timeout: 20000 }).catch(() => {});
    await page.unroute("**/health/visits/*/files");
    const savedAfter = Number(sql(`SELECT count(*) FROM health_files WHERE visit_id='${visitId}'`)[0][0]);
    check("12a. each kept photo uploads once, the removed one never", savedAfter === savedBefore + 3, `${savedBefore}→${savedAfter}`);
    check("12b. the sheet shows them all", (await page.locator("[data-testid='visit-thumbs'] img").count()) === savedAfter);
    await page.keyboard.press("Escape");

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
