// OWN-004 (standing instructions) + OWN-005 (daily note) end-to-end.
//
// These shipped as a working API with an ORPHANED UI component — the audit
// caught that nothing imported ParentNotes, so an owner could never write an
// instruction and a caregiver could never read one. This proves the whole
// round trip in a real browser:
//
//   1. Owner sees the two instruction cards on the Profil tab
//   2. Owner saves a standing instruction + today's note from their sheets
//      -> persisted (DB); "Hapus instruksi" clears one
//   3. Reload shows the saved values (not a client-only illusion)
//   4. CAREGIVER reads both on the Linimasa banner, with no edit controls
//   5. Daily note is scoped to today's date (OWN-005: "today only")

const { chromium } = require("./lib/playwright.cjs");
const { sql, requestMagicLink, signIn } = require("./lib/e2e-auth.cjs");
const { execFileSync } = require("child_process");
const crypto = require("crypto");

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const API = process.env.E2E_API || "http://localhost:8080";


const results = [];
function check(name, passed, detail = "") {
  results.push({ name, passed });
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  :: ${detail}` : ""}`);
}




async function main() {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const stamp = Date.now();
  const OWNER = `notesowner${stamp}@carelog.test`;
  const CAREGIVER = `notescg${stamp}@carelog.test`;
  const STANDING = `Alergi kacang ${stamp}`;
  const DAILY = `Kontrol dokter jam 3 ${stamp}`;

  try {
    // ── Owner signs in, gets a workspace + recipient ──────────────────────
    const owner = await signIn(browser, OWNER);
    const wsRows = sql(
      `SELECT w.id FROM workspaces w
       JOIN workspace_members m ON m.workspace_id=w.id
       JOIN users u ON u.id=m.user_id
       WHERE LOWER(u.email)=LOWER('${OWNER}')`
    );
    check("0a. owner has a workspace", wsRows.length === 1, wsRows.map((r) => r[0]).join(","));
    const ws = wsRows[0][0];
    const uid = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${OWNER}')`)[0][0];

    const child = `Anak Notes ${stamp}`;
    sql(
      `INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by, is_active, created_at)
       VALUES ('${ws}', '${child}', 'child', '["meal"]'::jsonb, '${uid}', true, now())`
    );
    const rec = sql(`SELECT id FROM care_recipients WHERE full_name='${child}'`)[0][0];

    // ── 1. Owner sees the editor ─────────────────────────────────────────
    await owner.page.goto(`${WEB}/id/recipients/${rec}?tab=profile`, { waitUntil: "networkidle" });
    check("1a. owner sees the standing-instruction card",
      await owner.page.locator("[data-testid='instruction-card-standing']").isVisible().catch(() => false));
    check("1b. owner sees the today's-note card",
      await owner.page.locator("[data-testid='instruction-card-daily']").isVisible().catch(() => false));
    const heading = await owner.page.innerText("body");
    check("1c. section heading renders (no raw key)", heading.includes("Instruksi untuk pengasuh"));

    // ── 2. Owner saves both notes from their sheets ──────────────────────
    const saveNote = async (kind, text) => {
      await owner.page.locator(`[data-testid='instruction-edit-${kind}']`).click();
      await owner.page.locator(`#instruction-${kind}`).fill(text);
      await owner.page.locator("[data-testid='instruction-save']").click();
      await owner.page.waitForSelector("[data-sonner-toast][data-type='success']", { timeout: 10000 });
      await owner.page.waitForSelector("[data-sonner-toast]", { state: "detached", timeout: 10000 }).catch(() => {});
    };
    await saveNote("standing", STANDING);
    await saveNote("daily", DAILY);
    check("2a. both saves confirmed", true);

    const dbNotes = sql(
      `SELECT note_type, content, COALESCE(note_date::text,'-') FROM parent_notes
       WHERE recipient_id='${rec}' ORDER BY note_type`
    );
    check("2b. standing note persisted to DB", dbNotes.some((r) => r[0] === "standing" && r[1] === STANDING), JSON.stringify(dbNotes));
    check("2c. daily note persisted to DB", dbNotes.some((r) => r[0] === "daily" && r[1] === DAILY));

    // OWN-005: the daily note must carry TODAY's date, not null/yesterday.
    const today = new Date().toISOString().split("T")[0];
    const dailyRow = dbNotes.find((r) => r[0] === "daily");
    check("2d. daily note scoped to today", dailyRow && dailyRow[2] === today, `note_date=${dailyRow ? dailyRow[2] : "none"} today=${today}`);

    // ── 3. Values survive a reload (server round trip, not local state) ──
    await owner.page.reload({ waitUntil: "networkidle" });
    const reloadedStanding = await owner.page.locator("[data-testid='instruction-card-standing']").innerText().catch(() => "");
    check("3a. standing note reloads from server", reloadedStanding.includes(STANDING), reloadedStanding.slice(0, 60));

    // ── 4. Caregiver sees them READ-ONLY ─────────────────────────────────
    // Create the caregiver through the real signup path (users.email has no
    // unique constraint, so ON CONFLICT is unavailable), then attach them to
    // the owner's workspace as a caregiver.
    await requestMagicLink(CAREGIVER);
    const cgId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${CAREGIVER}')`)[0][0];
    sql(`UPDATE users SET approval_status='approved', approved_at=now() WHERE id='${cgId}'`);
    const cg = await signIn(browser, CAREGIVER, { approve: true });
    // Drop the auto-provisioned workspace membership, then join the owner's.
    sql(`DELETE FROM workspace_members WHERE user_id='${cgId}'`);
    sql(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
         VALUES ('${ws}', '${cgId}', 'caregiver', now())`);
    // OWN-008C: caregiver reads are assignment-scoped now, so the owner
    // assigns this caregiver to the recipient through the real API before
    // the caregiver opens the page.
    {
      const res = await owner.page.evaluate(
        async ({ rec, cgId, ws }) => {
          const r = await fetch(`/api/v1/recipients/${rec}/caregivers`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Workspace-ID": ws },
            credentials: "include",
            body: JSON.stringify({ user_id: cgId }),
          });
          return r.status;
        },
        { rec, cgId, ws }
      );
      if (res !== 201) throw new Error(`assign caregiver failed: ${res}`);
    }

    await cg.page.goto(`${WEB}/id/recipients/${rec}`, { waitUntil: "networkidle" });
    const cgBody = await cg.page.innerText("body");
    check("4a. caregiver can read the standing instruction", cgBody.includes(STANDING));
    check("4b. caregiver can read today's note", cgBody.includes(DAILY));
    await cg.page.goto(`${WEB}/id/recipients/${rec}?tab=profile`, { waitUntil: "networkidle" });
    check("4c. caregiver gets NO instruction cards on Profil",
      (await cg.page.locator("[data-testid^='instruction-card-']").count()) === 0);
    check("4d. caregiver gets NO edit buttons",
      (await cg.page.locator("[data-testid^='instruction-edit-']").count()) === 0);

    // ── 4e. "Hapus instruksi" clears the standing note ───────────────────
    await owner.page.goto(`${WEB}/id/recipients/${rec}?tab=profile`, { waitUntil: "networkidle" });
    await owner.page.locator("[data-testid='instruction-edit-standing']").click();
    await owner.page.locator("[data-testid='instruction-clear']").click();
    await owner.page.waitForSelector("[data-sonner-toast][data-type='success']", { timeout: 10000 });
    const cleared = sql(`SELECT content FROM parent_notes WHERE recipient_id='${rec}' AND note_type='standing'`);
    check("4e. Hapus instruksi clears it", cleared.length === 0 || (cleared[0][0] ?? "") === "", JSON.stringify(cleared));

    // ── 5. English locale renders English ────────────────────────────────
    await owner.page.goto(`${WEB}/en/recipients/${rec}?tab=profile`, { waitUntil: "networkidle" });
    const enBody = await owner.page.innerText("body");
    check("5a. EN section heading", enBody.includes("Instructions for caregivers"));
    check("5b. no raw key path", !/instructions\.[a-zA-Z]/.test(enBody));

    await browser.close();
  } catch (e) {
    console.error("HARNESS ERROR:", e.message);
    await browser.close().catch(() => {});
    process.exit(1);
  }

  const failed = results.filter((r) => !r.passed).length;
  console.log(`\n${"=".repeat(60)}\nTOTAL ${results.length}  PASSED ${results.length - failed}  FAILED ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main();
