import { createHmac, randomBytes } from 'node:crypto';

// One random key per process when nothing is configured outside production,
// shared by every purpose so links made by one service check in another.
let fallback: Buffer | undefined;

/**
 * The key for signed report links (downloads, unsubscribe). A configured
 * REPORT_EXPORT_SIGNING_KEY wins; otherwise a separate key is derived from the
 * private maintenance token, so a deploy needs no new setting. Without either
 * in production the key is empty and signed links stay off.
 */
export function reportSigningKey(purpose: string) {
  const configured = process.env.REPORT_EXPORT_SIGNING_KEY;
  const maintenance = process.env.BID_MAINTENANCE_TOKEN;
  const base =
    configured && configured.length >= 32
      ? Buffer.from(configured)
      : maintenance && maintenance.length >= 32
        ? Buffer.from(maintenance)
        : process.env.NODE_ENV === 'production'
          ? null
          : (fallback ??= randomBytes(32));
  if (!base) return Buffer.alloc(0);
  // The download key keeps its original derivation, so links already sent
  // keep working.
  if (configured && configured.length >= 32 && purpose === EXPORT_LINKS)
    return base;
  return createHmac('sha256', base).update(purpose).digest();
}
export const EXPORT_LINKS = 'giddydeal report export links v1';
export const UNSUBSCRIBE_LINKS = 'giddydeal report unsubscribe v1';
