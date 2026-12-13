import { describe, expect, it } from 'vitest';
import { lotShare } from '../apps/mobile/lib/lot-share';

describe('mobile lot sharing', () => {
  const lot = {
    id: 'bd3e9346-700a-4c0d-97b5-539c9fe297d7',
    title: "Floerns Women's Ruffle Cami Dress",
    lotNumber: 'LOT-M97WDJKM',
  };

  it('shares the public web address, never the app-only link', () => {
    const share = lotShare(lot, 'https://beta.giddydeal.ng');
    expect(share.message).toBe(
      "Floerns Women's Ruffle Cami Dress\nBid on GiddyDeal: https://beta.giddydeal.ng/lots/floerns-women-s-ruffle-cami-dress-lot-m97wdjkm",
    );
    expect(share.message).not.toContain('giddydeal://');
    expect(share.title).toBe(lot.title);
  });

  it('falls back to the lot ID address for an old lot number', () => {
    expect(
      lotShare({ ...lot, lotNumber: 'OLD-1' }, 'https://beta.giddydeal.ng')
        .message,
    ).toContain(`https://beta.giddydeal.ng/lots/${lot.id}`);
  });
});
