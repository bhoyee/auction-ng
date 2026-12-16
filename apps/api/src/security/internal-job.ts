import {
  applyDecorators,
  SetMetadata,
  type CanActivate,
  type ExecutionContext,
  NotFoundException,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import {
  CLIENT_IP_HEADER,
  parseServiceAuthorization,
  serviceKeyRules,
  serviceSignature,
  trustForwardedClientIp,
} from '@auction-ng/shared';
import { Public } from '../auth/auth-guard';

export type InternalSecret =
  | 'BID_MAINTENANCE_TOKEN'
  | 'RECONCILIATION_TOKEN'
  | 'SEARCH_SYNC_TOKEN'
  | 'SUPPORT_DELIVERY_TOKEN';

const same = (expected: string, actual: string) => {
  const a = Buffer.from(expected),
    b = Buffer.from(actual);
  return a.length === b.length && timingSafeEqual(a, b);
};

const keepMs = serviceKeyRules.maxAgeMs + serviceKeyRules.maxAheadMs;
const sinceNow = () => {
  const start = performance.now();
  return () => performance.now() - start;
};

/**
 * Remembers used signatures until they expire. It is kept in memory so the bid
 * path gains no new dependency; keys made before this process started are
 * refused, so a restart cannot make an old one usable again.
 */
export class UsedServiceKeys {
  private readonly used = new Map<string, number>();
  /** Uptime comes from a clock that corrections to the time never move. */
  constructor(
    private readonly startedAt = Date.now(),
    private readonly uptime: () => number = sinceNow(),
  ) {}

  get size() {
    return this.used.size;
  }

  accept(nonce: string, issuedAt: number, now = Date.now()) {
    if (
      // Only while a key from before the start could still be young enough: a
      // server clock set back later must not stop every job.
      (this.uptime() < keepMs &&
        issuedAt < this.startedAt - serviceKeyRules.maxAheadMs) ||
      issuedAt < now - serviceKeyRules.maxAgeMs ||
      issuedAt > now + serviceKeyRules.maxAheadMs
    )
      return false;
    // Insertion order is close to expiry order, so this stops early.
    for (const [key, expires] of this.used) {
      if (expires > now) break;
      this.used.delete(key);
    }
    if (this.used.has(nonce)) return false;
    this.used.set(nonce, now + keepMs);
    return true;
  }
}

const usedKeys = new UsedServiceKeys();

export async function internalCallAllowed(
  request: Pick<IncomingMessage, 'headers' | 'method' | 'url'> & {
    rawBody?: Buffer;
  },
  secret: string | undefined,
  used = usedKeys,
) {
  if (!secret || secret.length < serviceKeyRules.minSecretLength) return false;
  const header = request.headers.authorization;
  // Until the running worker signs its calls: the plain key still works. The
  // next release removes this line (docs/specs/internal-connections.md).
  if (header?.startsWith('Bearer ')) return same('Bearer ' + secret, header);
  const key = parseServiceAuthorization(header);
  if (!key || request.method !== 'POST' || !request.url) return false;
  const expected = await serviceSignature({
    secret,
    path: request.url,
    issuedAt: key.issuedAt,
    nonce: key.nonce,
    body: request.rawBody?.toString('utf8') ?? '',
  });
  // The signature first, so only genuine keys take up memory.
  return same(expected, key.signature) && used.accept(key.nonce, key.issuedAt);
}

function internalJobGuard(secret: InternalSecret): CanActivate {
  return {
    async canActivate(context: ExecutionContext) {
      const request = context
        .switchToHttp()
        .getRequest<IncomingMessage & { rawBody?: Buffer }>();
      // Caddy adds this header to everything from the internet and blocks these
      // paths. If that block is ever lost, they still do not exist from outside.
      if (
        trustForwardedClientIp(process.env.TRUST_PROXY_CLIENT_IP) &&
        request.headers[CLIENT_IP_HEADER] !== undefined
      )
        throw new NotFoundException();
      if (!(await internalCallAllowed(request, process.env[secret])))
        throw new UnauthorizedException();
      return true;
    },
  };
}

/** A route only our own worker may call, with a key signed for this call. */
export const InternalJob = (secret: InternalSecret) =>
  applyDecorators(
    Public(),
    SetMetadata('internal:secret', secret),
    UseGuards(internalJobGuard(secret)),
  );
