// Plan gating (docs/superpowers/plans/2026-12-24-plan-gating.md, approved
// mockups docs/design/plan-gating-mockups) at 360px.
//
//   1. Free: the Kesehatan tab keeps the allergy banner and the card row;
//      medication, vaccines and visits carry the "Ada di Paket Starter" chip
//   2. Free: the medication, vaccine and visit pages show the locked card
//   3. Free: the card shows allergies and contacts, the locked note and no
//      blood type; the sheet edits allergies only and the save keeps the
//      stored blood type
//   4. Free: Hari Ini (caregiver) shows no doses and no dose load error
//   5. Starter: the blood type and the medication list are back
//   6. Pro at 10 profiles: the add button points at the Pro limit notice
//   7. Starter: no shift row, /shifts locked, no shift card on the Linimasa;
//      an open shift from before still shows and can be ended
//   8. Pro: the shift row, history and cards are back
//   9. 56px targets, no horizontal scroll at 360px, no page errors
//
// Run: node scripts/e2e-plan-gating.cjs   (E2E_SHOTS=dir saves screenshots).
// Needs an API with HEALTH_DATA_KEYS set.

const path = require("node:path");
const { chromium } = require("./lib/playwright.cjs");
const { sql, signIn } = require("./lib/e2e-auth.cjs");

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const SHOTS = process.env.E2E_SHOTS || "";
const VIEWPORT = { width: 360, height: 780 };
const TOUCH_TARGET_PX = 56;
const TZ = "Asia/Jakarta";
const PRO_PROFILE_CAP = 10;

const results = [];
function check(name, passed, detail = "") {
  results.push({ name, passed });
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  :: ${detail}` : ""}`);
}

function jakartaDay(ms) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

function jakartaClock(ms) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms));
}

async function noHorizontalScroll(page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
}

async function smallTargets(page) {
  return page.evaluate((min) => {
    const bad = [];
    for (const el of document.querySelectorAll("main a, main button")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.height < min - 0.5) bad.push(`${el.getAttribute("data-testid") || el.textContent.trim().slice(0, 24)}:${Math.round(r.height)}`);
    }
    return bad;
  }, TOUCH_TARGET_PX);
}

