// Terawat (/recipients) brand v2 (docs/design/terawat.md, variant A) at 360px.
// Plan-limit copy is in e2e-multi-profile.cjs; this covers the cards.
//
//   1. Empty: illustration card with "Tambah penerima pertama"
//   2. Owner: subtitle "{n} dari {max} profil · paket {plan}"; each card has
//      name (wraps), "{care type} · {age}", "Bersama …" / "Belum ada
//      pengasuh", and today's status (entries · last / open incident / none)
//   3. "⋯" sits outside the card link; menu → Arsipkan asks first (no
//      window.confirm), then the profile moves to "Diarsipkan (n)"
//   4. Archived: collapsed, full-opacity card with "Diarsipkan {date}";
//      Pulihkan restores
//   5. Viewer: no Tambah, no "⋯", no Pulihkan; caregiver: Tambah, no "⋯"
//   6. 56px targets, no horizontal scroll, no page errors
//   7. Photos: a recipient's photo replaces the initial on active and
//      archived cards (56px), the rest keep the initial
//
// Needs the API on the dev uploader (IMAGEKIT_* unset): photo URLs are
// under https://images.dev.carelog.test, served here by a route stub.
//
// Run: node scripts/e2e-terawat.cjs   (E2E_SHOTS=dir saves screenshots)

const path = require("node:path");
const { chromium } = require("./lib/playwright.cjs");
const { sql, signIn } = require("./lib/e2e-auth.cjs");

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const SHOTS = process.env.E2E_SHOTS || "";
const VIEWPORT = { width: 360, height: 780 };
const TOUCH_TARGET_PX = 56;
const HOUR_MS = 3600_000;
const AVATAR_PX = 56;
const DEV_PHOTO_HOST = "https://images.dev.carelog.test";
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

