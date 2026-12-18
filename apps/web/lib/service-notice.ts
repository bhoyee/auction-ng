import {
  publicServiceNoticeSchema,
  type ServiceNotice,
} from '@auction-ng/shared/service-notice';

// The status message at the top of every page (2026-12-17). Read on the
// server with the same 30-second cache as the catalogue, so it adds no
// script to the page. If it can't be read, the page loads without it.
const serverApi =
  process.env.API_INTERNAL_URL ??
  process.env.NEXT_PUBLIC_API_URL ??
  'http://localhost:4000';

export async function readServiceNotice(): Promise<ServiceNotice | null> {
  try {
    const response = await fetch(new URL('/service-notice', serverApi), {
      next: { revalidate: 30 },
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return null;
    const { notice } = publicServiceNoticeSchema.parse(await response.json());
    // The cache can outlive a message by a few seconds.
    return notice && new Date(notice.endsAt) > new Date() ? notice : null;
  } catch {
    return null;
  }
}
