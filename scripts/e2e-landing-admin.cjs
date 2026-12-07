// Page 11 brand v2 (docs/design/landing-and-account-flows.md) at 360px.
//
//   1. Landing: headline, "Buat akun gratis", "Masuk" pill, three feature
//      cards, the Free limits from PLAN_LIMITS
//   2. Daftar: "Buat akun pengelola" on the sign-in shell; signing up lands
//      on "Akun menunggu persetujuan" (lavender clock, info card)
//   3. Ditolak: a rejected owner signing in sees "Akun tidak disetujui" and
//      the admin's reason (passed in sessionStorage, not the URL)
//   4. Administrasi: "Menunggu ({n})" pill, masked contact details, "Tolak"
//      opens a sheet with an optional reason (no window.confirm/prompt)
//   5. Notifikasi: bell opens a sheet, "{n} belum dibaca", unread fill and
//      dot, "Tandai semua dibaca"
//   6. No horizontal scroll, no page errors
//
// Run: node scripts/e2e-landing-admin.cjs   (E2E_SHOTS=dir saves screenshots)

const path = require("node:path");
const { chromium } = require("./lib/playwright.cjs");
const { sql, signIn } = require("./lib/e2e-auth.cjs");

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const SHOTS = process.env.E2E_SHOTS || "";
const VIEWPORT = { width: 360, height: 780 };
const PASSWORD = "kopi-tubruk-siang";
const results = [];
function check(name, passed, detail = "") {
  results.push({ name, passed });
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  :: ${detail}` : ""}`);
}

