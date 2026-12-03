// Recipient page, Linimasa tab, brand v2 (docs/design/recipient-page.md §1,
// §2, §5; variant B rail) end to end at 360px.
//
//   1. Caregiver: instruction banner (standing + "Hari ini:"), date nav
//      "Hari ini" with › disabled, contributor chips with "Anda", summary line
//   2. Rail: day-period headings, incident card inline with
//      "belum dikonfirmasi", contributor lines "Anda" / "Rina · Pengelola"
//   3. Entry sheet: own entry offers Ubah/Hapus, someone else's only Tutup
//   4. Ubah: the logging sheet opens pre-filled; "Simpan perubahan" updates
//      the row; Hapus asks first, then removes it
//   5. API: PATCH someone else's entry → 403; an earlier day's entry → 409
//   6. Person filter: "Hanya catatan Rina · 1 dari n"
//   7. Past day: "kemarin", "Kembali ke hari ini", no Ubah on old entries
//   8. Owner: shift check-in/out on the rail with the handoff note;
//      "Konfirmasi" on the incident
//   9. Viewer: banner, no action bar, no summary button
//  10. Empty day, not-found and history-limit states
//  11. 56px targets, no horizontal scroll, no page errors
//
// Run: node scripts/e2e-recipient-linimasa.cjs   (E2E_SHOTS=dir saves screenshots)

const path = require("node:path");
const { chromium } = require("./lib/playwright.cjs");
const { sql, signIn } = require("./lib/e2e-auth.cjs");

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const SHOTS = process.env.E2E_SHOTS || "";
const VIEWPORT = { width: 360, height: 780 };
const TOUCH_TARGET_PX = 56;
const HOUR_MS = 3600_000;
const OLD_DAYS = 10;
const results = [];
function check(name, passed, detail = "") {
  results.push({ name, passed });
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  :: ${detail}` : ""}`);
}

