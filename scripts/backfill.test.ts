// Unit tests for the "Kapan?" time logic (web/src/lib/backfill.ts).
// Lives outside web/ so the .ts import extension doesn't reach `next build`.
// Run: node --test scripts/backfill.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import {
  DAY_PARTS,
  manualOption,
  partOf,
  partOption,
  previousRange,
  rangeSlots,
  type DayPart,
  type DayPartKey,
} from "../web/src/lib/backfill.ts";

function at(h: number, m: number, s = 0): Date {
  const d = new Date();
  d.setHours(h, m, s, 0);
  return d;
}
function hm(d: Date | undefined): string {
  assert.ok(d, "expected a date");
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
function part(key: DayPartKey): DayPart {
  const p = DAY_PARTS.find((x) => x.key === key);
  assert.ok(p, `missing part ${key}`);
  return p;
}

test("DAY_PARTS are Pagi, Siang, Sore, Malam with their ranges and defaults", () => {
  assert.deepEqual(
    DAY_PARTS.map((p) => [p.key, p.startHour, p.endHour, p.defaultHour]),
    [
      ["morning", 5, 11, 8],
      ["midday", 11, 15, 12],
      ["afternoon", 15, 18, 16],
      ["evening", 18, 24, 19],
    ]
  );
});

test("partOption picks the default hour once it has passed", () => {
  const now = at(19, 40);
  const morning = partOption(part("morning"), now);
  assert.equal(morning?.kind, "block");
  assert.equal(morning?.key, "morning");
  assert.equal(hm(morning?.date), "08:00");
  assert.equal(hm(partOption(part("evening"), now)?.date), "19:00");
});

test("partOption is null before the part starts", () => {
  assert.equal(partOption(part("evening"), at(16, 40)), null);
  assert.equal(partOption(part("morning"), at(4, 59)), null);
});

test("partOption at the exact start of a part picks the start", () => {
  assert.equal(hm(partOption(part("morning"), at(5, 0))?.date), "05:00");
  assert.equal(hm(partOption(part("evening"), at(18, 0))?.date), "18:00");
});

test("partOption falls back to the latest past half hour when the default is ahead", () => {
  assert.equal(hm(partOption(part("afternoon"), at(15, 40))?.date), "15:30");
});

test("rangeSlots lists the part's past half hours, ascending", () => {
  const morning = rangeSlots(part("morning"), at(19, 40));
  assert.equal(morning.length, 12);
  assert.equal(hm(morning[0].date), "05:00");
  assert.equal(hm(morning[11].date), "10:30");
  assert.equal(morning[0].kind, "slot");
  assert.equal(morning[0].key, "slot-5-0");

  assert.deepEqual(
    rangeSlots(part("afternoon"), at(16, 40)).map((o) => hm(o.date)),
    ["15:00", "15:30", "16:00", "16:30"]
  );

  const early = rangeSlots({ startHour: 0, endHour: 5 }, at(19, 40));
  assert.equal(early.length, 10);
  assert.equal(hm(early[0].date), "00:00");
  assert.equal(hm(early[9].date), "04:30");
});

test("previousRange steps back one range and stops at midnight", () => {
  assert.deepEqual(previousRange(part("afternoon")), { startHour: 11, endHour: 15 });
  assert.deepEqual(previousRange(part("morning")), { startHour: 0, endHour: 5 });
  assert.equal(previousRange({ startHour: 0, endHour: 5 }), null);
});

test("partOf finds the part holding a time", () => {
  assert.equal(partOf(at(14, 7))?.key, "midday");
  assert.equal(partOf(at(3, 0)), null);
  assert.equal(partOf(at(18, 0))?.key, "evening");
});

test("manualOption accepts past minutes and refuses future ones", () => {
  const ok = manualOption("14:07", at(16, 40));
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(hm(ok.option.date), "14:07");
    assert.equal(ok.option.date.getSeconds(), 0);
    assert.equal(ok.option.key, "manual");
    assert.equal(ok.option.kind, "slot");
  }
  assert.equal(manualOption("16:40", at(16, 40, 30)).ok, true);
  assert.deepEqual(manualOption("16:41", at(16, 40, 30)), { ok: false, reason: "future" });
  assert.deepEqual(manualOption("", at(16, 40)), { ok: false, reason: "empty" });
});
