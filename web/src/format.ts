import { t } from "./i18n";

const UNITS = ["B", "KB", "MB", "GB", "TB"];

/** Formats a byte count with 1024-based units, e.g. 1536 → "1.5 KB". */
export function formatBytes(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  return unit === 0 ? `${value} B` : `${value.toFixed(1)} ${UNITS[unit]}`;
}

/** Time played in hours and minutes: "45m", "14h 33m". */
export function playedFor(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** Whole days since the console's UTC time text ("2026-11-27 18:01:41.970"). */
export const daysSince = (text: string, now = Date.now()) => Math.floor((now - Date.parse(text.replace(" ", "T") + "Z")) / 86400000);

/** How long ago the console's UTC time text was, in whole days: "Today", "Yesterday", "16 days ago", then months and years. */
export function playedAgo(text: string, now = Date.now()): string {
  const days = daysSince(text, now);
  if (!(days >= 1)) return t("Today");
  if (days === 1) return t("Yesterday");
  if (days < 60) return t("{n} days ago", { n: days });
  return days < 730 ? t("{n} months ago", { n: Math.floor(days / 30) }) : t("{n} years ago", { n: Math.floor(days / 365) });
}