async function main() {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const stamp = Date.now();
  const pageErrors = [];
  const watch = (p) => p.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));

  try {
    const owner = await signIn(browser, `trowner${stamp}@carelog.test`, { viewport: VIEWPORT });
    watch(owner.page);
    const ownerId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('trowner${stamp}@carelog.test')`)[0][0];
    sql(`UPDATE users SET full_name='Rina Pemilik' WHERE id='${ownerId}'`);
    const ws = sql(`SELECT workspace_id FROM workspace_members WHERE user_id='${ownerId}'`)[0][0];
    sql(`UPDATE workspaces SET plan='starter' WHERE id='${ws}'`);
    const page = owner.page;
    await page.route(`${DEV_PHOTO_HOST}/**`, (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
    const url = `${WEB}/id/recipients`;
    const shot = async (p, name) => {
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}.png`) });
    };

    // ── 1. Empty ─────────────────────────────────────────────────────────
    await page.goto(url, { waitUntil: "networkidle" });
    const empty = await page.locator("[data-testid='recipients-empty']").innerText().catch(() => "");
    check("1a. empty state with first-add CTA", empty.includes("Belum ada penerima perawatan") && empty.includes("Tambah penerima pertama"));
    await shot(page, "6-empty");

    // Seed: three recipients, a caregiver on one, entries, an open incident.
    const join = async (email, role, name) => {
      const s = await signIn(browser, email, { viewport: VIEWPORT });
      watch(s.page);
      const id = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${email}')`)[0][0];
      sql(`UPDATE users SET full_name='${name}' WHERE id='${id}'`);
      sql(`DELETE FROM workspace_members WHERE user_id='${id}'`);
      sql(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES ('${ws}','${id}','${role}', now())`);
      return { ...s, id };
    };
    const cg = await join(`trcg${stamp}@carelog.test`, "caregiver", "Sari Wulandari");
    const viewer = await join(`trview${stamp}@carelog.test`, "viewer", "Dodi Pemantau");
    const LONG = `Siti Rahmawati Kusumaningrum ${stamp}`;
    const add = (name, type, dob) =>
      sql(`INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by, date_of_birth)
           VALUES ('${ws}','${name}','${type}','["meal"]'::jsonb,'${ownerId}', '${dob}') RETURNING id`)[0][0];
    const budi = add(`Budi ${stamp}`, "child", "2023-03-12");
    const siti = add(LONG, "elderly", "1948-05-01");
    const aisyah = add(`Aisyah ${stamp}`, "infant", "2026-04-01");
    const photo = (n) => `${DEV_PHOTO_HOST}/carelog/${ws}/e2e-${stamp}-${n}.png`;
    sql(`UPDATE care_recipients SET photo_url='${photo("budi")}' WHERE id='${budi}'`);
    sql(`UPDATE care_recipients SET photo_url='${photo("aisyah")}' WHERE id='${aisyah}'`);
    const photoIn = (sel) =>
      page.locator(`${sel} img[data-testid='recipient-photo']`).evaluateAll((els) =>
        els.map((el) => ({
          src: el.getAttribute("src"),
          w: Math.round(el.getBoundingClientRect().width),
          h: Math.round(el.getBoundingClientRect().height),
          loaded: el.complete && el.naturalWidth > 0,
        }))
      );
    for (const r of [budi, siti, aisyah]) {
      sql(`INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id) VALUES ('${ws}','${r}','${viewer.id}')`);
    }
    sql(`INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id) VALUES ('${ws}','${budi}','${cg.id}')`);
    sql(`INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id) VALUES ('${ws}','${siti}','${cg.id}')`);
    await cg.page.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    const post = (pathName, body) =>
      cg.page.evaluate(
        async ({ pathName, body, ws }) =>
          (await fetch(pathName, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Workspace-ID": ws },
            credentials: "include",
            body: JSON.stringify(body),
          })).status,
        { pathName, body, ws }
      );
    const utcMidnight = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
    const at = (h) => new Date(Math.max(utcMidnight + 60_000, Date.now() - h * HOUR_MS)).toISOString();
    const s1 = await post(`/api/v1/recipients/${budi}/entries`, { category: "meal", subcategory: "breakfast", occurred_at: at(2) });
    const s2 = await post(`/api/v1/recipients/${budi}/entries`, { category: "meal", subcategory: "lunch", occurred_at: at(1) });
    const s3 = await post(`/api/v1/recipients/${siti}/incidents`, { type: "fall", severity: "medium", description: "Tersandung di kamar mandi, lutut memar." });
    check("0. seed", [s1, s2, s3].every((s) => s === 201), [s1, s2, s3].join(","));

    // ── 2. Owner list ────────────────────────────────────────────────────
    await page.goto(url, { waitUntil: "networkidle" });
    check("2a. subtitle with plan", /3 dari \d+ profil · paket Starter/.test(await page.locator("[data-testid='terawat-subtitle']").innerText()));
    const card = async (id) => (await page.locator(`[data-testid='recipient-card-${id}']`).innerText()).replace(/\s+/g, " ");
    const budiCard = await card(budi);
    check("2b. care type, age, carers, entries", /Anak · \d+ tahun/.test(budiCard) && budiCard.includes("Bersama Sari") &&
      /2 catatan hari ini · terakhir \d{2}\.\d{2}/.test(budiCard), budiCard);
    check("2c. open incident tag", (await card(siti)).includes("1 insiden terbuka"));
    const aisyahCard = await card(aisyah);
    check("2d. no carer, nothing today", aisyahCard.includes("Belum ada pengasuh") && aisyahCard.includes("Belum ada catatan hari ini"), aisyahCard);
    const nameBox = await page.locator(`[data-testid='recipient-card-${siti}'] a span span`).first().boundingBox();
    check("2e. long name wraps", !!nameBox && nameBox.height > 30, nameBox ? `h=${nameBox.height}` : "");
    await shot(page, "1-owner");
    const budiPhoto = await photoIn(`[data-testid='recipient-card-${budi}']`);
    check("7a. active card shows the photo, 56px",
      budiPhoto.length === 1 && budiPhoto[0].src === photo("budi") && budiPhoto[0].loaded &&
        budiPhoto[0].w === AVATAR_PX && budiPhoto[0].h === AVATAR_PX,
      JSON.stringify(budiPhoto));
    check("7b. no photo → initial",
      (await photoIn(`[data-testid='recipient-card-${siti}']`)).length === 0 &&
        (await page.locator(`[data-testid='recipient-card-${siti}'] a > span[aria-hidden='true']`).innerText()).trim() === "S");

    // ── 3. Menu and archive ──────────────────────────────────────────────
    const menuInLink = await page.locator(`[data-testid='recipient-card-${aisyah}'] a [data-testid^='recipient-menu-']`).count();
    check("3a. ⋯ is outside the link", menuInLink === 0);
    let dialogSeen = false;
    page.on("dialog", (d) => {
      dialogSeen = true;
      void d.dismiss();
    });
    await page.locator(`[data-testid='recipient-menu-${aisyah}']`).click();
    const menu = await page.locator("[data-testid='recipient-menu']").innerText();
    check("3b. menu items", menu.includes("Buka profil") && menu.includes("Atur pengasuh") && menu.includes("Arsipkan"));
    await shot(page, "3-menu");
    await page.locator("[data-testid='recipient-archive']").click();
    check("3c. confirm step", (await page.locator("[role='dialog']").innerText()).includes(`Arsipkan Aisyah ${stamp}?`));
    await shot(page, "4-archive-confirm");
    await page.locator("[data-testid='recipient-archive-confirm']").click();
    await page.waitForSelector("[data-sonner-toast][data-type='success']", { timeout: 10000 });
    check("3d. archived in DB, no window.confirm", sql(`SELECT is_active FROM care_recipients WHERE id='${aisyah}'`)[0][0] === "f" && !dialogSeen);

    // ── 4. Archived group ────────────────────────────────────────────────
    await page.goto(url, { waitUntil: "networkidle" });
    check("4a. collapsed Diarsipkan (1)",
      (await page.locator("[data-testid='archived-toggle']").innerText()).includes("Diarsipkan (1)") &&
        (await page.locator("#recipients-archived").count()) === 0);
    await page.locator("[data-testid='archived-toggle']").click();
    const arch = page.locator(`[data-testid='archived-card-${aisyah}']`);
    const opacity = await arch.evaluate((el) => getComputedStyle(el).opacity);
    check("4b. full opacity with date tag", opacity === "1" && /Diarsipkan \d+ \w+/.test(await arch.innerText()), `opacity=${opacity}`);
    await shot(page, "2-archived");
    const archPhoto = await photoIn(`[data-testid='archived-card-${aisyah}']`);
    check("7c. archived card shows the photo, 56px",
      archPhoto.length === 1 && archPhoto[0].src === photo("aisyah") && archPhoto[0].loaded && archPhoto[0].w === AVATAR_PX,
      JSON.stringify(archPhoto));
    await page.locator(`[data-testid='restore-${aisyah}']`).click();
    await page.waitForSelector("[data-sonner-toast][data-type='success']", { timeout: 10000 });
    check("4c. Pulihkan restores", sql(`SELECT is_active FROM care_recipients WHERE id='${aisyah}'`)[0][0] === "t");

    // ── 5. Roles ─────────────────────────────────────────────────────────
    sql(`UPDATE care_recipients SET is_active=false WHERE id='${aisyah}'`);
    await viewer.page.goto(url, { waitUntil: "networkidle" });
    check("5a. viewer: no add, no menu",
      (await viewer.page.locator("[data-testid='recipient-add'], [data-testid^='recipient-menu-']").count()) === 0);
    check("5b. viewer subtitle", (await viewer.page.locator("[data-testid='terawat-subtitle']").innerText()).includes("Pemantau"));
    await viewer.page.locator("[data-testid='archived-toggle']").click().catch(() => {});
    check("5c. viewer: no Pulihkan", (await viewer.page.locator("[data-testid^='restore-']").count()) === 0);
    await cg.page.goto(url, { waitUntil: "networkidle" });
    check("5d. caregiver: Tambah but no menu",
      (await cg.page.locator("[data-testid='recipient-add']").count()) === 1 &&
        (await cg.page.locator("[data-testid^='recipient-menu-']").count()) === 0);
    check("5e. caregiver subtitle counts their profiles",
      (await cg.page.locator("[data-testid='terawat-subtitle']").innerText()).includes("2 penerima yang Anda rawat"));
    await shot(cg.page, "5-caregiver");

    // ── 6. Targets, width, errors ────────────────────────────────────────
    const small = await page.locator("main a, main button").evaluateAll(
      (els, min) =>
        els
          .map((e) => ({ t: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 24), r: e.getBoundingClientRect() }))
          .filter((x) => x.r.width > 0 && x.r.height > 0 && x.r.height < min)
          .map((x) => `${x.t}:${Math.round(x.r.height)}`),
      TOUCH_TARGET_PX
    );
    check("6a. controls ≥56px tall", small.length === 0, small.join(", "));
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    check("6b. no horizontal scroll at 360px", width <= VIEWPORT.width, `${width}px`);
    check("6c. no page errors", pageErrors.length === 0, pageErrors.join(" | "));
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
