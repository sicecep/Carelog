import {
  Utensils,
  Moon,
  Baby,
  Pill,
  Smile,
  HeartPulse,
  NotebookPen,
  Blocks,
  BookOpen,
  HandHeart,
  type LucideIcon,
} from "lucide-react";
import { type LogCategory, type Module } from "@/lib/constants.generated";

type CategoryId = Module & LogCategory;

// One icon and one colour per category, used everywhere a category appears
// (DESIGN.md §9). Class strings are literal so Tailwind can see them.
const CATEGORY_STYLES = {
  meal: { icon: Utensils, soft: "bg-[var(--color-cat-meal-soft)]", ink: "text-[var(--color-cat-meal-ink)]" },
  medication: { icon: Pill, soft: "bg-[var(--color-cat-medication-soft)]", ink: "text-[var(--color-cat-medication-ink)]" },
  activity: { icon: Blocks, soft: "bg-[var(--color-cat-activity-soft)]", ink: "text-[var(--color-cat-activity-ink)]" },
  sleep: { icon: Moon, soft: "bg-[var(--color-cat-sleep-soft)]", ink: "text-[var(--color-cat-sleep-ink)]" },
  diaper: { icon: Baby, soft: "bg-[var(--color-cat-diaper-soft)]", ink: "text-[var(--color-cat-diaper-ink)]" },
  mood: { icon: Smile, soft: "bg-[var(--color-cat-mood-soft)]", ink: "text-[var(--color-cat-mood-ink)]" },
  health: { icon: HeartPulse, soft: "bg-[var(--color-cat-health-soft)]", ink: "text-[var(--color-cat-health-ink)]" },
  learning: { icon: BookOpen, soft: "bg-[var(--color-cat-learning-soft)]", ink: "text-[var(--color-cat-learning-ink)]" },
  therapy: { icon: HandHeart, soft: "bg-[var(--color-cat-therapy-soft)]", ink: "text-[var(--color-cat-therapy-ink)]" },
  note: { icon: NotebookPen, soft: "bg-[var(--color-cat-note-soft)]", ink: "text-[var(--color-cat-note-ink)]" },
} as const satisfies Record<CategoryId, { icon: LucideIcon; soft: string; ink: string }>;

/** PRD order (LOG-002.1): Meals, Meds, Activities, Sleep, Diaper, Mood, Health, Learning, Therapy, Notes. */
export const CATEGORY_ORDER = Object.keys(CATEGORY_STYLES) as CategoryId[];

const FALLBACK = CATEGORY_STYLES.note;

/** A category's icon, soft fill class and ink class (DESIGN.md §9). The
 *  Hari Ini tiles fill a whole tile with `soft` and draw the icon in `ink`. */
export function categoryStyle(category: string) {
  return CATEGORY_STYLES[category as CategoryId] ?? FALLBACK;
}

const SIZES = {
  md: { box: "h-10 w-10", icon: 22 },
  lg: { box: "h-12 w-12", icon: 28 },
} as const;

interface CategoryIconProps {
  category: string;
  size?: keyof typeof SIZES;
}

/** The category icon in a soft circle of the category's colour. Decorative:
 *  the category label always sits next to it. */
export function CategoryIcon({ category, size = "md" }: CategoryIconProps) {
  const style = categoryStyle(category);
  const { box, icon } = SIZES[size];
  const Icon = style.icon;
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full ${box} ${style.soft} ${style.ink}`}
      aria-hidden="true"
    >
      <Icon size={icon} />
    </span>
  );
}
