// OWN-006 rendered-state check: the caregiver's tap-to-advance button must
// actually EXIST and WORK in the DOM, and owner-only controls must be absent
// for a caregiver.
//
// The main e2e-tasks.cjs drives status transitions over HTTP. That proves the
// API, not the UI. Bug class #40/#41: a control can be missing, invisible, or
// mislabeled while every gate stays green. This asserts rendered text and a
// real click.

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
  const OWNER = `tskuiowner${stamp}@carelog.test`;
  const CG = `tskuicg-${stamp}@carelog.test`;

  try {
    const owner = await signIn(browser, OWNER);
    const ws = sql(
      `SELECT w.id FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id
       JOIN users u ON u.id=m.user_id WHERE LOWER(u.email)=LOWER('${OWNER}')`
    )[0][0];
    const uid = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${OWNER}')`)[0][0];

    sql(
      `INSERT INTO care_recipients (workspace_id, full_name, care_type, enabled_modules, created_by, is_active, created_at)
       VALUES ('${ws}', 'UI Tugas ${stamp}', 'child', '["meal"]'::jsonb, '${uid}', true, now())`
    );
    const R = sql(`SELECT id FROM care_recipients WHERE full_name='UI Tugas ${stamp}'`)[0][0];

    await requestMagicLink(CG);
    const cgId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${CG}')`)[0][0];
    sql(`UPDATE users SET approval_status='approved', approved_at=now() WHERE id='${cgId}'`);
    const cg = await signIn(browser, CG);
    sql(`DELETE FROM workspace_members WHERE user_id='${cgId}'`);
    sql(
      `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
       VALUES ('${ws}', '${cgId}', 'caregiver', now())`
    );
    sql(
      `INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id)
       VALUES ('${ws}', '${R}', '${cgId}') ON CONFLICT DO NOTHING`
    );

    // Owner creates a task assigned to the caregiver.
    sql(
      `INSERT INTO tasks (workspace_id, recipient_id, assigned_to, created_by, title, due_date)
       VALUES ('${ws}', '${R}', '${cgId}', '${uid}', 'Mandikan sore', CURRENT_DATE)`
    );

    // ── Caregiver opens the recipient page ──────────────────────────────
    await cg.page.goto(`${WEB}/id/recipients/${R}?tab=tasks`, { waitUntil: "networkidle" });
    const body = await cg.page.innerText("body");

    check("U1. caregiver sees the task title", body.includes("Mandikan sore"),
      body.slice(0, 150).replace(/\n/g, " | "));

    // Owner-only controls must NOT render for a caregiver.
    const addBtn = await cg.page.locator("button", { hasText: "Tambah tugas" }).count();
    check("U2. caregiver has no 'Tambah tugas' (owner-only)", addBtn === 0, `count=${addBtn}`);

    // Brand v2 (recipient-page.md §4): the assignee gets a 56px circle on
    // the row (done at once), and the row opens the task sheet with
    // "Mulai kerjakan".
    const taskId = sql(`SELECT id FROM tasks WHERE recipient_id='${R}' AND title='Mandikan sore'`)[0][0];
    const circle = cg.page.locator(`[data-testid='task-done-${taskId}']`);
    const circleCount = await circle.count();
    check("U3. assignee sees the done circle on their task", circleCount === 1, `count=${circleCount}`);

    // No untranslated i18n key paths leaked into the DOM.
    check("U4. no raw i18n keys rendered",
      !/tasks\.(status|openTitle|field)/.test(body),
      (body.match(/tasks\.\w+/g) || []).join(","));

    // ── Touch-target standard ───────────────────────────────────────────
    const box = circleCount === 1 ? await circle.boundingBox() : null;
    check("U7. the circle meets the 56px touch target",
      !!box && box.height >= 56 && box.width >= 56, box ? `${Math.round(box.width)}x${Math.round(box.height)}` : "missing");

    // ── Real click: "Mulai kerjakan" in the sheet, and the DB agrees ────
    await cg.page.locator(`[data-testid='task-open-${taskId}']`).click();
    const start = cg.page.locator("[data-testid='task-start']");
    check("U5a. sheet offers Mulai kerjakan", (await start.count()) === 1);
    await start.click();
    await cg.page.waitForSelector("[data-sonner-toast][data-type='success']", { timeout: 10000 });
    const status = sql(`SELECT status FROM tasks WHERE id='${taskId}'`)[0][0];
    check("U5. click advanced status to in_progress in the DB", status === "in_progress", `db status=${status}`);
    await cg.page.locator(`[data-testid='task-row-${taskId}']`, { hasText: "Sedang dikerjakan" }).waitFor({ timeout: 10000 }).catch(() => {});
    const after = await cg.page.locator(`[data-testid='task-row-${taskId}']`).innerText().catch(() => "");
    check("U6. UI reflects the new status after the click", after.includes("Sedang dikerjakan"), after.replace(/\n/g, " | "));

    // ── EN locale renders the English labels ────────────────────────────
    await cg.page.goto(`${WEB}/en/recipients/${R}?tab=tasks`, { waitUntil: "networkidle" });
    const enBody = await cg.page.innerText("body");
    check("U8. EN locale renders English task labels",
      enBody.includes("Not done (1)") && enBody.includes("In progress") && enBody.includes("· You"),
      enBody.slice(0, 200).replace(/\n/g, " | "));

  } catch (err) {
    // Without this, a mid-run throw is swallowed by finally's process.exit()
    // and the run reports "N/N passed" for however many checks it reached —
    // a false green. Record the failure explicitly.
    check("FATAL: run completed without throwing", false, String(err).slice(0, 200));
  } finally {
    const passed = results.filter((r) => r.passed).length;
    console.log(`\n${passed}/${results.length} checks passed`);
    await browser.close();
    process.exit(passed === results.length ? 0 : 1);
  }
}

main().catch((e) => {
  console.error("E2E ERROR", e);
  process.exit(1);
});
