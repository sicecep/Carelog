// Undang pengasuh v2 (docs/design/invite-and-edit.md §1) at 360px.
//
//   1. Step 1: "Langkah 1 dari 3 · Siapa · sisa n dari max"; name required;
//      no phone opens the username field and asks for one of the two
//   2. Step 2: recipient cards, at least one
//   3. A failed create shows the summary and "Coba lagi"; the retry lands on
//      step 3 with WhatsApp, Salin tautan and "akan merawat …"
//   4. The invite stores the recipients; Tim lists it as pending
//   5. Typed name + close → "Buang undangan ini?" (Lanjutkan keeps it)
//   6. No active recipients → two steps
//   7. Plan full → "Tim sudah penuh"
//   8. 56px targets, no horizontal scroll, no page errors
//
// Run: node scripts/e2e-invite-sheet.cjs   (E2E_SHOTS=dir saves screenshots)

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
  const pageErrors = [];

  try {
    const email = `invowner${stamp}@carelog.test`;
    const owner = await signIn(browser, email, { viewport: VIEWPORT });
    const page = owner.page;
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: WEB });
    page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
    const ownerId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${email}')`)[0][0];
    const ws = sql(`SELECT workspace_id FROM workspace_members WHERE user_id='${ownerId}'`)[0][0];
    sql(`UPDATE workspaces SET plan='starter' WHERE id='${ws}'`);
    const addRecipient = (name, type) =>
      sql(`INSERT INTO care_recipients (workspace_id, full_name, care_type, date_of_birth, enabled_modules, created_by)
           VALUES ('${ws}','${name}','${type}', (now() - interval '3 years')::date, '["meal"]'::jsonb,'${ownerId}') RETURNING id`)[0][0];
    const budi = addRecipient(`Budi ${stamp}`, "child");
    const siti = addRecipient(`Siti ${stamp}`, "child");

    const dialog = page.locator("[role='dialog']");
    const step = page.locator("[data-testid='invite-step']");
    const next = page.locator("[data-testid='invite-next']");
    const shot = async (name) => {
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
    };
    const openSheet = async () => {
      await page.goto(`${WEB}/id/careteam`, { waitUntil: "networkidle" });
      await page.locator("[data-testid='team-invite']").click();
      await dialog.waitFor();
    };

    // ── 1. Step 1 ────────────────────────────────────────────────────────
    await openSheet();
    check("1a. step label with quota", (await step.innerText()) === "Langkah 1 dari 3 · Siapa · sisa 10 dari 10", await step.innerText());
    await next.click();
    check("1b. name required", (await dialog.innerText()).includes("Nama pengasuh wajib diisi."));
    await page.locator("#invite-name").fill("Mbak Yuni");
    await next.click();
    check("1c. no phone → username field + hint",
      (await page.locator("[data-testid='invite-username']").count()) === 1 &&
        (await dialog.innerText()).includes("Isi nomor WhatsApp atau nama pengguna"));
    await page.getByRole("button", { name: /Pakai mbak\.yuni/ }).click().catch(() => {});
    const uname = `yuni.${stamp}`;
    await page.locator("[data-testid='invite-username']").fill(uname);
    await page.locator("#invite-username-status").getByText("Tersedia").waitFor({ timeout: 10000 });
    await shot("1-who");
    await next.click();

    // ── 2. Step 2 ────────────────────────────────────────────────────────
    check("2a. step 2 label", (await step.innerText()) === "Langkah 2 dari 3 · Untuk siapa");
    check("2b. heading names the invitee", (await dialog.innerText()).includes("Mbak Yuni akan merawat siapa?"));
    check("2c. card subtitle", (await page.locator(`[data-testid='invite-recipient-${budi}']`).innerText()).includes("Anak · 3 tahun"));
    await next.click();
    check("2d. at least one", (await dialog.innerText()).includes("Pilih minimal satu penerima."));
    await page.locator(`[data-testid='invite-recipient-${budi}']`).click();
    await page.locator(`[data-testid='invite-recipient-${siti}']`).click();
    check("2e. picked cards pressed",
      (await page.locator(`[data-testid='invite-recipient-${siti}']`).getAttribute("aria-pressed")) === "true");
    await shot("2-for");

    // ── 3. Failed create, then ready ─────────────────────────────────────
    await page.route("**/api/v1/invitations", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()), { times: 1 });
    await next.click();
    await page.locator("[data-testid='invite-failed']").waitFor({ timeout: 10000 });
    const failText = await dialog.innerText();
    check("3a. failure banner + summary",
      failText.includes("Undangan belum dibuat") && failText.includes("Mbak Yuni") && failText.includes(uname) && /Budi \d+, Siti/.test(failText));
    await shot("4-failed");
    await page.locator("[data-testid='invite-retry']").click();
    await page.locator("[data-testid='invite-ready']").waitFor({ timeout: 10000 });
    const ready = await dialog.innerText();
    check("3b. ready title", ready.includes("Undangan untuk Mbak Yuni siap"));
    check("3c. WhatsApp + Salin tautan",
      (await page.locator("[data-testid='invite-whatsapp']").count()) === 1 && (await page.locator("[data-testid='invite-copy']").count()) === 1);
    check("3d. info names the recipients", /akan merawat Budi \d+ & Siti \d+/.test(ready));
    await page.locator("[data-testid='invite-copy']").click();
    const clip = await page.evaluate(() => navigator.clipboard.readText()).catch(() => "");
    check("3e. Salin tautan copies the invite link", clip.includes("/invite/"), clip.slice(0, 60));
    await shot("3-ready");

    // ── 4. Stored and listed ─────────────────────────────────────────────
    const inv = sql(`SELECT id FROM invitations WHERE workspace_id='${ws}' AND revoked_at IS NULL`);
    check("4a. one invite", inv.length === 1);
    check("4b. it stores both recipients",
      sql(`SELECT count(*) FROM invitation_recipients WHERE invitation_id='${inv[0][0]}'`)[0][0] === "2");
    await page.locator("[data-testid='invite-done']").click();
    await page.locator(`[data-testid='team-invite-${inv[0][0]}']`).waitFor({ timeout: 10000 });
    check("4c. Tim lists it as pending", true);

    // ── 5. Discard ───────────────────────────────────────────────────────
    await openSheet();
    await page.locator("#invite-name").fill("Bu Ani");
    await page.keyboard.press("Escape");
    check("5a. Buang undangan ini?", (await dialog.innerText()).includes("Buang undangan ini?"));
    await page.locator("[data-testid='invite-discard-keep']").click();
    check("5b. Lanjutkan keeps the name", (await page.locator("#invite-name").inputValue()) === "Bu Ani");
    await page.keyboard.press("Escape");
    await page.locator("[data-testid='invite-discard-confirm']").click();
    await dialog.waitFor({ state: "detached" });
    check("5c. Buang closes", true);

    // ── 6. No recipients ─────────────────────────────────────────────────
    sql(`UPDATE care_recipients SET is_active=false WHERE workspace_id='${ws}'`);
    await openSheet();
    check("6a. two steps", (await step.innerText()).startsWith("Langkah 1 dari 2"), await step.innerText());
    await page.locator("#invite-name").fill("Bu Ani");
    await page.locator("#invite-phone").fill("081234567890");
    await next.click();
    await page.locator("[data-testid='invite-ready']").waitFor({ timeout: 10000 });
    check("6b. straight to Kirim, assign later",
      (await step.innerText()).startsWith("Langkah 2 dari 2") && (await dialog.innerText()).includes("Tugaskan Bu Ani ke penerima nanti"));
    await page.locator("[data-testid='invite-done']").click();

    // ── 7. Plan full ─────────────────────────────────────────────────────
    sql(`UPDATE workspaces SET plan='free' WHERE id='${ws}'`);
    for (let i = 0; i < 3; i++) {
      const id = sql(`INSERT INTO users (email, full_name) VALUES ('invcg${i}${stamp}@carelog.test','Pengasuh ${i}') RETURNING id`)[0][0];
      sql(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES ('${ws}','${id}','caregiver', now())`);
    }
    await openSheet();
    const full = await dialog.innerText();
    check("7a. Tim sudah penuh", full.includes("Tim sudah penuh") && full.includes("Paket Gratis mencakup 3 pengasuh"));
    await shot("5-full");
    await page.keyboard.press("Escape");

    // ── 8. Targets, width, errors ────────────────────────────────────────
    sql(`UPDATE workspaces SET plan='pro' WHERE id='${ws}'`);
    sql(`UPDATE care_recipients SET is_active=true WHERE workspace_id='${ws}'`);
    await openSheet();
    const small = await dialog.locator("button, a").evaluateAll(
      (els, min) =>
        els
          .map((e) => ({ t: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 24), r: e.getBoundingClientRect() }))
          .filter((x) => x.r.width > 0 && x.r.height < min)
          .map((x) => `${x.t}:${Math.round(x.r.height)}`),
      TOUCH_TARGET_PX
    );
    check("8a. controls ≥56px tall", small.length === 0, small.join(", "));
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    check("8b. no horizontal scroll at 360px", width <= VIEWPORT.width, `${width}px`);
    check("8c. no page errors", pageErrors.length === 0, pageErrors.join(" | "));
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