async function main() {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const stamp = Date.now();
  const pageErrors = [];
  let nativeDialogs = 0;
  const watch = (p) => {
    p.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
    p.on("dialog", (d) => {
      nativeDialogs += 1;
      void d.dismiss();
    });
  };
  const shot = async (p, name, fullPage = false) => {
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage });
  };
  const widths = [];
  const measure = async (p, label) => widths.push([label, await p.evaluate(() => document.documentElement.scrollWidth)]);

  try {
    // ── 1. Landing ───────────────────────────────────────────────────────
    const anon = await browser.newContext({ viewport: VIEWPORT });
    const page = await anon.newPage();
    watch(page);
    await page.goto(`${WEB}/id`, { waitUntil: "networkidle" });
    const landing = await page.locator("main").innerText();
    check("1a. headline + CTA", landing.includes("Lebih dekat di setiap momen") &&
      (await page.locator("[data-testid='landing-register']").innerText()).includes("Buat akun gratis"));
    check("1b. Masuk pill", (await page.locator("[data-testid='landing-login']").innerText()).includes("Masuk"));
    check("1c. three feature cards", ["Catat dalam 3 ketukan", "Satu tim, satu catatan", "Insiden tercatat lengkap"].every((f) => landing.includes(f)));
    const free = await page.locator("[data-testid='landing-free']").innerText();
    check("1d. Free limits from PLAN_LIMITS", free.includes("2 penerima") && free.includes("3 pengasuh") && free.includes("Riwayat 7 hari"), free.replace(/\n/g, " | "));
    await shot(page, "1-landing", true);
    await measure(page, "landing");

    // ── 2. Daftar → Menunggu ─────────────────────────────────────────────
    await page.locator("[data-testid='landing-register']").click();
    await page.waitForURL("**/id/register");
    check("2a. register title", (await page.locator("main").innerText()).includes("Buat akun pengelola"));
    await shot(page, "2-register");
    await measure(page, "register");
    const email = `p11owner${stamp}@carelog.test`;
    await page.locator("#reg-name").fill("Rina Pemilik");
    await page.locator("#reg-email").fill(email);
    await page.locator("input[name='new-password']").fill(PASSWORD);
    await page.locator("input[name='confirm-password']").fill(PASSWORD);
    await page.locator("form button[type='submit']").click();
    await page.locator("[role='status']").first().waitFor({ timeout: 10000 });
    await page.goto(`${WEB}/id/pending`, { waitUntil: "networkidle" });
    const waiting = await page.locator("[data-testid='pending-waiting']").innerText();
    check("2b. Menunggu screen", waiting.includes("Akun menunggu persetujuan") && waiting.includes("Admin CareLog perlu menyetujui"));
    await shot(page, "3-pending");

    // ── 3. Ditolak with the reason ───────────────────────────────────────
    sql(`UPDATE users SET approval_status='rejected', rejection_reason='Data pendaftaran tidak lengkap.' WHERE LOWER(email)=LOWER('${email}')`);
    await page.goto(`${WEB}/id/login?role=owner`, { waitUntil: "networkidle" });
    await page.locator("#owner-identifier").fill(email);
    await page.locator("input[name='password']").fill(PASSWORD);
    await page.locator("form button[type='submit']").click();
    await page.waitForURL("**/pending?status=rejected", { timeout: 15000 });
    check("3a. no reason in the URL", !page.url().includes("lengkap"), page.url());
    await page.locator("[data-testid='rejection-reason']").waitFor({ timeout: 10000 });
    const rejected = await page.locator("[data-testid='pending-rejected']").innerText();
    check("3b. Ditolak + reason", rejected.includes("Akun tidak disetujui") && rejected.includes("Data pendaftaran tidak lengkap."));
    await shot(page, "4-rejected");

    // ── Owner with a workspace (notifications), and a pending applicant ──
    const adminEmail = `p11admin${stamp}@carelog.test`;
    const admin = await signIn(browser, adminEmail, { viewport: VIEWPORT });
    watch(admin.page);
    const ap = admin.page;
    const adminId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${adminEmail}')`)[0][0];
    const ws = sql(`SELECT workspace_id FROM workspace_members WHERE user_id='${adminId}'`)[0][0];
    const applicant = sql(`INSERT INTO users (email, full_name, phone, approval_status) VALUES ('applicant${stamp}@contoh.id','Dewi Lestari','+62812${String(stamp).slice(-7)}','pending') RETURNING id`)[0][0];

    // ── 4. Administrasi ──────────────────────────────────────────────────
    // After every sign-in: a sign-in demotes super-admins missing from config.
    sql(`UPDATE users SET is_super_admin=true WHERE id='${adminId}'`);
    await ap.goto(`${WEB}/id/admin`, { waitUntil: "networkidle" });
    const pendingTab = await ap.locator("[data-testid='admin-tab-pending']").innerText();
    check("4a. Menunggu (n) pill", /^Menunggu \(\d+\)$/.test(pendingTab.trim()), pendingTab);
    const card = await ap.locator(`[data-testid='admin-user-${applicant}']`).innerText();
    check("4b. contact details masked", card.includes("a•••@contoh.id") && card.includes(`6281 •••• ${String(stamp).slice(-4)}`) && !card.includes("applicant"), card.replace(/\n/g, " | "));
    await shot(ap, "6-admin");
    await measure(ap, "admin");
    await ap.locator(`[data-testid='admin-reject-${applicant}']`).click();
    check("4c. reject sheet", (await ap.locator("[role='dialog']").innerText()).includes("Tolak Dewi Lestari?"));
    await ap.locator("[data-testid='admin-reject-reason']").fill("Nomor HP tidak aktif.");
    await shot(ap, "7-reject-sheet");
    await ap.locator("[data-testid='admin-reject-confirm']").click();
    await ap.locator(`[data-testid='admin-user-${applicant}']`).waitFor({ state: "detached", timeout: 10000 });
    const row = sql(`SELECT approval_status, rejection_reason FROM users WHERE id='${applicant}'`)[0];
    check("4d. rejected with the reason", row[0] === "rejected" && row[1] === "Nomor HP tidak aktif.", JSON.stringify(row));
    check("4e. no window.confirm/prompt", nativeDialogs === 0, String(nativeDialogs));

    // ── 5. Notifikasi ────────────────────────────────────────────────────
    sql(`INSERT INTO notifications (workspace_id, user_id, type, payload) VALUES
         ('${ws}','${adminId}','caregiver_pin_locked','{"caregiver_id":"${applicant}","caregiver_name":"Sari"}'::jsonb),
         ('${ws}','${adminId}','caregiver_new_device','{"caregiver_id":"${applicant}","caregiver_name":"Sari","device":"Samsung A15","signed_in_at":"2026-12-06T07:05:00Z"}'::jsonb)`);
    sql(`UPDATE notifications SET read_at=now() WHERE user_id='${adminId}' AND type='caregiver_new_device'`);
    await ap.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    await ap.locator("[data-testid='notification-bell']").click();
    const sheet = await ap.locator("[role='dialog']").innerText();
    check("5a. sheet with unread count", sheet.includes("Notifikasi") && sheet.includes("1 belum dibaca"));
    check("5b. Tim copy, not Kelola Tim Perawat", sheet.includes("halaman Tim") && !sheet.includes("Kelola Tim Perawat"));
    check("5c. unread item marked", (await ap.locator("[data-testid^='notification-'][data-unread]").count()) === 1);
    await shot(ap, "8-notifications");
    await ap.locator("[data-testid='notification-mark-all']").click();
    await ap.waitForTimeout(1000);
    check("5d. mark all read", sql(`SELECT count(*) FROM notifications WHERE user_id='${adminId}' AND read_at IS NULL`)[0][0] === "0");

    const wide = widths.filter(([, w]) => w > VIEWPORT.width);
    check("6a. no horizontal scroll at 360px", wide.length === 0, JSON.stringify(wide));
    check("6b. no page errors", pageErrors.length === 0, pageErrors.join(" | "));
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
