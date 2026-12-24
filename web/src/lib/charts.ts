// Growth and vitals charts client (PRD §6.12 HRC-005, RFC §21.5/§21.8).
// Every role reads charts; only the owner adds or deletes measurements.

import { api } from "./api-client";
import { CHART_METRICS, RECIPIENT_MEASUREMENTS, VITAL_SPECS, type ChartMetric } from "./constants.generated";

export type ChartRange = "7" | "30" | "90" | "all";
export const CHART_DAY_RANGES: readonly ChartRange[] = ["7", "30", "90"];

export interface ChartPoint {
  /** RFC 3339. A measurement sits at local midnight of its day. */
  at: string;
  /** A measurement: show the date only. */
  date_only: boolean;
  /** "value", or "systolic" and "diastolic". */
  values: Record<string, number>;
  source: "entry" | "measurement";
  id: string;
  logged_by: string | null;
  logged_by_name: string;
}

export interface ChartMetricInfo {
  metric: ChartMetric;
  count: number;
  latest: ChartPoint;
}

export interface ChartIndex {
  /** Metrics with data, in display order. */
  metrics: ChartMetricInfo[];
  /** Day ranges the plan opens. */
  ranges: ChartRange[];
  /** Day ranges behind a paid plan: shown with a lock. */
  locked_ranges: ChartRange[];
}

export interface ChartSeries {
  metric: ChartMetric;
  range: ChartRange;
  unit: string;
  /** Oldest first. */
  points: ChartPoint[];
}

export interface MeasurementInput {
  /** YYYY-MM-DD, not after the workspace's today. */
  measured_on: string;
  weight_kg: number | null;
  height_cm: number | null;
}

export interface Measurement extends MeasurementInput {
  id: string;
}

// Ranges mirrored from internal/domain (the API is the authority).
export const MEASUREMENT_LIMITS = {
  weightMin: 0.5,
  weightMax: 300,
  heightMin: 20,
  heightMax: 250,
  measurements: 1000,
} as const;

const base = (recipientId: string) => `/api/v1/recipients/${recipientId}/health`;
const headers = (workspaceId: string, extra?: Record<string, string>) => ({ ...extra, "X-Workspace-ID": workspaceId });

export const chartsApi = {
  index: (workspaceId: string, recipientId: string, extraHeaders?: Record<string, string>) =>
    api.get<ChartIndex>(`${base(recipientId)}/charts`, headers(workspaceId, extraHeaders)),

  points: (workspaceId: string, recipientId: string, metric: ChartMetric, range: ChartRange, extraHeaders?: Record<string, string>) =>
    api.get<ChartSeries>(
      `${base(recipientId)}/charts?metric=${encodeURIComponent(metric)}&range=${encodeURIComponent(range)}`,
      headers(workspaceId, extraHeaders)
    ),

  addMeasurement: (workspaceId: string, recipientId: string, input: MeasurementInput) =>
    api.post<Measurement>(`${base(recipientId)}/measurements`, input, headers(workspaceId)),

  removeMeasurement: (workspaceId: string, recipientId: string, id: string) =>
    api.delete<null>(`${base(recipientId)}/measurements/${id}`, headers(workspaceId)),
};

export function isChartMetric(value: string | undefined): value is ChartMetric {
  return !!value && (CHART_METRICS as readonly string[]).includes(value);
}

/** Weight and height also offer "Semua" and come from measurements. */
export function isGrowthMetric(metric: ChartMetric): boolean {
  return metric === "weight" || metric === "height";
}

/** The unit the API reports for a metric, for pages that only get points. */
export function chartUnit(metric: ChartMetric): string {
  if (metric === "height") return RECIPIENT_MEASUREMENTS.height_cm.unit;
  return VITAL_SPECS[metric]?.unit ?? "";
}

/** The value keys drawn as lines, in legend order. */
export function chartKeys(metric: ChartMetric): string[] {
  return metric === "blood_pressure" ? ["systolic", "diastolic"] : ["value"];
}

/** "134/82", or "61,5" in the locale's decimal style. */
export function formatChartValue(metric: ChartMetric, values: Record<string, number>, locale: string): string {
  const n = new Intl.NumberFormat(locale === "en" ? "en-GB" : "id-ID", { maximumFractionDigits: 2 });
  if (metric === "blood_pressure") return `${n.format(values.systolic)}/${n.format(values.diastolic)}`;
  return n.format(values.value);
}

export interface ChartDot {
  key: string;
  x: number;
  y: number;
  /** Index into the points array. */
  index: number;
}

/**
 * Scales points into a box: x by time between the first and last point, y
 * from the lowest to the highest shown value with 10% headroom. A single
 * point sits in the middle. No reference lines: the app does not judge
 * readings (PRD §6.12).
 */
