import { lotPath } from '@auction-ng/shared';

/**
 * What the app's Share button sends (owner request 2026-12-13): the public
 * web address, not the app-only giddydeal:// link, so anyone can open it and
 * WhatsApp and other apps show the item photo preview.
 */
export function lotShare(
  lot: { id: string; title: string; lotNumber: string },
  webUrl: string,
) {
  const url = new URL(lotPath(lot), webUrl).href;
  // The link lives in the message only: iOS would send a separate url twice.
  return {
    title: lot.title,
    message: `${lot.title}\nBid on GiddyDeal: ${url}`,
  };
}
