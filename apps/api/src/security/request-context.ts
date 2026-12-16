import { AsyncLocalStorage } from 'node:async_hooks';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { maskStaffIp, staffDeviceLabel } from '../auth/staff-sign-in-device';
import { clientCountry } from './client-country';
import { clientIp } from './client-ip';

/** Where the current request came from, for the audit log and staff policy. */
export type RequestContext = {
  ipMasked: string;
  country: string | null;
  /** Browser and system, such as "Chrome on Windows"; null when unknown. */
  device?: string | null;
  sessionId?: string;
  /** Set while answering a signed-in buyer: the only rows they may see. */
  buyerId?: string;
};
const storage = new AsyncLocalStorage<RequestContext>();
export const requestContext = () => storage.getStore();
export const runInRequestContext = <T>(
  context: RequestContext,
  work: () => T,
) => storage.run(context, work);

function device(request: IncomingMessage) {
  const label = staffDeviceLabel(request.headers['user-agent']);
  return label.includes(' on ') ? label : null;
}

export function requestContextMiddleware(
  request: IncomingMessage,
  _response: ServerResponse,
  next: () => void,
) {
  storage.run(
    {
      ipMasked: maskStaffIp(clientIp(request)),
      country: clientCountry(request),
      device: device(request),
    },
    next,
  );
}

/** Fills in where an audited action came from, unless the caller said so. */
export function withAuditOrigin<T extends object>(data: T): T {
  const context = storage.getStore();
  if (!context) return data;
  return {
    ipMasked: context.ipMasked,
    country: context.country,
    sessionId: context.sessionId ?? null,
    ...data,
  };
}
