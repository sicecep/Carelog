// The invite's phone is not asked for twice (claim page, approved mockups
// A and B, 2026-12-24) at 360px.
//
//   1. The owner invites with a phone: the claim page shows it masked
//      ("0811-••••-1234"), never the full number, and has no phone field
//   2. "Lanjut buat PIN" with nothing typed: the account gets the invite's
//      phone, and the invite no longer holds it
//   3. "Ganti nomor" shows an empty field and "Pakai nomor dari undangan";
//      the link brings the masked number back; a typed number wins
//   4. An invite with a phone that is not a phone answers 400
//   5. 56px targets, no horizontal scroll, no page errors
//
// Run: node scripts/e2e-invite-phone.cjs   (E2E_SHOTS=dir saves light and
// dark screenshots).

const path = require("node:path");
const { chromium } = require("./lib/playwright.cjs");
const { sql, signIn } = require("./lib/e2e-auth.cjs");

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const SHOTS = process.env.E2E_SHOTS || "";
const VIEWPORT = { width: 360, height: 780 };
const TOUCH_TARGET_PX = 56;
const PIN = "284917";

const results = [];
function check(name, passed, detail = "") {
  results.push({ name, passed });
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  :: ${detail}` : ""}`);
}

function uniquePhone(suffix) {
  return `+62811${String(Date.now()).slice(-8)}${suffix}`;
}
// "+6281112345678" → "0811-••••-5678", as the API masks it.
function masked(e164) {
  const local = `0${e164.slice(3)}`;
  return `${local.slice(0, 4)}-••••-${local.slice(-4)}`;
}

async function main() {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const stamp = Date.now();
  const pageErrors = [];

  // The theme cookie applies on load, so dark needs a reload; `reopen`
  // brings back the state being shot (e.g. after "Ganti nomor").
  const shot = async (page, name, reopen = async () => {}) => {
    if (!SHOTS) return;
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
    for (const [scheme, cookie] of [["dark", true], ["light", false]]) {
      if (cookie) await page.context().addCookies([{ name: "cl_appearance", value: "system", url: WEB }]);
      else await page.context().clearCookies({ name: "cl_appearance" });
      await page.emulateMedia({ colorScheme: scheme });
      await page.reload({ waitUntil: "networkidle" });
      await reopen();
      if (scheme === "dark") await page.screenshot({ path: path.join(SHOTS, `${name}-dark.png`) });
    }
  };
  const layout = async (page, label) => {
    const small = await page.evaluate((min) =>
      [...document.querySelectorAll("main a, main button, main input, form a, form button, form input")]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && (r.height < min || r.width < min);
        })
        .map((el) => `${el.tagName}.${el.getAttribute("data-testid") || el.textContent.trim().slice(0, 20)} ${Math.round(el.getBoundingClientRect().height)}`),
    TOUCH_TARGET_PX);
    check(`5. ${label}: touch targets`, small.length === 0, small.join(", "));
    const scroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`5. ${label}: no horizontal scroll`, scroll <= 0, `${scroll}px`);
  };

  try {
    const ownerEmail = `invphone${stamp}@carelog.test`;
    const owner = await signIn(browser, ownerEmail, { viewport: VIEWPORT });
    const ownerId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${ownerEmail}')`)[0][0];
    sql(`UPDATE users SET full_name='Rina Pemilik' WHERE id='${ownerId}'`);
    const ws = sql(`SELECT workspace_id FROM workspace_members WHERE user_id='${ownerId}'`)[0][0];
    await owner.page.goto(`${WEB}/id/dashboard`);
    const invite = (phone) =>
      owner.page.evaluate(async ([w, p]) => {
        const res = await fetch("/api/v1/invitations", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Workspace-ID": w },
          credentials: "include",
          body: JSON.stringify({ invitee_name: "Bu Sari", role: "caregiver", phone: p }),
        });
        const body = await res.json().catch(() => ({}));
        return { status: res.status, token: (body.data?.claim_url || "").split("/invite/")[1] || "", id: body.data?.id };
      }, [ws, phone]);

    const claim = async (token, enterPhone) => {
      const ctx = await browser.newContext({ viewport: VIEWPORT });
      const page = await ctx.newPage();
      page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
      await page.goto(`${WEB}/id/invite/${token}`, { waitUntil: "networkidle" });
      await enterPhone(page);
      await page.click('button[type="submit"]');
      await page.waitForSelector('button[aria-label="1"]', { timeout: 10000 });
      for (const d of PIN) await page.click(`button[aria-label="${d}"]`);
      await page.waitForTimeout(300);
      for (const d of PIN) await page.click(`button[aria-label="${d}"]`);
      await page.waitForURL("**/dashboard", { timeout: 15000 }).catch(() => {});
      return { page, ctx };
    };

    // ── 1–2. Masked, nothing typed ──────────────────────────────────────
    const p1 = uniquePhone("1");
    const inv1 = await invite(p1);
    check("1. invite created", inv1.status === 201 && inv1.token !== "", String(inv1.status));
    const first = await claim(inv1.token, async (page) => {
      const hint = await page.innerText("[data-testid='invite-phone-hint']").catch(() => "");
      check("1a. phone shown masked", hint.includes(masked(p1)), hint);
      const body = await page.innerText("body");
      check("1b. full phone not on the page", !body.includes(p1.slice(3)) && !body.includes(`0${p1.slice(3)}`));
      check("1c. no phone field", (await page.locator("#phone").count()) === 0);
      await shot(page, "invite-A-masked");
      await layout(page, "masked");
    });
    check("2a. reaches the dashboard", first.page.url().includes("/dashboard"), first.page.url());
    check("2b. account has the invite's phone", sql(`SELECT count(*) FROM users WHERE phone='${p1}'`)[0][0] === "1");
    check("2c. invite no longer holds the phone", sql(`SELECT invitee_phone IS NULL FROM invitations WHERE id='${inv1.id}'`)[0][0] === "t");
    await first.ctx.close();

    // ── 3. Ganti nomor ──────────────────────────────────────────────────
    const p2 = uniquePhone("2");
    const typed = uniquePhone("3");
    const inv2 = await invite(p2);
    const second = await claim(inv2.token, async (page) => {
      await page.click("[data-testid='invite-phone-change']");
      check("3a. empty phone field", (await page.inputValue("#phone")) === "");
      check("3b. link back names the invite's number",
        (await page.innerText("[data-testid='invite-phone-use-invite']")).includes(masked(p2)));
      await shot(page, "invite-B-change", () => page.click("[data-testid='invite-phone-change']"));
      await layout(page, "change");
      await page.click("[data-testid='invite-phone-use-invite']");
      check("3c. link back shows the masked number", (await page.innerText("[data-testid='invite-phone-hint']")).includes(masked(p2)));
      await page.click("[data-testid='invite-phone-change']");
      await page.fill("#phone", `0${typed.slice(3)}`);
    });
    check("3d. typed phone wins", sql(`SELECT count(*) FROM users WHERE phone='${typed}'`)[0][0] === "1" &&
      sql(`SELECT count(*) FROM users WHERE phone='${p2}'`)[0][0] === "0");
    await second.ctx.close();

    // ── 4. Not a phone ──────────────────────────────────────────────────
    check("4. invite with a bad phone answers 400", (await invite("telepon saya")).status === 400);
  } catch (e) {
    check("no exception", false, String(e).slice(0, 300));
  } finally {
    check("5. no page errors", pageErrors.length === 0, pageErrors.join(" | "));
    await browser.close();
  }
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main();