export function chartGeometry(
  points: ChartPoint[],
  keys: string[],
  box: { width: number; height: number; pad: number }
): { paths: Record<string, string>; dots: ChartDot[]; yTicks: number[]; yMin: number; yMax: number } {
  const values = points.flatMap((p) => keys.map((k) => p.values[k]).filter((v): v is number => typeof v === "number"));
  if (values.length === 0) return { paths: {}, dots: [], yTicks: [], yMin: 0, yMax: 0 };

  let lo = Math.min(...values);
  let hi = Math.max(...values);
  const head = hi > lo ? (hi - lo) * 0.1 : Math.max(Math.abs(hi) * 0.05, 1);
  lo -= head;
  hi += head;
  const step = niceStep((hi - lo) / 4);
  const yTicks: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi + 1e-9; t += step) yTicks.push(round(t, step));

  const times = points.map((p) => Date.parse(p.at));
  const t0 = Math.min(...times);
  const t1 = Math.max(...times);
  const left = box.pad;
  const right = box.width - box.pad;
  const top = box.pad;
  const bottom = box.height - box.pad;
  const x = (t: number) => (t1 === t0 ? (left + right) / 2 : left + ((t - t0) / (t1 - t0)) * (right - left));
  const y = (v: number) => bottom - ((v - lo) / (hi - lo)) * (bottom - top);

  const paths: Record<string, string> = {};
  const dots: ChartDot[] = [];
  for (const key of keys) {
    const segs: string[] = [];
    points.forEach((p, index) => {
      const v = p.values[key];
      if (typeof v !== "number") return;
      const dx = x(times[index]);
      const dy = y(v);
      segs.push(`${segs.length === 0 ? "M" : "L"}${dx.toFixed(1)} ${dy.toFixed(1)}`);
      dots.push({ key, x: dx, y: dy, index });
    });
    paths[key] = segs.join(" ");
  }
  return { paths, dots, yTicks, yMin: lo, yMax: hi };
}

/** 1, 2 or 5 times a power of ten, at least raw. */
function niceStep(raw: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}

function round(v: number, step: number): number {
  const decimals = Math.max(0, -Math.floor(Math.log10(step)));
  return Number(v.toFixed(decimals));
}

/** The calendar day of an instant in a timezone, YYYY-MM-DD. */
export function dayOf(at: string, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
}

/**
 * "17 Des, 07.05" for a reading this year, "17 Des 2025, 07.05" before;
 * measurements: "20 Des 2026". In the workspace's timezone.
 */
export function formatPointWhen(p: ChartPoint, locale: string, timezone: string, now = new Date()): string {
  const loc = locale === "en" ? "en-GB" : "id-ID";
  const at = new Date(p.at);
  const thisYear = new Intl.DateTimeFormat("en", { timeZone: timezone, year: "numeric" });
  const sameYear = thisYear.format(at) === thisYear.format(now);
  const date = new Intl.DateTimeFormat(loc, {
    day: "numeric",
    month: "short",
    year: p.date_only || !sameYear ? "numeric" : undefined,
    timeZone: timezone,
  }).format(at);
  if (p.date_only) return date;
  const time = new Intl.DateTimeFormat(loc, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone }).format(at);
  return `${date}, ${time}`;
}

/** A measurement row's values for the delete confirmation. */
export interface MeasurementSummary {
  measured_on: string;
  weight?: number;
  height?: number;
  /** Where the profile value falls back to; null = it stays as it is. Absent when this is not the newest. */
  weightFallback?: { value: number; day: string } | null;
  heightFallback?: { value: number; day: string } | null;
}

/**
 * What deleting measurement `id` does, from every weight and height
 * measurement (range "all"). Mirrors the API: the profile falls back to the
 * next newest measurement of that field; the only one leaves it unchanged.
 */
export function summarizeMeasurementDelete(
  id: string,
  weights: ChartPoint[],
  heights: ChartPoint[],
  timezone: string
): MeasurementSummary | null {
  const pick = (list: ChartPoint[]) => {
    const own = list.filter((p) => p.source === "measurement");
    const i = own.findIndex((p) => p.id === id);
    if (i < 0) return undefined;
    // Oldest first: the newest is last. Same-day ties follow the API order.
    const isNewest = i === own.length - 1;
    const prev = own[i - 1];
    return {
      value: own[i].values.value,
      day: dayOf(own[i].at, timezone),
      fallback: isNewest ? (prev ? { value: prev.values.value, day: dayOf(prev.at, timezone) } : null) : undefined,
    };
  };
  const w = pick(weights);
  const h = pick(heights);
  if (!w && !h) return null;
  return {
    measured_on: (w ?? h)!.day,
    weight: w?.value,
    height: h?.value,
    weightFallback: w?.fallback,
    heightFallback: h?.fallback,
  };
}
