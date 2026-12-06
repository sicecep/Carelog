// Tim brand v2 (docs/design/tim.md) at 360px.
//
//   1. Owner alone: "{n} dari {max} pengasuh · paket" and the empty-team card
//   2. Owner with a team: PIN reset card, rows with "Merawat …", lock tag,
//      pending invitation card
//   3. Member sheet: Buka kunci, role chips save at once, username Ubah
//   4. Keluarkan: confirm step (no window.confirm), Batal keeps, Keluarkan removes
//   5. Invitation ⋯: Kirim ulang makes a new code and revokes the old one;
//      Batalkan undangan with a confirm step
//   6. Caregiver: read-only rows, no Undang, no lock tags, no invitations
//   7. 56px targets, no horizontal scroll, no page errors
//
// Run: node scripts/e2e-tim.cjs   (E2E_SHOTS=dir saves screenshots)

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
  const userId = (email) => sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${email}')`)[0][0];

  try {
    const ownerEmail = `timowner${stamp}@carelog.test`;
    const owner = await signIn(browser, ownerEmail, { viewport: VIEWPORT });
    const page = owner.page;
    page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
    const ownerId = userId(ownerEmail);
    const ws = sql(`SELECT workspace_id FROM workspace_members WHERE user_id='${ownerId}'`)[0][0];
    sql(`UPDATE users SET full_name='Rina Pemilik' WHERE id='${ownerId}'`);
    const shot = async (p, name, full = false) => {
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: full });
    };
    const open = async () => {
      await page.goto(`${WEB}/id/careteam`, { waitUntil: "networkidle" });
      await page.locator("[data-testid='team-members']").waitFor();
    };

    // ── 1. Owner alone ───────────────────────────────────────────────────
    await open();
    const sub = await page.locator("[data-testid='team-subtitle']").innerText();
    check("1a. quota subtitle", /0 dari 3 pengasuh · paket/.test(sub), sub);
    check("1b. empty-team card", (await page.locator("[data-testid='team-empty']").count()) === 1);
    check("1c. owner row says Semua penerima", (await page.locator("[data-testid='team-members']").innerText()).includes("Semua penerima"));
    await shot(page, "4-empty");

    // ── 2. A team ────────────────────────────────────────────────────────
    const cgEmail = `timcg${stamp}@carelog.test`;
    const cg = await signIn(browser, cgEmail, { viewport: VIEWPORT });
    cg.page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
    const cgId = userId(cgEmail);
    const viewerEmail = `timviewer${stamp}@carelog.test`;
    await (await signIn(browser, viewerEmail, { viewport: VIEWPORT })).context?.close?.();
    const viewerId = userId(viewerEmail);
    for (const [id, role, name] of [[cgId, "caregiver", "Sari Wulandari"], [viewerId, "viewer", "Dodi Pratama"]]) {
      sql(`DELETE FROM workspace_members WHERE user_id='${id}'`);
      sql(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES ('${ws}','${id}','${role}', now())`);
      sql(`UPDATE users SET full_name='${name}' WHERE id='${id}'`);
    }
    sql(`INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by)
         VALUES ('${ws}','Budi ${stamp}','child','["meal"]'::jsonb,'${ownerId}')`);
    const rec = sql(`SELECT id FROM care_recipients WHERE full_name='Budi ${stamp}'`)[0][0];
    sql(`INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id) VALUES ('${ws}','${rec}','${cgId}')`);
    sql(`INSERT INTO user_pins (user_id, pin_hash, failed_count, locked_until) VALUES ('${cgId}','x',5, now() + interval '1 hour')
         ON CONFLICT (user_id) DO UPDATE SET locked_until = now() + interval '1 hour'`);
    sql(`INSERT INTO pin_reset_requests (user_id, workspace_id, device_hash, device_label, expires_at)
         VALUES ('${cgId}','${ws}', decode('00','hex'), 'HP Samsung', now() + interval '1 hour')`);
    const inviteRes = await page.evaluate(
      async ({ ws, name }) => {
        const r = await fetch("/api/v1/invitations", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Workspace-ID": ws },
          credentials: "include",
          body: JSON.stringify({ invitee_name: "Ani Lestari", role: "caregiver", username: name }),
        });
        return r.status;
      },
      { ws, name: `ani.${stamp}` }
    );
    check("2a. seeded an invitation", inviteRes === 201, String(inviteRes));

    await open();
    const body = await page.locator("main").innerText();
    check("2b. quota counts the caregiver", body.includes("1 dari 3 pengasuh"));
    check("2c. PIN reset card", body.includes("Sari Wulandari lupa PIN") && body.includes("HP Samsung"));
    const cgRow = page.locator(`[data-testid='team-member-${cgId}']`);
    const cgRowText = await cgRow.innerText();
    check("2d. caregiver row: Merawat + bergabung", /Merawat Budi · bergabung/.test(cgRowText), cgRowText.replace(/\n/g, " | "));
    check("2e. lock tag on the row", cgRowText.includes("Terkunci"));
    check("2f. viewer row line", (await page.locator(`[data-testid='team-member-${viewerId}']`).innerText()).includes("Bisa melihat laporan"));
    check("2g. invitation card", body.includes("Ani Lestari") && /Undangan pengasuh · kedaluwarsa/.test(body));
    check("2h. no empty card any more", (await page.locator("[data-testid='team-empty']").count()) === 0);
    await shot(page, "1-owner", true);

    // ── 3. Member sheet ──────────────────────────────────────────────────
    await cgRow.locator("button").click();
    const sheet = page.locator("[data-testid='member-sheet']");
    await sheet.waitFor();
    check("3a. locked banner", (await sheet.innerText()).includes("Terkunci karena terlalu sering salah PIN"));
    check("3b. Merawat lists the recipient", (await page.locator("[data-testid='member-cares-for']").innerText()).includes("Budi"));
    await shot(page, "2-sheet");
    await page.locator("[data-testid='member-unlock']").click();
    await page.waitForFunction(() => !document.querySelector("[data-testid='member-unlock']"), null, { timeout: 10000 });
    check("3c. unlock clears the lock",
      sql(`SELECT COALESCE(locked_until > now(), false) FROM user_pins WHERE user_id='${cgId}'`)[0][0] === "f");
    await page.locator("[data-testid='member-role-viewer']").click();
    await page.waitForTimeout(800);
    check("3d. role chip saves at once",
      sql(`SELECT role FROM workspace_members WHERE user_id='${cgId}'`)[0][0] === "viewer" &&
        (await page.locator("[data-testid='member-role-viewer']").getAttribute("aria-pressed")) === "true");
    await page.locator("[data-testid='member-role-caregiver']").click();
    await page.waitForTimeout(800);
    check("3e. and back", sql(`SELECT role FROM workspace_members WHERE user_id='${cgId}'`)[0][0] === "caregiver");
    await page.locator("[data-testid='member-username-edit']").click();
    await page.locator("[data-testid='member-username-input']").fill(`sari.${stamp}`);
    await page.locator("[data-testid='member-username-save']").click();
    await page.locator("[data-testid='member-username']").waitFor({ timeout: 10000 });
    check("3f. username saved", (await page.locator("[data-testid='member-username']").innerText()) === `sari.${stamp}`);
    await page.keyboard.press("Escape");
    check("3g. row lost the lock tag", !(await cgRow.innerText()).includes("Terkunci"));

    // ── 4. Remove ────────────────────────────────────────────────────────
    let nativeDialog = false;
    page.on("dialog", (d) => {
      nativeDialog = true;
      void d.dismiss();
    });
    const viewerRow = page.locator(`[data-testid='team-member-${viewerId}']`);
    await viewerRow.locator("button").click();
    await page.locator("[data-testid='member-remove']").click();
    const dialogText = await page.locator("[role='dialog']").innerText();
    check("4a. confirm step", dialogText.includes("Keluarkan Dodi Pratama dari tim?") && dialogText.includes("tetap tersimpan"));
    await shot(page, "3-remove");
    await page.getByRole("button", { name: "Batal" }).click();
    check("4b. Batal returns to the sheet", (await page.locator("[data-testid='member-sheet']").count()) === 1);
    await page.locator("[data-testid='member-remove']").click();
    await page.locator("[data-testid='member-remove-confirm']").click();
    await viewerRow.waitFor({ state: "detached", timeout: 10000 });
    check("4c. Keluarkan removes", sql(`SELECT count(*) FROM workspace_members WHERE user_id='${viewerId}' AND workspace_id='${ws}'`)[0][0] === "0");
    check("4d. no window.confirm", !nativeDialog);

    // ── 5. Invitation ⋯ ──────────────────────────────────────────────────
    await open();
    const oldInvite = sql(`SELECT id FROM invitations WHERE workspace_id='${ws}' AND revoked_at IS NULL`)[0][0];
    await page.locator(`[data-testid='team-invite-menu-${oldInvite}']`).click();
    await page.locator("[data-testid='team-invite-resend']").click();
    await shot(page, "5-resend");
    await page.locator("[data-testid='team-invite-resend-submit']").click();
    await page.locator("[data-testid='team-invite-whatsapp']").waitFor({ timeout: 10000 });
    const after = sql(`SELECT id, revoked_at IS NOT NULL, invitee_username FROM invitations WHERE workspace_id='${ws}' ORDER BY created_at`);
    check("5a. old invite revoked, new one keeps the username",
      after.length === 2 && after[0][0] === oldInvite && after[0][1] === "t" && after[1][1] === "f" && after[1][2] === `ani.${stamp}`,
      JSON.stringify(after));
    await page.keyboard.press("Escape");
    await page.waitForTimeout(800);
    const newInvite = after[after.length - 1][0];
    await page.locator(`[data-testid='team-invite-menu-${newInvite}']`).click();
    await page.locator("[data-testid='team-invite-revoke']").click();
    check("5b. revoke confirm", (await page.locator("[role='dialog']").innerText()).includes("Batalkan undangan Ani Lestari?"));
    await page.locator("[data-testid='team-invite-revoke-confirm']").click();
    await page.locator("[data-testid='team-invitations']").waitFor({ state: "detached", timeout: 10000 });
    check("5c. revoked, section hidden",
      sql(`SELECT count(*) FROM invitations WHERE workspace_id='${ws}' AND revoked_at IS NULL`)[0][0] === "0");

    // ── 6. Caregiver view ────────────────────────────────────────────────
    sql(`UPDATE user_pins SET locked_until = now() + interval '1 hour' WHERE user_id='${cgId}'`);
    await cg.page.goto(`${WEB}/id/careteam`, { waitUntil: "networkidle" });
    const cgBody = await cg.page.locator("main").innerText();
    check("6a. member subtitle", cgBody.includes("Orang yang ikut merawat"));
    check("6b. rows not tappable", (await cg.page.locator("[data-testid='team-members'] button").count()) === 0);
    check("6c. no Undang, no lock tag, no invitations",
      (await cg.page.locator("[data-testid='team-invite']").count()) === 0 && !cgBody.includes("Terkunci") && !cgBody.includes("Undangan tertunda"));
    check("6d. self marked (Anda)", cgBody.includes("Sari Wulandari (Anda)"));
    await shot(cg.page, "6-caregiver");

    // ── 7. Targets, width, errors ────────────────────────────────────────
    await open();
    const small = await page.locator("main button, main a").evaluateAll(
      (els, min) =>
        els
          .map((e) => ({ t: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 24), r: e.getBoundingClientRect() }))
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
