import { VITAL_SPECS } from "@/lib/constants.generated";

// formatVitalMeasurement renders a stored vital (CGR-009): single-field
// vitals as "36.8 °C", blood pressure as "120/80 mmHg". Shared by the
// timeline and the owner Hari Ini health tile.
export function formatVitalMeasurement(subcategory: string, values: Record<string, number>): string {
  const spec = VITAL_SPECS[subcategory];
  if (!spec) return "";
  if (values.systolic !== undefined && values.diastolic !== undefined) {
    return `${values.systolic}/${values.diastolic} ${spec.unit}`;
  }
  if (values.value !== undefined) {
    return `${values.value} ${spec.unit}`;
  }
  return "";
}
