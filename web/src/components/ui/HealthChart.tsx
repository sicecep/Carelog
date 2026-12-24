// Growth and vitals chart (docs/design/health-records.md §6, mockups 23–25,
// 29). A server-rendered SVG; ChartPoints adds the tap targets on screen.
// Systolic and diastolic differ by line style as well as colour, and the
// legend says so in words (RFC §21.8). Also used at print width by the
// doctor summary, where interactive is false.

import type { ChartMetric } from "@/lib/constants.generated";
import { chartGeometry, chartKeys, isGrowthMetric, type ChartPoint } from "@/lib/charts";
import { ChartPoints } from "./ChartPoints";

const W = 300;
const H = 200;
const GUTTER = 46; // y labels
const FOOT = 30; // x labels
const FONT = 17; // ≥16px at phone width

const STYLE: Record<string, { color: string; dash?: string }> = {
  value: { color: "var(--color-cat-health-ink)" },
  systolic: { color: "var(--color-cat-health-ink)" },
  diastolic: { color: "var(--color-cat-diaper-ink)", dash: "7 5" },
};

export interface HealthChartProps {
  metric: ChartMetric;
  /** Oldest first. */
  points: ChartPoint[];
  ariaLabel: string;
  /** Under the first and the last point. */
  xLabels: [string, string];
  /** One line per point for the tap detail, e.g. "134/82 · 17 Des, 07.05 · Anda". */
  details: string[];
  locale: string;
  interactive?: boolean;
  testId?: string;
}

export function HealthChart({ metric, points, ariaLabel, xLabels, details, locale, interactive = true, testId }: HealthChartProps) {
  const keys = chartKeys(metric);
  const g = chartGeometry(points, keys, { width: W - GUTTER, height: H - FOOT, pad: 12 });
  const fmt = new Intl.NumberFormat(locale === "en" ? "en-GB" : "id-ID", { maximumFractionDigits: 1 });
  const yOf = (v: number) => {
    const top = 12;
    const bottom = H - FOOT - 12;
    return bottom - ((v - g.yMin) / (g.yMax - g.yMin)) * (bottom - top);
  };
  const single = points.length < 2;

  const svg = (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={ariaLabel} data-testid={testId} className="block overflow-visible">
      {g.yTicks.map((t) => (
        <g key={t}>
          <line x1={GUTTER} x2={W} y1={yOf(t)} y2={yOf(t)} stroke="var(--color-border)" />
          <text x={0} y={yOf(t) + 6} fontSize={FONT} fill="var(--color-text-muted)">
            {fmt.format(t)}
          </text>
        </g>
      ))}
      <g transform={`translate(${GUTTER} 0)`}>
        {!single &&
          keys.map((k) => (
            <path key={k} d={g.paths[k]} fill="none" stroke={STYLE[k].color} strokeWidth={2.5} strokeDasharray={STYLE[k].dash} strokeLinejoin="round" />
          ))}
        {g.dots.map((d) => {
          const hollow = points[d.index].source === "measurement";
          return (
            <circle
              key={`${d.key}-${d.index}`}
              cx={d.x}
              cy={d.y}
              r={4.5}
              fill={hollow ? "var(--color-surface)" : STYLE[d.key].color}
              stroke={STYLE[d.key].color}
              strokeWidth={hollow ? 2.5 : 0}
            />
          );
        })}
      </g>
      <text x={GUTTER + (g.dots[0]?.x ?? 0)} y={H - 4} fontSize={FONT} fill="var(--color-text-muted)" textAnchor={single ? "middle" : "start"}>
        {xLabels[0]}
      </text>
      {!single && (
        <text x={W} y={H - 4} fontSize={FONT} fill="var(--color-text-muted)" textAnchor="end">
          {xLabels[1]}
        </text>
      )}
    </svg>
  );

  if (!interactive) return svg;

  // One tap target per point, on its first line (systolic for blood pressure).
  const seen = new Set<number>();
  const targets = g.dots
    .filter((d) => (seen.has(d.index) ? false : (seen.add(d.index), true)))
    .map((d) => ({ index: d.index, left: ((GUTTER + d.x) / W) * 100, top: (d.y / H) * 100 }));
  const rings = g.dots.map((d) => ({ index: d.index, left: ((GUTTER + d.x) / W) * 100, top: (d.y / H) * 100, color: STYLE[d.key].color }));

  return (
    <ChartPoints targets={targets} rings={rings} details={details}>
      {svg}
    </ChartPoints>
  );
}

/** Line styles in words; for weight and height, which dots are weighings. */
export function ChartLegend({ metric, points, t, testId }: { metric: ChartMetric; points: ChartPoint[]; t: (key: string) => string; testId?: string }) {
  const items: { label: string; mark: string; color: string }[] = [];
  if (metric === "blood_pressure") {
    items.push({ label: t("chartSystolic"), mark: "━", color: STYLE.value.color });
    items.push({ label: t("chartDiastolic"), mark: "╍", color: STYLE.diastolic.color });
  } else if (isGrowthMetric(metric) && points.some((p) => p.source === "measurement")) {
    items.push({ label: t("chartMeasured"), mark: "○", color: STYLE.value.color });
    if (points.some((p) => p.source === "entry")) items.push({ label: t("chartDaily"), mark: "●", color: STYLE.value.color });
  }
  if (items.length === 0) return null;
  return (
    <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-base text-[var(--color-text)]" data-testid={testId}>
      {items.map((i) => (
        <li key={i.label}>
          <span aria-hidden="true" style={{ color: i.color }}>
            {i.mark}
          </span>{" "}
          {i.label}
        </li>
      ))}
    </ul>
  );
}
