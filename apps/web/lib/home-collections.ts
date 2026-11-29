import type { CatalogueLot } from '@auction-ng/shared/catalogue-schemas';
// Small schema-free modules: the home page's first load must not build every
// validation schema in the app (the main entry does).
import { imageRules } from '@auction-ng/shared/image-rules';
import {
  merchandisingRules,
  topDealEligible,
} from '@auction-ng/shared/merchandising';

/** Reserve each lot once, so browsing another home rail reveals new inventory. */
type HomeLot = Pick<
  CatalogueLot,
  | 'id'
  | 'status'
  | 'endsAt'
  | 'categoryId'
  | 'retailPriceKobo'
  | 'startPriceKobo'
  | 'isTopDeal'
  | 'topDealOrder'
> & { thumbnail: { thumbnailUrl: string } | null };
export function homeCollections<T extends HomeLot>(items: T[], now: number) {
  const active = items.filter(
    (lot) =>
      (lot.status === 'open' || lot.status === 'closing') &&
      Date.parse(lot.endsAt) > now,
  );
  const used = new Set<string>();
  const photos = new Set<string>();
  const take = (lots: T[], count = 10) =>
    lots.reduce<T[]>((selected, lot) => {
      const photo = lot.thumbnail?.thumbnailUrl;
      if (
        selected.length < count &&
        !used.has(lot.id) &&
        (!photo || !photos.has(photo))
      ) {
        used.add(lot.id);
        if (photo) photos.add(photo);
        selected.push(lot);
      }
      return selected;
    }, []);
  const closing = take(
    active.filter(
      (lot) =>
        Date.parse(lot.endsAt) - now <= merchandisingRules.closingWindowMs,
    ),
    6,
  );
  const rankedDeals = active
    .filter((lot) => topDealEligible(lot, now))
    .sort(
      (a, b) => a.topDealOrder - b.topDealOrder || a.id.localeCompare(b.id),
    );
  const deals = take(rankedDeals);
  return { closing, deals };
}

/** Returning buyers see the next genuine closing opportunities before featured stock. */
export function buyerHomeCollections<T extends HomeLot>(
  items: T[],
  now: number,
) {
  const ordered = [...items].sort(
    (a, b) =>
      Date.parse(a.endsAt) - Date.parse(b.endsAt) || a.id.localeCompare(b.id),
  );
  const closing = homeCollections(ordered, now).closing.slice(0, 4);
  const used = new Set(closing.map((lot) => lot.id));
  const ending = ordered
    .filter((lot) => {
      const remaining = Date.parse(lot.endsAt) - now;
      return (
        (lot.status === 'open' || lot.status === 'closing') &&
        remaining > merchandisingRules.closingWindowMs &&
        remaining <= imageRules.endingSoonMs
      );
    })
    .filter((lot) => {
      if (used.has(lot.id)) return false;
      used.add(lot.id);
      return true;
    })
    .slice(0, 4);
  const endingIds = new Set(ending.map((lot) => lot.id));
  const deals = homeCollections(
    items.filter((lot) => !endingIds.has(lot.id)),
    now,
  ).deals.slice(0, 4);
  return { closing, ending, deals };
}

/**
 * Upcoming Deals on the home page (owner request 2026-11-28): up to two rows
 * (8 on wide screens; phones show the first 4), soonest first, only items
 * that haven't started yet.
 */
export const HOME_UPCOMING_MAX = 8;
export function homeUpcoming<
  T extends Pick<CatalogueLot, 'id' | 'status' | 'startsAt'>,
>(items: readonly T[], now: number, max = HOME_UPCOMING_MAX): T[] {
  return items
    .filter(
      (lot) => lot.status === 'scheduled' && Date.parse(lot.startsAt) > now,
    )
    .sort(
      (a, b) =>
        Date.parse(a.startsAt) - Date.parse(b.startsAt) ||
        a.id.localeCompare(b.id),
    )
    .slice(0, max);
}
