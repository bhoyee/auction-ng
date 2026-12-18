import { publicServiceNoticeSchema } from '@auction-ng/shared/service-notice';

/** The status message buyers see, or null (2026-12-17). Never throws: a
 * missing message must never break a screen. */
export async function readServiceNotice(baseUrl: string) {
  try {
    const response = await fetch(new URL('/service-notice', baseUrl), {
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    return publicServiceNoticeSchema.parse(await response.json()).notice;
  } catch {
    return null;
  }
}
