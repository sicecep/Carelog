// Page 10 brand v2 (docs/design/signin-akun-onboarding.md) at 360px.
//
//   1. Sign-in choice: illustration, headline, two pill buttons, Daftar
//   2. Pengelola: wrong credentials → banner + password field in error
//   3. Invite claim: "{inviter} mengundang Anda", "Gabung ke …", "Anda akan
//      merawat …"; Lanjut buat PIN → choose/confirm → signed in and assigned
//   4. Pengasuh sign-in: identity card masked, 64px round keys, wrong PIN,
//      locked banner
//   5. Onboarding: "Selamat datang, {name}", care-type tiles, modules
//      preselected, profile created
//   6. Akun pengelola: profile card, grouped rows, theme sheet updates the
//      row, plan usage, workspace sheet saves
//   7. Akun pengasuh: Pengingat / Tampilan / Akun saya; Ganti PIN (wrong
//      current PIN refused, then the new PIN signs in)
//   8. No horizontal scroll, no page errors
//
// Run: node scripts/e2e-signin-akun.cjs   (E2E_SHOTS=dir saves screenshots)

const path = require("node:path");
const { chromium } = require("./lib/playwright.cjs");
const { sql, signIn } = require("./lib/e2e-auth.cjs");

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const SHOTS = process.env.E2E_SHOTS || "";
const VIEWPORT = { width: 360, height: 780 };
const PIN = "284917";
const NEW_PIN = "730264";
const results = [];
function check(name, passed, detail = "") {
  results.push({ name, passed });
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  :: ${detail}` : ""}`);
}

async function typePin(page, pin) {
  for (const d of pin) await page.locator(`button[aria-label='${d}']`).first().click();
}

