// Recipient page, Tugas tab, brand v2 (docs/design/recipient-page.md §4) at
// 360px. API rules for tasks are in e2e-tasks.cjs; this covers the tab.
//
//   1. Empty: "Belum ada tugas." with "Tambah tugas" for the owner
//   2. Owner: "Belum selesai (n)", overdue first with "Terlambat",
//      "Sedang dikerjakan" tag, "{due} · {assignee}", collapsed
//      "Selesai minggu ini (n)" that expands in place
//   3. Circle: done at once, "Urungkan" reopens it
//   4. Task sheet: details, Mulai kerjakan, Ubah (pre-filled form), Hapus
//      (asks first)
//   5. Caregiver: no "Tambah tugas"; a circle on their own task, a dashed
//      marker on someone else's; "Anda" as assignee
//   6. 56px targets, no horizontal scroll, no page errors
//
// Run: node scripts/e2e-recipient-tugas.cjs   (E2E_SHOTS=dir saves screenshots)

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
  const watch = (p) => p.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));

  try {
    const owner = await signIn(browser, `tgowner${stamp}@carelog.test`, { viewport: VIEWPORT });
    watch(owner.page);
    const ownerId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('tgowner${stamp}@carelog.test')`)[0][0];
    sql(`UPDATE users SET full_name='Rina Pemilik' WHERE id='${ownerId}'`);
    const ws = sql(`SELECT workspace_id FROM workspace_members WHERE user_id='${ownerId}'`)[0][0];
    sql(`UPDATE workspaces SET plan='pro' WHERE id='${ws}'`);
    const join = async (email, name) => {
      const s = await signIn(browser, email, { viewport: VIEWPORT });
      watch(s.page);
      const id = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${email}')`)[0][0];
      sql(`UPDATE users SET full_name='${name}' WHERE id='${id}'`);
      sql(`DELETE FROM workspace_members WHERE user_id='${id}'`);
      sql(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES ('${ws}','${id}','caregiver', now())`);
      return { ...s, id };
    };
    const sari = await join(`tgsari${stamp}@carelog.test`, "Sari Wulandari");
    const ani = await join(`tgani${stamp}@carelog.test`, "Ani Lestari");

    sql(`INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by)
         VALUES ('${ws}','Budi ${stamp}','child','["meal"]'::jsonb,'${ownerId}')`);
    const rec = sql(`SELECT id FROM care_recipients WHERE workspace_id='${ws}'`)[0][0];
    for (const u of [sari.id, ani.id]) {
      sql(`INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id) VALUES ('${ws}','${rec}','${u}')`);
    }
    const shot = async (page, name) => {
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
    };
    const page = owner.page;
    const url = `${WEB}/id/recipients/${rec}?tab=tasks`;

    // ── 1. Empty ─────────────────────────────────────────────────────────
    await page.goto(url, { waitUntil: "networkidle" });
    const empty = await page.locator("[data-testid='tasks-empty']").innerText().catch(() => "");
    check("1a. empty state with Tambah tugas", empty.includes("Belum ada tugas.") && empty.includes("Tambah tugas"));
    await shot(page, "6-empty");

    // Seed: overdue (yesterday) for Sari, in progress for Ani, a later one
    // unassigned, and one done today.
    const today = sql(`SELECT (now() AT TIME ZONE 'Asia/Jakarta')::date::text`)[0][0];
    const day = (n) => sql(`SELECT ('${today}'::date + ${n})::text`)[0][0];
    const task = (title, due, status, who, extra = "") =>
      sql(`INSERT INTO tasks (workspace_id, recipient_id, created_by, title, due_date, status, assigned_to${extra ? ", completed_at, completed_by" : ""})
           VALUES ('${ws}','${rec}','${ownerId}','${title}','${due}','${status}',${who ? `'${who}'` : "NULL"}${extra})
           RETURNING id`)[0][0];
    const overdue = task("Berikan obat sore", day(-1), "todo", sari.id);
    const inProgress = task("Ganti sprei", today, "in_progress", ani.id);
    const later = task("Kontrol ke dokter anak", day(2), "todo", null);
    task("Beli popok", today, "done", sari.id, `, now(), '${sari.id}'`);

    // ── 2. Owner list ────────────────────────────────────────────────────
    await page.goto(url, { waitUntil: "networkidle" });
    const main = (await page.innerText("main")).replace(/\s+/g, " ");
    check("2a. Belum selesai (3) and Tambah tugas", main.includes("Belum selesai (3)") && main.includes("Tambah tugas"));
    const order = await page.locator("[data-testid='tasks-open'] li").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
    check("2b. overdue first", order[0] === `task-row-${overdue}`, JSON.stringify(order));
    const first = (await page.locator(`[data-testid='task-row-${overdue}']`).innerText()).replace(/\s+/g, " ");
    check("2c. Terlambat tag and assignee", first.includes("Terlambat") && first.includes("Sari"), first);
    check("2d. Sedang dikerjakan tag",
      (await page.locator(`[data-testid='task-row-${inProgress}']`).innerText()).includes("Sedang dikerjakan"));
    check("2e. unassigned label",
      (await page.locator(`[data-testid='task-row-${later}']`).innerText()).includes("Belum ditugaskan"));
    check("2f. done group collapsed", (await page.locator("#tasks-done").count()) === 0 && main.includes("Selesai minggu ini (1)"));
    await shot(page, "1-owner");
    await page.locator("[data-testid='tasks-done-toggle']").click();
    check("2g. done group expands", (await page.locator("#tasks-done").innerText()).includes("Beli popok"));
    await shot(page, "2-done-open");

    // ── 3. Circle + Urungkan ─────────────────────────────────────────────
    await page.locator(`[data-testid='task-done-${later}']`).click();
    await page.waitForSelector("[data-sonner-toast][data-type='success']", { timeout: 10000 });
    check("3a. circle marks done", sql(`SELECT status FROM tasks WHERE id='${later}'`)[0][0] === "done");
    await page.locator("[data-sonner-toast] button", { hasText: "Urungkan" }).click();
    await page.waitForTimeout(1500);
    check("3b. Urungkan reopens", sql(`SELECT status FROM tasks WHERE id='${later}'`)[0][0] === "todo");

    // ── 4. Task sheet ────────────────────────────────────────────────────
    await page.goto(url, { waitUntil: "networkidle" });
    await page.locator(`[data-testid='task-open-${overdue}']`).click();
    const sheet = (await page.locator("[data-testid='task-sheet']").innerText()).replace(/\s+/g, " ");
    check("4a. sheet details", sheet.includes("Terlambat") && sheet.includes("Untuk: Sari · dibuat oleh Anda"), sheet);
    await shot(page, "3-task-sheet");
    await page.locator("[data-testid='task-start']").click();
    await page.waitForSelector("[data-sonner-toast][data-type='success']", { timeout: 10000 });
    check("4b. Mulai kerjakan", sql(`SELECT status FROM tasks WHERE id='${overdue}'`)[0][0] === "in_progress");
    await page.goto(url, { waitUntil: "networkidle" });
    await page.locator(`[data-testid='task-open-${later}']`).click();
    await page.locator("[data-testid='task-edit']").click();
    check("4c. Ubah opens the form pre-filled", (await page.locator("#task-title").inputValue()) === "Kontrol ke dokter anak");
    check("4d. date chip on Pilih tanggal", (await page.locator("[data-testid='task-when-pick']").getAttribute("aria-pressed")) === "true");
    await page.locator(`[data-testid='task-assignee-${ani.id}']`).click();
    await shot(page, "4-form");
    await page.locator("[data-testid='task-save']").click();
    await page.waitForSelector("[data-sonner-toast][data-type='success']", { timeout: 10000 });
    check("4e. edit saved", sql(`SELECT assigned_to FROM tasks WHERE id='${later}'`)[0][0] === ani.id);
    await page.goto(url, { waitUntil: "networkidle" });
    await page.locator(`[data-testid='task-open-${later}']`).click();
    await page.locator("[data-testid='task-delete']").click();
    check("4f. Hapus asks first", (await page.locator("[role='dialog']").innerText()).includes("Hapus tugas ini?"));
    await page.locator("[data-testid='task-delete-confirm']").click();
    await page.waitForSelector("[data-sonner-toast][data-type='success']", { timeout: 10000 });
    check("4g. deleted", sql(`SELECT count(*) FROM tasks WHERE id='${later}'`)[0][0] === "0");

    // ── 5. Caregiver ─────────────────────────────────────────────────────
    await sari.page.goto(url, { waitUntil: "networkidle" });
    const cgMain = (await sari.page.innerText("main")).replace(/\s+/g, " ");
    check("5a. no Tambah tugas", (await sari.page.locator("[data-testid='task-add']").count()) === 0);
    check("5b. circle on own task", (await sari.page.locator(`[data-testid='task-done-${overdue}']`).count()) === 1);
    check("5c. no circle on someone else's", (await sari.page.locator(`[data-testid='task-done-${inProgress}']`).count()) === 0);
    check("5d. own task reads Anda", cgMain.includes("· Anda"));
    await shot(sari.page, "5-caregiver");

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