async function main() {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const stamp = Date.now();
  const CHILD = `Budi ${stamp}`;
  const EMPTY_CHILD = `Sinta ${stamp}`;
  const pageErrors = [];
  const watch = (p) => p.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));

  try {
    const owner = await signIn(browser, `rlowner${stamp}@carelog.test`, { viewport: VIEWPORT });
    watch(owner.page);
    const ownerId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('rlowner${stamp}@carelog.test')`)[0][0];
    sql(`UPDATE users SET full_name='Rina Pemilik' WHERE id='${ownerId}'`);
    const ws = sql(`SELECT workspace_id FROM workspace_members WHERE user_id='${ownerId}'`)[0][0];
    sql(`UPDATE workspaces SET plan='pro' WHERE id='${ws}'`);

    const join = async (email, role, name) => {
      const s = await signIn(browser, email, { viewport: VIEWPORT });
      watch(s.page);
      const id = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${email}')`)[0][0];
      sql(`UPDATE users SET full_name='${name}' WHERE id='${id}'`);
      sql(`DELETE FROM workspace_members WHERE user_id='${id}'`);
      sql(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES ('${ws}','${id}','${role}', now())`);
      return { ...s, id };
    };
    const cg = await join(`rlcg${stamp}@carelog.test`, "caregiver", "Sari Wulandari");
    const viewer = await join(`rlview${stamp}@carelog.test`, "viewer", "Dodi Pemantau");

    for (const name of [CHILD, EMPTY_CHILD]) {
      sql(`INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by)
           VALUES ('${ws}','${name}','child','["meal","medication","note"]'::jsonb,'${ownerId}')`);
    }
    const rec = sql(`SELECT id FROM care_recipients WHERE full_name='${CHILD}'`)[0][0];
    const empty = sql(`SELECT id FROM care_recipients WHERE full_name='${EMPTY_CHILD}'`)[0][0];
    for (const r of [rec, empty]) {
      for (const u of [cg.id, viewer.id]) {
        sql(`INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id) VALUES ('${ws}','${r}','${u}')`);
      }
    }

    const call = (page, method, url, body) =>
      page.evaluate(
        async ({ method, url, body, ws }) => {
          const r = await fetch(url, {
            method,
            headers: { "Content-Type": "application/json", "X-Workspace-ID": ws },
            credentials: "include",
            body: body ? JSON.stringify(body) : undefined,
          });
          return { status: r.status, body: await r.json().catch(() => ({})) };
        },
        { method, url, body, ws }
      );
    // Times earlier today that stay on today's UTC report day.
    const nowMs = Date.now();
    const utcMidnight = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
    const at = (hoursAgo) => new Date(Math.max(utcMidnight + 60_000, nowMs - hoursAgo * HOUR_MS)).toISOString();

    await owner.page.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    await cg.page.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    const entriesUrl = `/api/v1/recipients/${rec}/entries`;
    const mine = await call(cg.page, "POST", entriesUrl, { category: "meal", subcategory: "breakfast", value_text: "Habis setengah porsi", occurred_at: at(3) });
    const mine2 = await call(cg.page, "POST", entriesUrl, { category: "note", value_text: `Catatan hapus ${stamp}`, occurred_at: at(2) });
    const ownersEntry = await call(owner.page, "POST", entriesUrl, { category: "medication", subcategory: "vitamin_d", occurred_at: at(2.5) });
    const inc = await call(cg.page, "POST", `/api/v1/recipients/${rec}/incidents`, {
      type: "fall", severity: "medium", description: "Tersandung di teras, lutut lecet.", occurred_at: at(1),
    });
    check("0. seed data created", [mine, mine2, ownersEntry, inc].every((r) => r.status === 201),
      [mine, mine2, ownersEntry, inc].map((r) => r.status).join(","));
    const mineId = mine.body.data?.id;
    const mine2Id = mine2.body.data?.id;
    const ownersId = ownersEntry.body.data?.id;
    await call(owner.page, "POST", `/api/v1/recipients/${rec}/notes`, { note_type: "standing", content: "Susu formula 150 ml tiap 3 jam." });
    const today = sql(`SELECT (now() AT TIME ZONE 'Asia/Jakarta')::date`)[0][0];
    await call(owner.page, "POST", `/api/v1/recipients/${rec}/notes`, { note_type: "daily", content: "Imunisasi jam 16.00.", note_date: today });
    sql(`INSERT INTO shifts (workspace_id, caregiver_id, checked_in_at, checked_out_at, handoff_note)
         VALUES ('${ws}','${cg.id}', '${at(4)}', '${at(0.5)}', 'Sudah mandi, belum makan malam.')`);

    // An entry on an earlier day, for the 409 and past-day checks.
    const yesterdayUtc = new Date(utcMidnight - 12 * HOUR_MS).toISOString();
    sql(`INSERT INTO daily_reports (workspace_id, recipient_id, report_date, contributor_id, contributor_role)
         VALUES ('${ws}','${rec}', (now() AT TIME ZONE 'UTC')::date - 1, '${cg.id}', 'caregiver')`);
    const oldReport = sql(`SELECT id FROM daily_reports WHERE recipient_id='${rec}' AND report_date=(now() AT TIME ZONE 'UTC')::date - 1`)[0][0];
    const oldEntry = sql(`INSERT INTO report_entries (report_id, category, subcategory, occurred_at)
         VALUES ('${oldReport}','meal','lunch','${yesterdayUtc}') RETURNING id`)[0][0];

    const shot = async (page, name) => {
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
    };
    const page = cg.page;

    // ── 1. Caregiver frame ───────────────────────────────────────────────
    await page.goto(`${WEB}/id/recipients/${rec}`, { waitUntil: "networkidle" });
    const banner = (await page.locator("[data-testid='instruction-banner']").innerText().catch(() => "")).replace(/\s+/g, " ");
    check("1a. instruction banner merges standing + today", banner.includes("Instruksi tetap") && banner.includes("Susu formula") && banner.includes("Hari ini: Imunisasi"), banner);
    check("1b. date nav says Hari ini", (await page.locator("[data-testid='date-label']").innerText()) === "Hari ini");
    check("1c. › disabled on today", (await page.locator("[data-testid='date-next-disabled']").count()) === 1);
    const chips = await page.locator("[data-testid='contributor-chips']").innerText().catch(() => "");
    check("1d. chips: Semua, Anda, Rina", chips.includes("Semua") && chips.includes("Anda") && chips.includes("Rina"), chips.replace(/\s+/g, " "));
    const summary = await page.locator("[data-testid='timeline-summary']").innerText();
    check("1e. summary line", /^3 catatan · 1 insiden · terakhir \d{2}\.\d{2}$/.test(summary), summary);
    await shot(page, "1-caregiver");

    // ── 2. Rail ──────────────────────────────────────────────────────────
    const rail = await page.locator("[data-testid='timeline-rail']").innerText();
    check("2a. day-period heading", /PAGI|SIANG|SORE|MALAM/.test(rail));
    check("2b. incident inline", rail.includes("Insiden · Sedang · Jatuh") && rail.includes("belum dikonfirmasi"));
    check("2c. contributor lines", rail.includes("Anda") && rail.includes("Rina · Pengelola"));
    check("2d. caregiver sees no shift items", !rail.includes("Mulai bertugas"));

    // ── 3. Entry sheet ───────────────────────────────────────────────────
    await page.locator(`[data-testid='timeline-entry-${ownersId}']`).click();
    await page.locator("[data-testid='entry-sheet']").waitFor();
    check("3a. someone else's entry: no Ubah/Hapus",
      (await page.locator("[data-testid='entry-edit']").count()) === 0 && (await page.locator("[data-testid='entry-delete']").count()) === 0);
    await page.keyboard.press("Escape");
    await page.locator(`[data-testid='timeline-entry-${mineId}']`).click();
    await page.locator("[data-testid='entry-sheet']").waitFor();
    const sheet = await page.locator("[role='dialog']").innerText();
    check("3b. own entry: detail + Ubah/Hapus", sheet.includes("Sarapan") && sheet.includes("Dicatat oleh Anda") &&
      (await page.locator("[data-testid='entry-edit']").count()) === 1);
    await shot(page, "2-entry-sheet");

    // ── 4. Ubah, then Hapus ──────────────────────────────────────────────
    await page.locator("[data-testid='entry-edit']").click();
    await page.locator("[data-testid='log-option-breakfast'][aria-pressed='true']").waitFor();
    check("4a. edit opens pre-filled", (await page.locator("#logging-note").inputValue()) === "Habis setengah porsi");
    await page.locator("[data-testid='log-option-lunch']").click();
    await page.locator("#logging-note").fill("Habis semua");
    check("4b. footer says Simpan perubahan", (await page.locator("[data-testid='logging-save']").innerText()).includes("Simpan perubahan"));
    await page.locator("[data-testid='logging-save']").click();
    await page.waitForSelector("[data-sonner-toast][data-type='success']", { timeout: 10000 });
    const edited = sql(`SELECT subcategory, value_text FROM report_entries WHERE id='${mineId}'`)[0];
    check("4c. entry updated", edited?.[0] === "lunch" && edited?.[1] === "Habis semua", JSON.stringify(edited));
    await page.waitForTimeout(800);
    await page.locator(`[data-testid='timeline-entry-${mine2Id}']`).click();
    await page.locator("[data-testid='entry-delete']").click();
    check("4d. Hapus asks first", (await page.locator("[role='dialog']").innerText()).includes("Hapus catatan ini?"));
    await shot(page, "3-delete-confirm");
    await page.locator("[data-testid='entry-delete-confirm']").click();
    await page.waitForSelector("[data-sonner-toast][data-type='success']", { timeout: 10000 });
    check("4e. entry deleted", sql(`SELECT count(*) FROM report_entries WHERE id='${mine2Id}'`)[0][0] === "0");

    // ── 5. API rules ─────────────────────────────────────────────────────
    const foreign = await call(page, "PATCH", `${entriesUrl}/${ownersId}`, { occurred_at: at(1) });
    check("5a. someone else's entry → 403", foreign.status === 403, String(foreign.status));
    const old = await call(page, "DELETE", `${entriesUrl}/${oldEntry}`);
    check("5b. earlier day → 409", old.status === 409, String(old.status));
    await viewer.page.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    const viewerDelete = await call(viewer.page, "DELETE", `${entriesUrl}/${mineId}`);
    check("5c. viewer can't delete", viewerDelete.status === 403, String(viewerDelete.status));

    // ── 6. Person filter ─────────────────────────────────────────────────
    await page.goto(`${WEB}/id/recipients/${rec}`, { waitUntil: "networkidle" });
    await page.locator(`[data-testid='contributor-chip-${ownerId}']`).click();
    await page.waitForURL(/contributor=/);
    const filtered = await page.locator("[data-testid='timeline-summary']").innerText();
    check("6a. filtered summary", /^Hanya catatan Rina · 1 dari 3$/.test(filtered), filtered);

    // ── 7. Past day ──────────────────────────────────────────────────────
    await page.goto(`${WEB}/id/recipients/${rec}`, { waitUntil: "networkidle" });
    await page.locator("[data-testid='date-prev']").click();
    await page.waitForURL(/date=/);
    await page.waitForLoadState("networkidle");
    check("7a. label says kemarin", (await page.locator("[data-testid='date-nav']").innerText()).includes("kemarin"));
    check("7b. Kembali ke hari ini", (await page.locator("[data-testid='date-today']").count()) === 1);
    const oldButton = page.locator(`[data-testid='timeline-entry-${oldEntry}']`);
    if ((await oldButton.count()) > 0) {
      await oldButton.click();
      check("7c. no Ubah/Hapus on an earlier day", (await page.locator("[data-testid='entry-delete']").count()) === 0);
      await page.keyboard.press("Escape");
    } else {
      check("7c. (old entry falls on another workspace day)", true);
    }
    await shot(page, "4-past-day");

    // ── 8. Owner ─────────────────────────────────────────────────────────
    await owner.page.goto(`${WEB}/id/recipients/${rec}`, { waitUntil: "networkidle" });
    const ownerRail = await owner.page.locator("[data-testid='timeline-rail']").innerText();
    check("8a. shift items with handoff note", ownerRail.includes("Mulai bertugas") && ownerRail.includes("Selesai bertugas") && ownerRail.includes("Sudah mandi"));
    check("8b. Konfirmasi on the incident", (await owner.page.locator(`[data-testid='timeline-incident-${inc.body.data?.id}'] button`, { hasText: "Konfirmasi" }).count()) === 1);
    check("8c. owner sees no instruction banner", (await owner.page.locator("[data-testid='instruction-banner']").count()) === 0);
    await shot(owner.page, "5-owner");

    // ── 9. Viewer ────────────────────────────────────────────────────────
    await viewer.page.goto(`${WEB}/id/recipients/${rec}`, { waitUntil: "networkidle" });
    const vText = await viewer.page.innerText("main");
    check("9a. viewer banner", vText.includes("Pemantau"));
    check("9b. no action bar", (await viewer.page.locator("[data-testid='open-logging']").count()) === 0);
    check("9c. no summary button", (await viewer.page.locator("[data-testid='day-summary-trigger']").count()) === 0);

    // ── 10. States ───────────────────────────────────────────────────────
    await page.goto(`${WEB}/id/recipients/${empty}`, { waitUntil: "networkidle" });
    const emptyText = await page.locator("[data-testid='timeline-empty']").innerText().catch(() => "");
    check("10a. empty today with summary CTA", emptyText.includes("Belum ada catatan hari ini.") && emptyText.includes("Isi ringkasan akhir hari"));
    await shot(page, "6-empty");
    await page.goto(`${WEB}/id/recipients/00000000-0000-4000-8000-000000000000`, { waitUntil: "networkidle" });
    const nf = await page.locator("[data-testid='recipient-not-found']").innerText().catch(() => "");
    check("10b. not-found card", nf.includes("Profil ini tidak bisa dibuka") && nf.includes("Kembali ke Beranda"));
    await shot(page, "7-not-found");
    sql(`UPDATE workspaces SET plan='free' WHERE id='${ws}'`);
    const oldDay = sql(`SELECT ((now() AT TIME ZONE 'Asia/Jakarta')::date - ${OLD_DAYS})::text`)[0][0];
    await owner.page.goto(`${WEB}/id/recipients/${rec}?date=${oldDay}`, { waitUntil: "networkidle" });
    const gated = await owner.page.locator("[data-testid='timeline-gated']").innerText().catch(() => "");
    check("10c. history limit card with Lihat paket", gated.includes("Riwayat lama perlu paket berbayar") && gated.includes("Lihat paket"), gated.replace(/\s+/g, " "));
    await shot(owner.page, "8-gated");

    // ── 11. Targets, width, errors ───────────────────────────────────────
    await page.goto(`${WEB}/id/recipients/${rec}`, { waitUntil: "networkidle" });
    const small = await page.locator("main a, main button").evaluateAll(
      (els, min) =>
        els
          .map((e) => ({ t: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 24), r: e.getBoundingClientRect() }))
          .filter((x) => x.r.width > 0 && x.r.height > 0 && x.r.height < min)
          .map((x) => `${x.t}:${Math.round(x.r.height)}`),
      TOUCH_TARGET_PX
    );
    check("11a. controls ≥56px tall", small.length === 0, small.join(", "));
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    check("11b. no horizontal scroll at 360px", width <= VIEWPORT.width, `${width}px`);
    check("11c. no page errors", pageErrors.length === 0, pageErrors.join(" | "));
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
