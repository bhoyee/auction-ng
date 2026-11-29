/**
 * Upcoming Deals on the home page (web and app). Dated deals first, soonest
 * go-live first; then deals announced as "Coming soon, date to be announced"
 * (2026-11-29: they were missing because only dated deals were read). Kept
 * free of schema code for the home page's first load.
 */
export const HOME_UPCOMING_MAX = 8;

type UpcomingLot = {
  id: string;
  status: string;
  startsAt: string;
  comingSoon?: boolean;
};

export function homeUpcoming<T extends UpcomingLot>(
  dated: readonly T[],
  comingSoon: readonly T[],
  now: number,
  max = HOME_UPCOMING_MAX,
): T[] {
  const scheduled = dated
    .filter(
      (lot) => lot.status === 'scheduled' && Date.parse(lot.startsAt) > now,
    )
    .sort(
      (a, b) =>
        Date.parse(a.startsAt) - Date.parse(b.startsAt) ||
        a.id.localeCompare(b.id),
    );
  const seen = new Set(scheduled.map((lot) => lot.id));
  const soon = comingSoon.filter((lot) => lot.comingSoon && !seen.has(lot.id));
  return [...scheduled, ...soon].slice(0, max);
}
