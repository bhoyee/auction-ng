import type { IncomingMessage } from 'node:http';
import { isPrivateAddress, trustForwardedClientIp } from '@auction-ng/shared';

export const CLIENT_COUNTRY_HEADER = 'x-client-country';
/** Cloudflare's code for the Tor network: never one of a person's usual places. */
export const TOR_COUNTRY = 'T1';

/**
 * The visitor's country from Cloudflare, passed on by Caddy, which always
 * overwrites the header. Believed on the same terms as X-Client-IP. Null when
 * unknown (local development, or calls from our own services).
 */
export function clientCountry(
  request: Pick<IncomingMessage, 'socket' | 'headers'>,
) {
  if (
    !trustForwardedClientIp(process.env.TRUST_PROXY_CLIENT_IP) ||
    !isPrivateAddress(request.socket.remoteAddress ?? '')
  )
    return null;
  const value = request.headers[CLIENT_COUNTRY_HEADER];
  if (typeof value !== 'string') return null;
  const code = value.trim().toUpperCase();
  // XX is Cloudflare's "unknown".
  return /^[A-Z][A-Z0-9]$/.test(code) && code !== 'XX' ? code : null;
}
