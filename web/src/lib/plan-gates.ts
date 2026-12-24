import { PLAN_LIMITS, type Plan } from "@/lib/constants.generated";

/**
 * Features gated by plan (plan gating, 2026-12-24). An unknown or unread plan
 * ("" when the workspace could not be loaded) is treated as unlocked: the API
 * is the authority and answers 403 upgrade_required, which pages also handle.
 */
function limitsFor(plan: string) {
  return (PLAN_LIMITS as Record<string, (typeof PLAN_LIMITS)[Plan] | undefined>)[plan];
}

/** Medication, vaccines, visits and the full health card are Starter and Pro. */
export function healthRecordsLocked(plan: string): boolean {
  const l = limitsFor(plan);
  return l !== undefined && !l.healthRecords;
}

/** Shift check-in, the handoff and the shift history are Pro only. */
export function shiftsLocked(plan: string): boolean {
  const l = limitsFor(plan);
  return l !== undefined && !l.shifts;
}
