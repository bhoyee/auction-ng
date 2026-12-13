import type { Metadata } from 'next';
import { cache } from 'react';
import { notFound, permanentRedirect } from 'next/navigation';
import { buyerResourceIdSchema } from '@auction-ng/shared/buyer-schemas';
import { formatNaira } from '@auction-ng/shared/money';
import { lotPath, parseLotPath } from '@auction-ng/shared';
import { findPublicLot, publicLots } from '../../../lib/catalogue';
import { LotDetail } from '../../../components/lot-detail';
import { catalogueCards } from '../../../components/catalogue-grid';

/**
 * Readable addresses (2026-11-14): /lots/<product-name>-lot-<code>. Old
 * /lots/<uuid> links and renamed lots redirect permanently to the current
 * address, so emails and bookmarks keep working.
 */
const resolve = cache(async (segment: string) => {
  const lotNumber = parseLotPath(segment);
  const lot = lotNumber
    ? await findPublicLot({ lotNumber })
    : buyerResourceIdSchema.safeParse(segment).success
      ? await findPublicLot({ id: segment })
      : null;
  if (!lot) notFound();
  return { lot, path: lotPath(lot) };
});

/** Address part as typed; malformed %-escapes are simply not a lot. */
function safeDecode(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return '';
  }
}

const siteUrl = (
  process.env.NEXT_PUBLIC_BUYER_URL ?? 'http://localhost:3300'
).replace(/\/$/, '');
const publicApiUrl = (
  process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000'
).replace(/\/$/, '');

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const { lot, path } = await resolve(safeDecode(id));
  const description = `${lot.title}. Bidding starts at ${formatNaira(lot.startPriceKobo)} (retail estimate ${formatNaira(lot.retailPriceKobo)}). Collect from ${lot.location.name}.`;
  const photo = lot.images[0];
  // WhatsApp and Facebook skip WebP photos, so previews use the API's JPEG.
  const image =
    photo && /^https?:/.test(photo.url)
      ? {
          url: `${publicApiUrl}/lots/${lot.id}/share.jpg?v=${photo.id}`,
          width: 1200,
          height: 630,
          type: 'image/jpeg',
          alt: lot.title,
        }
      : null;
  return {
    title: `${lot.title} · GiddyDeal`,
    description,
    alternates: { canonical: siteUrl + path },
    openGraph: {
      title: lot.title,
      description,
      url: siteUrl + path,
      siteName: 'GiddyDeal',
      locale: 'en_NG',
      type: 'website',
      ...(image ? { images: [image] } : {}),
    },
    twitter: {
      card: image ? 'summary_large_image' : 'summary',
      title: lot.title,
      description,
      ...(image ? { images: [image.url] } : {}),
    },
  };
}

export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { lot, path } = await resolve(safeDecode(id));
  if (`/lots/${safeDecode(id)}` !== path) permanentRedirect(path);
  const similar = await publicLots({
    categoryId: lot.categoryId,
    limit: 8,
  }).catch(() => null);
  return (
    <LotDetail
      lot={{
        id: lot.id,
        status: lot.status,
        title: lot.title,
        lotNumber: lot.lotNumber,
        description: lot.description,
        condition: lot.condition,
        startPriceKobo: lot.startPriceKobo,
        retailPriceKobo: lot.retailPriceKobo,
        endsAt: lot.endsAt,
        startsAt: lot.startsAt,
        comingSoon: lot.comingSoon,
        included: lot.included,
        defects: lot.defects,
        brand: lot.brand,
        details: lot.details,
        bidCount: lot.bidCount,
        fixedPriceKobo: lot.fixedPriceKobo,
        category: { id: lot.category.id, name: lot.category.name },
        location: { name: lot.location.name, address: lot.location.address },
        images: lot.images.map(({ url, thumbnailUrl }) => ({
          url,
          thumbnailUrl,
        })),
      }}
      similar={catalogueCards(
        similar?.items.filter((item) => item.id !== lot.id).slice(0, 6) ?? [],
      )}
      serverTime={similar?.serverTime}
    />
  );
}