async function main() {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const stamp = Date.now();
  const pageErrors = [];
  const watch = (p) => p.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
  const shot = async (p, name) => {
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  };
  const noScroll = async (p, label) => {
    const w = await p.evaluate(() => document.documentElement.scrollWidth);
    if (w > VIEWPORT.width) check(`8. no horizontal scroll (${label})`, false, `${w}px`);
  };

  try {
    // ── 1. Choice ────────────────────────────────────────────────────────
    const anon = await browser.newContext({ viewport: VIEWPORT });
    const login = await anon.newPage();
    watch(login);
    await login.goto(`${WEB}/id/login`, { waitUntil: "networkidle" });
    const choice = await login.locator("main").innerText();
    check("1a. headline + hint", choice.includes("Lebih dekat di setiap momen") && choice.includes("Pilih cara masuk."));
    check("1b. two pills", (await login.locator("[data-testid='login-role-caregiver']").count()) === 1 &&
      (await login.locator("[data-testid='login-role-owner']").innerText()).includes("Saya pengelola / keluarga"));
    check("1c. illustration, no Google", (await login.locator("header img").count()) === 1 && !(await login.innerText("body")).includes("Google"));
    await shot(login, "1-choice");
    await noScroll(login, "choice");

    // ── 2. Pengelola, wrong credentials ──────────────────────────────────
    await login.locator("[data-testid='login-role-owner']").click();
    check("2a. owner title + switch back", (await login.locator("main").innerText()).includes("Masuk sebagai pengelola") &&
      (await login.locator("[data-testid='login-switch-role']").count()) === 1);
    await login.locator("#owner-identifier").fill(`nobody${stamp}@carelog.test`);
    await login.locator("input[name='password']").fill("salah-sekali-123");
    await login.locator("form button[type='submit']").click();
    await login.locator("main [role='alert']").waitFor({ timeout: 10000 });
    check("2b. banner + password in error",
      (await login.locator("main [role='alert']").innerText()).includes("Email/nomor HP atau kata sandi salah.") &&
        (await login.locator("input[name='password']").getAttribute("aria-invalid")) === "true",
      `${await login.locator("main [role='alert']").innerText()} | invalid=${await login.locator("input[name='password']").getAttribute("aria-invalid")}`);
    await login.waitForTimeout(300);
    await shot(login, "2-owner-wrong");
    await login.locator("[data-testid='login-switch-role']").click();

    // ── Owner with a workspace, recipients and an invite ─────────────────
    const ownerEmail = `p10owner${stamp}@carelog.test`;
    const owner = await signIn(browser, ownerEmail, { viewport: VIEWPORT });
    watch(owner.page);
    const ownerId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${ownerEmail}')`)[0][0];
    sql(`UPDATE users SET full_name='Rina Pemilik' WHERE id='${ownerId}'`);
    const ws = sql(`SELECT workspace_id FROM workspace_members WHERE user_id='${ownerId}'`)[0][0];
    sql(`UPDATE workspaces SET name='Keluarga ${stamp}', plan='starter' WHERE id='${ws}'`);
    const budi = sql(`INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by)
         VALUES ('${ws}','Budi','child','["meal"]'::jsonb,'${ownerId}') RETURNING id`)[0][0];
    const uname = `sari.${String(stamp).slice(-7)}`;
    // The magic link lands on WEB_BASE_URL; fetch from the scratch web.
    await owner.page.goto(`${WEB}/id/careteam`, { waitUntil: "networkidle" });
    const claimUrl = await owner.page.evaluate(
      async ({ ws, budi, uname }) => {
        const r = await fetch("/api/v1/invitations", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Workspace-ID": ws },
          credentials: "include",
          body: JSON.stringify({ invitee_name: "Sari", role: "caregiver", username: uname, recipient_ids: [budi] }),
        });
        const body = await r.json();
        return body.data?.claim_url ?? `ERR ${r.status} ${JSON.stringify(body).slice(0, 200)}`;
      },
      { ws, budi, uname }
    );
    if (!claimUrl.includes("/invite/")) throw new Error(`invite create failed: ${claimUrl}`);
    const token = claimUrl.split("/invite/")[1];

    // ── 3. Invite claim ──────────────────────────────────────────────────
    const cgCtx = await browser.newContext({ viewport: VIEWPORT });
    const cg = await cgCtx.newPage();
    watch(cg);
    await cg.goto(`${WEB}/id/invite/${token}`, { waitUntil: "networkidle" });
    await cg.locator("[data-testid='invite-card']").waitFor({ timeout: 10000 });
    const cardText = await cg.locator("[data-testid='invite-card']").innerText();
    check("3a. inviter + workspace", cardText.includes("Rina mengundang Anda") && cardText.includes(`Gabung ke Keluarga ${stamp}`));
    check("3b. recipients", cardText.includes("Anda akan merawat Budi sebagai pengasuh."));
    check("3c. step 1 + username", (await cg.locator("main").innerText()).includes("Langkah 1 dari 2") &&
      (await cg.locator("[data-testid='invite-username']").innerText()).includes(uname));
    await shot(cg, "3-invite");
    await noScroll(cg, "invite");
    await cg.locator("button[type='submit']", { hasText: "Lanjut buat PIN" }).click();
    await typePin(cg, PIN);
    await cg.getByText("Masukkan sekali lagi").waitFor();
    await typePin(cg, PIN);
    await cg.waitForURL("**/dashboard", { timeout: 15000 });
    const cgId = sql(`SELECT id FROM users WHERE username='${uname}'`)[0][0];
    check("3d. claimed and assigned to Budi",
      sql(`SELECT count(*) FROM caregiver_assignments WHERE caregiver_id='${cgId}' AND recipient_id='${budi}' AND is_active`)[0][0] === "1");

    // ── 4. Pengasuh sign-in ──────────────────────────────────────────────
    const pinCtx = await browser.newContext({ viewport: VIEWPORT });
    const pl = await pinCtx.newPage();
    watch(pl);
    await pl.goto(`${WEB}/id/login?role=caregiver`, { waitUntil: "networkidle" });
    check("4a. caregiver title", (await pl.locator("main").innerText()).includes("Masuk sebagai pengasuh"));
    await pl.locator("#caregiver-identifier").fill("081234567890");
    await pl.locator("form button[type='submit']").click();
    const identity = await pl.locator("[data-testid='pin-identity']").innerText();
    check("4b. identity card masks the phone", identity.includes("0812 •••• 7890") && identity.includes("Ganti"));
    const key = await pl.locator("button[aria-label='5']").boundingBox();
    check("4c. 64px round keys", !!key && Math.round(key.width) === 64 && Math.round(key.height) === 64, JSON.stringify(key));
    await shot(pl, "4-pin");
    await noScroll(pl, "pin");
    await pl.locator("[data-testid='pin-identity'] button").click();
    await pl.locator("#caregiver-identifier").fill(uname);
    await pl.locator("form button[type='submit']").click();
    await typePin(pl, "111111".replace(/1/g, "9"));
    await pl.getByText("Nomor/nama pengguna atau PIN salah.").waitFor({ timeout: 10000 });
    check("4d. wrong PIN message", true);
    sql(`UPDATE user_pins SET locked_until = now() + interval '1 hour' WHERE user_id='${cgId}'`);
    await typePin(pl, PIN);
    await pl.locator("[data-testid='pin-locked']").waitFor({ timeout: 10000 });
    check("4e. locked banner", (await pl.locator("[data-testid='pin-locked']").innerText()).includes("Akun dikunci sementara"));
    await shot(pl, "4b-locked");
    sql(`UPDATE user_pins SET locked_until = NULL, failed_count = 0 WHERE user_id='${cgId}'`);

    // ── 5. Onboarding ────────────────────────────────────────────────────
    const newEmail = `p10new${stamp}@carelog.test`;
    const fresh = await signIn(browser, newEmail, { viewport: VIEWPORT });
    watch(fresh.page);
    const freshId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${newEmail}')`)[0][0];
    sql(`UPDATE users SET full_name='Dewi Lestari' WHERE id='${freshId}'`);
    const fp = fresh.page;
    await fp.goto(`${WEB}/id/onboarding`, { waitUntil: "networkidle" });
    await fp.getByText("Selamat datang, Dewi").waitFor({ timeout: 10000 });
    check("5a. welcome names the owner + 3 steps", (await fp.locator("[data-testid='onboarding-welcome'] li").count()) === 3);
    await shot(fp, "5-welcome");
    await fp.locator("[data-testid='onboarding-start']").click();
    check("5b. step 1 of 2", (await fp.locator("[data-testid='onboarding-step']").innerText()) === "Langkah 1 dari 2");
    await fp.locator("#onboarding-name").fill("Nenek Sri");
    await fp.locator("[data-testid='care-type-elderly']").click();
    check("5c. tile shows name + age range", (await fp.locator("[data-testid='care-type-elderly']").innerText()).includes("60+ tahun"));
    await shot(fp, "6-who");
    await noScroll(fp, "onboarding");
    await fp.locator("[data-testid='onboarding-next']").click();
    const pressed = await fp.locator("[data-testid^='module-'][aria-pressed='true']").count();
    check("5d. modules preselected", pressed > 0, `${pressed}`);
    await fp.locator("[data-testid='onboarding-submit']").click();
    await fp.waitForURL("**/dashboard", { timeout: 15000 });
    check("5e. profile created", sql(`SELECT count(*) FROM care_recipients WHERE created_by='${freshId}' AND full_name='Nenek Sri'`)[0][0] === "1");

    // ── 6. Akun pengelola ────────────────────────────────────────────────
    const op = owner.page;
    await op.goto(`${WEB}/id/settings`, { waitUntil: "networkidle" });
    const prof = await op.locator("[data-testid='akun-profile']").innerText();
    check("6a. profile card", prof.includes("Rina Pemilik") && prof.includes(`Pengelola · Keluarga ${stamp}`) && /p•••@carelog\.test/.test(prof), prof.replace(/\n/g, " | "));
    const lists = await op.locator("[data-testid='akun-lists']").innerText();
    check("6b. owner groups", ["Akun saya", "Tampilan", "Ruang kerja"].every((g) => lists.includes(g)) && !lists.includes("Ganti PIN"));
    check("6c. plan usage on the row", (await op.locator("[data-testid='akun-plan']").innerText()).includes("Starter · 1/10"));
    await shot(op, "7-akun-owner");
    await noScroll(op, "akun");
    await op.locator("[data-testid='akun-theme']").click();
    await op.locator("[data-testid='appearance-system']").click();
    await op.keyboard.press("Escape");
    check("6d. theme row follows the sheet", (await op.locator("[data-testid='akun-theme']").innerText()).includes("Ikuti HP"));
    await op.locator("[data-testid='akun-plan']").click();
    check("6e. plan sheet usage", (await op.locator("[data-testid='akun-plan-sheet']").innerText()).includes("1 dari 5"));
    await op.keyboard.press("Escape");
    await op.locator("[data-testid='akun-ws-name']").click();
    await op.locator("#ws-name").fill(`Rumah ${stamp}`);
    await op.locator("[data-testid='workspace-save']").click();
    await op.waitForTimeout(1500);
    check("6f. workspace sheet saves", sql(`SELECT name FROM workspaces WHERE id='${ws}'`)[0][0] === `Rumah ${stamp}`);

    // ── 7. Akun pengasuh + Ganti PIN ─────────────────────────────────────
    await cg.goto(`${WEB}/id/settings`, { waitUntil: "networkidle" });
    const cgLists = await cg.locator("[data-testid='akun-lists']").innerText();
    check("7a. caregiver groups", ["Pengingat", "Tampilan", "Akun saya", "Ganti PIN", "Keluar"].every((g) => cgLists.includes(g)) && !cgLists.includes("Ruang kerja"));
    await shot(cg, "8-akun-caregiver");
    await cg.locator("[data-testid='akun-pin']").click();
    await typePin(cg, "999999");
    await typePin(cg, NEW_PIN);
    await typePin(cg, NEW_PIN);
    await cg.getByText("PIN sekarang salah. Coba lagi.").waitFor({ timeout: 10000 });
    check("7b. wrong current PIN refused", true);
    await shot(cg, "9-pin-wrong");
    await typePin(cg, PIN);
    await typePin(cg, NEW_PIN);
    await typePin(cg, NEW_PIN);
    await cg.waitForSelector("[data-sonner-toast][data-type='success']", { timeout: 10000 });
    const loginStatus = await pl.evaluate(
      async ({ uname, pin }) =>
        (await fetch("/api/v1/auth/pin/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ identifier: uname, pin }) })).status,
      { uname, pin: NEW_PIN }
    );
    check("7c. new PIN signs in", loginStatus === 200, String(loginStatus));

    check("8. no page errors", pageErrors.length === 0, pageErrors.join(" | "));
    if (!results.some((r) => r.name.startsWith("8. no horizontal"))) check("8. no horizontal scroll at 360px", true);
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
