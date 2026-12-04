// Contributor colours (DESIGN.md §2.4, RPT-001): who logged an entry is
// always shown with their name, role and colour. The owner is lavender;
// caregivers take c1–c5 in the order they joined the workspace, so a person
// keeps their colour from day to day.

export type ContributorTone = "owner" | "c1" | "c2" | "c3" | "c4" | "c5";

const CAREGIVER_TONES: ContributorTone[] = ["c1", "c2", "c3", "c4", "c5"];

/** Text colour per tone (the dot and the contributor line). */
export const CONTRIBUTOR_INK: Record<ContributorTone, string> = {
  owner: "text-[var(--color-contrib-owner-ink)]",
  c1: "text-[var(--color-contrib-c1-ink)]",
  c2: "text-[var(--color-contrib-c2-ink)]",
  c3: "text-[var(--color-contrib-c3-ink)]",
  c4: "text-[var(--color-contrib-c4-ink)]",
  c5: "text-[var(--color-contrib-c5-ink)]",
};

/** Soft fill per tone (avatars on the care team). */
export const CONTRIBUTOR_SOFT: Record<ContributorTone, string> = {
  owner: "bg-[var(--color-contrib-owner-soft)]",
  c1: "bg-[var(--color-contrib-c1-soft)]",
  c2: "bg-[var(--color-contrib-c2-soft)]",
  c3: "bg-[var(--color-contrib-c3-soft)]",
  c4: "bg-[var(--color-contrib-c4-soft)]",
  c5: "bg-[var(--color-contrib-c5-soft)]",
};

/** Dot fill per tone: the ink, which is ≥3:1 on the page (a 10px marker). */
export const CONTRIBUTOR_DOT: Record<ContributorTone, string> = {
  owner: "bg-[var(--color-contrib-owner-ink)]",
  c1: "bg-[var(--color-contrib-c1-ink)]",
  c2: "bg-[var(--color-contrib-c2-ink)]",
  c3: "bg-[var(--color-contrib-c3-ink)]",
  c4: "bg-[var(--color-contrib-c4-ink)]",
  c5: "bg-[var(--color-contrib-c5-ink)]",
};

export interface ContributorMember {
  user_id: string;
  role: string;
  joined_at: string;
}

/** Tone per user id: owners lavender, everyone else c1–c5 by join order. */
export function contributorTones(members: readonly ContributorMember[]): Map<string, ContributorTone> {
  const tones = new Map<string, ContributorTone>();
  const others = members
    .filter((m) => m.role !== "owner")
    .sort((a, b) => a.joined_at.localeCompare(b.joined_at));
  others.forEach((m, i) => tones.set(m.user_id, CAREGIVER_TONES[i % CAREGIVER_TONES.length]));
  for (const m of members) if (m.role === "owner") tones.set(m.user_id, "owner");
  return tones;
}

/** A contributor's tone, falling back by role for someone no longer a member. */
export function toneFor(tones: Map<string, ContributorTone>, userId: string, role?: string): ContributorTone {
  return tones.get(userId) ?? (role === "owner" ? "owner" : "c5");
}