async function main() {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const stamp = Date.now();
  const OMA = `Eyang Putri ${stamp}`;
  const pageErrors = [];
  const watch = (p) => p.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));
  const shot = async (page, name) => {
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
  };
  const today = jakartaDay(Date.now());

  try {
    const ownerEmail = `gateowner${stamp}@carelog.test`;
    const owner = await signIn(browser, ownerEmail, { viewport: VIEWPORT });
    watch(owner.page);
    const ownerId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${ownerEmail}')`)[0][0];
    sql(`UPDATE users SET full_name='Rina Pemilik' WHERE id='${ownerId}'`);
    const ws = sql(`SELECT workspace_id FROM workspace_members WHERE user_id='${ownerId}'`)[0][0];
    const setPlan = (plan) => sql(`UPDATE workspaces SET plan='${plan}', timezone='${TZ}' WHERE id='${ws}'`);
    setPlan("starter");

    const cgEmail = `gatecg${stamp}@carelog.test`;
    const cg = await signIn(browser, cgEmail, { viewport: VIEWPORT });
    watch(cg.page);
    const cgId = sql(`SELECT id FROM users WHERE LOWER(email)=LOWER('${cgEmail}')`)[0][0];
    sql(`UPDATE users SET full_name='Sari Wulandari' WHERE id='${cgId}'`);
    sql(`DELETE FROM workspace_members WHERE user_id='${cgId}'`);
    sql(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES ('${ws}','${cgId}','caregiver', now())`);

    sql(`INSERT INTO care_recipients (workspace_id, full_name, care_type, created_by, date_of_birth)
         VALUES ('${ws}','${OMA}','elderly','${ownerId}', '1948-05-20')`);
    const rec = sql(`SELECT id FROM care_recipients WHERE full_name='${OMA}'`)[0][0];
    sql(`INSERT INTO caregiver_assignments (workspace_id, recipient_id, caregiver_id) VALUES ('${ws}','${rec}','${cgId}')`);
    const base = `${WEB}/id/recipients/${rec}`;
    const api = (method, url, data) =>
      owner.page.request.fetch(`${WEB}/api/v1/recipients/${rec}/health${url}`, {
        method,
        headers: { "X-Workspace-ID": ws, "Content-Type": "application/json" },
        data: data === undefined ? undefined : JSON.stringify(data),
      });

    // Records made on Starter, before the downgrade.
    await api("POST", "/consent");
    const cardRes = await api("PUT", "/card", {
      allergy_status: "listed",
      allergies: [{ name: "Penisilin", reaction: "Ruam" }],
      conditions: ["Hipertensi"],
      blood_type: "A",
      rhesus: "positive",
      doctor: { name: "dr. Ratna", place: "Klinik Sehat", phone: "0812345678" },
      contacts: [{ name: "Budi", relation: "Anak", phone: "0813345678" }],
      insurance: { bpjs_number: "0001234567890", other_name: "", other_number: "" },
      other_notes: "",
      expected_version: null,
    });
    check("setup: card saved on Starter", cardRes.status() === 200, String(cardRes.status()));
    const soon = jakartaClock(Date.now() + 30 * 60 * 1000);
    const medRes = await api("POST", "/medications", { name: "Obat tensi", dose_text: "1 tablet", times: [soon] });
    check("setup: medication added on Starter", medRes.status() === 201, String(medRes.status()));
    const vacRes = await api("POST", "/vaccinations", { vaccine_name: "BCG", given_on: "2024" });
    check("setup: vaccine added on Starter", vacRes.status() === 201, String(vacRes.status()));
    const visitRes = await api("POST", "/visits", { visited_on: today, reason: "Kontrol tensi" });
    check("setup: visit added on Starter", visitRes.status() === 201, String(visitRes.status()));

    // ── 1. Free: Kesehatan tab ──────────────────────────────────────────
    setPlan("free");
    const p = owner.page;
    await p.goto(`${base}?tab=health`, { waitUntil: "networkidle" });
    check("free tab: allergy banner kept", (await p.getByText("Penisilin").count()) > 0);
    check("free tab: card row reads allergies and contacts", (await p.getByTestId("health-row-card").innerText()).includes("Alergi & kontak darurat"));
    for (const row of ["medications", "vaccines", "visits"]) {
      check(`free tab: ${row} row locked`, (await p.getByTestId(`health-row-${row}`).getByTestId("health-row-locked").count()) === 1);
    }
    check("free tab: charts row not locked", (await p.getByTestId("health-row-charts").getByTestId("health-row-locked").count()) === 0);
    check("free tab: no h-scroll", await noHorizontalScroll(p));
    await shot(p, "free-health-tab");

    // ── 2. Free: locked pages ───────────────────────────────────────────
    for (const [page, id] of [["medications", "medications"], ["vaccines", "vaccines"], ["visits", "visits"]]) {
      await p.goto(`${base}/health/${page}`, { waitUntil: "networkidle" });
      check(`free ${page}: locked card`, (await p.getByTestId(`health-locked-${id}`).count()) === 1);
      check(`free ${page}: no load error`, (await p.getByTestId("health-load-error").count()) === 0);
      if (page === "medications") await shot(p, "free-medications");
    }

    // ── 3. Free: card ───────────────────────────────────────────────────
    await p.goto(`${base}/health/card`, { waitUntil: "networkidle" });
    check("free card: allergy shown", (await p.getByText("Penisilin").count()) > 0);
    check("free card: contact shown", (await p.getByTestId("health-contact-0").count()) === 1);
    check("free card: locked note", (await p.getByTestId("health-card-locked").count()) === 1);
    check("free card: no details", (await p.getByTestId("health-card-details").count()) === 0);
    check("free card: doctor hidden", (await p.getByTestId("health-contact-doctor").count()) === 0);
    await shot(p, "free-card");
    await p.getByTestId("health-card-edit").click();
    await p.locator("#health-allergies-0-name").waitFor();
    check("free sheet: no blood type chips", (await p.getByTestId("health-chip-blood-A").count()) === 0);
    check("free sheet: no BPJS field", (await p.locator("#health-insurance-bpjs_number").count()) === 0);
    await p.locator("#health-allergies-0-name").fill("Amoksisilin");
    await p.getByTestId("health-card-save").click();
    const savedShown = await p
      .getByTestId("health-card-view")
      .getByText("Amoksisilin")
      .first()
      .waitFor({ timeout: 10000 })
      .then(() => true, () => false);
    check("free sheet: saved allergy shown", savedShown);
    check("free card: no h-scroll", await noHorizontalScroll(p));
    const small = await smallTargets(p);
    check("free card: 56px targets", small.length === 0, small.join(", "));

    // ── 4. Free: Hari Ini (caregiver) ───────────────────────────────────
    const c = cg.page;
    await c.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    check("free today: no doses", (await c.getByTestId("today-doses").count()) === 0);
    check("free today: no dose error", (await c.getByTestId("health-load-error").count()) === 0);

    // ── 5. Starter: everything back ─────────────────────────────────────
    setPlan("starter");
    await p.goto(`${base}/health/card`, { waitUntil: "networkidle" });
    check("starter card: details back", (await p.getByTestId("health-card-details").count()) === 1);
    check("starter card: blood type kept", (await p.getByTestId("health-card-details").innerText()).includes("A"));
    check("starter card: allergy edit kept", (await p.getByText("Amoksisilin").count()) > 0);
    check("starter card: no locked note", (await p.getByTestId("health-card-locked").count()) === 0);
    await p.goto(`${base}/health/medications`, { waitUntil: "networkidle" });
    check("starter medications: list back", (await p.getByText("Obat tensi").count()) > 0);
    await c.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    check("starter today: doses back", (await c.getByTestId("today-doses").count()) === 1);

    // ── 6. Pro at 10 profiles ───────────────────────────────────────────
    setPlan("pro");
    for (let i = 1; i < PRO_PROFILE_CAP; i++) {
      sql(`INSERT INTO care_recipients (workspace_id, full_name, care_type, created_by) VALUES ('${ws}','Opa ${i} ${stamp}','elderly','${ownerId}')`);
    }
    await p.goto(`${WEB}/id/recipients`, { waitUntil: "networkidle" });
    check("pro 10/10: subtitle", (await p.getByTestId("terawat-subtitle").innerText()).includes("10 dari 10"));
    check("pro 10/10: add points at the notice", (await p.getByTestId("recipient-add").getAttribute("href")) === "#plan-limit");
    check("pro 10/10: Pro copy", (await p.getByTestId("plan-limit").innerText()).includes("sampai 10 profil"));
    await shot(p, "pro-limit");
    sql(`UPDATE care_recipients SET is_active=false WHERE workspace_id='${ws}' AND full_name LIKE 'Opa %'`);

    // ── 7. Starter: shifts locked ───────────────────────────────────────
    setPlan("starter");
    await c.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    check("starter today: no shift row", (await c.getByTestId("shift-row").count()) === 0);
    sql(`INSERT INTO shifts (workspace_id, caregiver_id, checked_in_at) VALUES ('${ws}','${cgId}', now() - interval '2 hours')`);
    await c.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    check("starter today: open shift still shown", (await c.getByTestId("end-shift-button").count()) === 1);
    await shot(c, "starter-open-shift");
    await c.getByTestId("end-shift-button").click();
    await c.getByTestId("handoff-confirm").click();
    await c.waitForLoadState("networkidle");
    await c.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    check("starter today: ended shift gone", (await c.getByTestId("shift-row").count()) === 0);
    const closed = Number(sql(`SELECT count(*) FROM shifts WHERE caregiver_id='${cgId}' AND checked_out_at IS NOT NULL`)[0][0]);
    check("starter: the shift was closed", closed === 1, String(closed));

    await p.goto(`${WEB}/id/shifts`, { waitUntil: "networkidle" });
    check("starter shifts page: locked", (await p.getByTestId("shifts-locked").count()) === 1);
    await shot(p, "starter-shifts");
    await p.goto(`${base}?date=${today}`, { waitUntil: "networkidle" });
    check("starter linimasa: no shift card", (await p.locator('[data-testid^="timeline-shiftStart-"]').count()) === 0);

    // ── 8. Pro: shifts back ─────────────────────────────────────────────
    setPlan("pro");
    await c.goto(`${WEB}/id/dashboard`, { waitUntil: "networkidle" });
    check("pro today: start shift shown", (await c.getByTestId("start-shift-button").count()) === 1);
    await p.goto(`${WEB}/id/shifts`, { waitUntil: "networkidle" });
    check("pro shifts page: not locked", (await p.getByTestId("shifts-locked").count()) === 0);
    await p.goto(`${base}?date=${today}`, { waitUntil: "networkidle" });
    check("pro linimasa: shift card back", (await p.locator('[data-testid^="timeline-shiftStart-"]').count()) === 1);

    check("no page errors", pageErrors.length === 0, pageErrors.join(" | "));
  } catch (err) {
    check("run without exceptions", false, String(err).slice(0, 300));
  } finally {
    await browser.close();
  }
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main();
