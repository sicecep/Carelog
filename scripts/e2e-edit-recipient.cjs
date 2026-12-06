// Ubah profil v2 (docs/design/invite-and-edit.md §2) at 360px.
//
//   1. Opens from Profil: photo block, names, "Yang dicatat" tiles (saved
//      ones checked), details
//   2. Validation: "Periksa 2 isian di bawah", errors per field, focus on
//      the first invalid field
//   3. Close with changes → "Buang perubahan?" naming the changed parts;
//      Lanjutkan mengubah keeps them, Buang leaves the profile as it was
//   4. Photo: a failed upload says so and offers "Pilih foto"; a good one
//      shows on the thumbnail and is saved with Simpan; the Profil header
//      shows it; "Hapus foto" + Simpan removes it
//   5. Save failure keeps the edits with "Coba simpan lagi"
//   6. The API refuses a photo URL from another host
//   7. 56px targets, no horizontal scroll, no page errors
//
// Needs the API on the dev uploader (IMAGEKIT_* unset): photo URLs are
// under https://images.dev.carelog.test, served here by a route stub.
//
// Run: node scripts/e2e-edit-recipient.cjs   (E2E_SHOTS=dir saves screenshots)

const path = require("node:path");
const { chromium } = require("./lib/playwright.cjs");
const { sql, signIn } = require("./lib/e2e-auth.cjs");

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const SHOTS = process.env.E2E_SHOTS || "";
const VIEWPORT = { width: 360, height: 780 };
const TOUCH_TARGET_PX = 56;
const DEV_PHOTO_HOST = "https://images.dev.carelog.test";
// A 2×2 PNG, enough to pass the server's content sniffing.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==",
  "base64"
);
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
    const email = `editowner${stamp}@carelog.test`;
    const owner = await signIn(browser, email, { viewport: VIEWPORT });
    const page = owner.page;
    page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
    await page.route(`${DEV_PHOTO_HOST}/**`, (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
    const ownerId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${email}')`)[0][0];
    const ws = sql(`SELECT workspace_id FROM workspace_members WHERE user_id='${ownerId}'`)[0][0];
    const rec = sql(`INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by)
         VALUES ('${ws}','${CHILD}','child','["meal","sleep"]'::jsonb,'${ownerId}') RETURNING id`)[0][0];

    const dialog = page.locator("[role='dialog']");
    const save = page.locator("[data-testid='edit-save']");
    const shot = async (name) => {
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
    };
    const openSheet = async () => {
      await page.goto(`${WEB}/id/recipients/${rec}?tab=profile`, { waitUntil: "networkidle" });
      await page.locator("[data-testid='profile-card'] button", { hasText: "Ubah profil" }).click();
      await page.locator("[data-testid='edit-recipient-sheet']").waitFor();
    };
    const pressed = (m) => page.locator(`[data-testid='module-${m}']`).getAttribute("aria-pressed");

    // ── 1. Opens ─────────────────────────────────────────────────────────
    await openSheet();
    check("1a. saved modules checked", (await pressed("meal")) === "true" && (await pressed("sleep")) === "true" && (await pressed("note")) === "false");
    check("1b. Tambah foto with no photo yet", (await page.locator("[data-testid='edit-photo-pick']").innerText()).includes("Tambah foto"));
    check("1c. Simpan waits for a change", await save.isDisabled());
    await shot("1-open");

    // ── 2. Validation ────────────────────────────────────────────────────
    await page.locator("#edit-recipient-full-name").fill("");
    await page.locator("[data-testid='module-meal']").click();
    await page.locator("[data-testid='module-sleep']").click();
    await save.click();
    const v = await dialog.innerText();
    check("2a. banner counts the fields", v.includes("Periksa 2 isian di bawah"));
    check("2b. field errors", v.includes("Nama lengkap wajib diisi.") && v.includes("Pilih minimal satu yang dicatat."));
    check("2c. focus on the first invalid field", await page.evaluate(() => document.activeElement?.id === "edit-recipient-full-name"));
    await page.waitForTimeout(300); // the border colour transition
    await shot("2-validation");

    // ── 3. Discard ───────────────────────────────────────────────────────
    await page.keyboard.press("Escape");
    const d = await dialog.innerText();
    check("3a. Buang perubahan? names the parts", d.includes("Buang perubahan?") && d.includes("Perubahan nama dan yang dicatat untuk"));
    await shot("3-discard");
    await page.locator("[data-testid='edit-discard-keep']").click();
    check("3b. Lanjutkan mengubah keeps the edits", (await page.locator("#edit-recipient-full-name").inputValue()) === "");
    await page.keyboard.press("Escape");
    await page.locator("[data-testid='edit-discard-confirm']").click();
    await dialog.waitFor({ state: "detached" });
    check("3c. Buang leaves the profile", sql(`SELECT full_name FROM care_recipients WHERE id='${rec}'`)[0][0] === CHILD);

    // ── 4. Photo ─────────────────────────────────────────────────────────
    await openSheet();
    const file = { name: "budi.png", mimeType: "image/png", buffer: PNG };
    await page.route("**/api/v1/uploads", (route) => route.abort(), { times: 1 });
    await page.locator("[data-testid='edit-photo-input']").setInputFiles(file);
    await page.locator("[data-testid='edit-photo-failed']").waitFor({ timeout: 10000 });
    check("4a. failed upload explains + Pilih foto",
      (await dialog.innerText()).includes("Foto belum terunggah") &&
        (await page.locator("[data-testid='edit-photo-pick']").innerText()).includes("Pilih foto"));
    await shot("4-photo-failed");
    await page.locator("[data-testid='edit-photo-input']").setInputFiles(file);
    await page.locator("[data-testid='edit-photo-remove']").waitFor({ timeout: 10000 });
    const src = await page.locator("[data-testid='edit-photo'] img").getAttribute("src");
    check("4b. uploaded photo on the thumbnail", (src || "").startsWith(DEV_PHOTO_HOST), src);
    await page.locator("#edit-recipient-display-name").fill("Adek");
    await page.locator("[data-testid='module-note']").click();
    await page.locator(`#edit-recipient-details-weight`).fill("13,5");
    await save.click();
    await page.waitForSelector("[data-sonner-toast][data-type='success']", { timeout: 10000 });
    const row = sql(`SELECT display_name, photo_url, enabled_modules, weight_kg FROM care_recipients WHERE id='${rec}'`)[0];
    check("4c. saved name, photo, modules, weight",
      row[0] === "Adek" && row[1].startsWith(DEV_PHOTO_HOST) && row[2] === '["meal", "sleep", "note"]' && Number(row[3]) === 13.5,
      JSON.stringify(row));
    await page.locator("[data-testid='profile-photo']").waitFor({ timeout: 10000 });
    check("4d. Profil header shows the photo", true);
    await shot("5-saved");

    await openSheet();
    await page.locator("[data-testid='edit-photo-remove']").click();
    check("4e. remove falls back to the initial", (await page.locator("[data-testid='edit-photo'] img").count()) === 0);
    await save.click();
    await page.waitForSelector("[data-sonner-toast][data-type='success']", { timeout: 10000 });
    check("4f. photo removed", sql(`SELECT photo_url IS NULL FROM care_recipients WHERE id='${rec}'`)[0][0] === "t");

    // ── 5. Save failure ──────────────────────────────────────────────────
    await openSheet();
    await page.locator("#edit-recipient-display-name").fill("Dek");
    await page.route(`**/api/v1/recipients/${rec}`, (route) => (route.request().method() === "PATCH" ? route.abort() : route.continue()), { times: 1 });
    await save.click();
    await page.getByText("Profil belum tersimpan").waitFor({ timeout: 10000 });
    check("5a. banner + Coba simpan lagi, edits kept",
      (await save.innerText()).includes("Coba simpan lagi") && (await page.locator("#edit-recipient-display-name").inputValue()) === "Dek");
    await shot("6-save-failed");
    await save.click();
    await page.waitForSelector("[data-sonner-toast][data-type='success']", { timeout: 10000 });
    check("5b. retry saves", sql(`SELECT display_name FROM care_recipients WHERE id='${rec}'`)[0][0] === "Dek");

    // ── 6. API host rule ─────────────────────────────────────────────────
    const status = await page.evaluate(
      async ({ rec, ws }) =>
        (
          await fetch(`/api/v1/recipients/${rec}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json", "X-Workspace-ID": ws },
            credentials: "include",
            body: JSON.stringify({ photo_url: "https://evil.example/a.jpg" }),
          })
        ).status,
      { rec, ws }
    );
    check("6a. foreign photo URL refused", status === 400, String(status));

    // ── 7. Targets, width, errors ────────────────────────────────────────
    await openSheet();
    const small = await dialog.locator("button, input:not([type='file'])").evaluateAll(
      (els, min) =>
        els
          .map((e) => ({ t: (e.getAttribute("aria-label") || e.textContent || e.id || "").trim().slice(0, 24), r: e.getBoundingClientRect() }))
          .filter((x) => x.r.width > 0 && x.r.height < min)
          .map((x) => `${x.t}:${Math.round(x.r.height)}`),
      TOUCH_TARGET_PX
    );
    check("7a. controls ≥56px tall", small.length === 0, small.join(", "));
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    check("7b. no horizontal scroll at 360px", width <= VIEWPORT.width, `${width}px`);
    check("7c. no page errors", pageErrors.length === 0, pageErrors.join(" | "));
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
