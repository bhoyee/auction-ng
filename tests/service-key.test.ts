import { afterEach, expect, it, vi } from 'vitest';
import {
  parseServiceAuthorization,
  serviceAuthorization,
  serviceKeyRules,
} from '../packages/shared/src/service-key';
import {
  internalCallAllowed,
  UsedServiceKeys,
} from '../apps/api/src/security/internal-job';

// Keys for private calls between our services (2026-12-15).
const secret = 'k'.repeat(40);
const path = '/internal/risk/scan';
const call = (
  authorization: string | undefined,
  options: { url?: string; body?: string; method?: string } = {},
) => ({
  method: options.method ?? 'POST',
  url: options.url ?? path,
  headers: { authorization },
  rawBody: options.body === undefined ? undefined : Buffer.from(options.body),
});
const fresh = () => new UsedServiceKeys(Date.now() - 600_000);

afterEach(() => vi.useRealTimers());

it('accepts a call signed for this job and never shows the secret', async () => {
  const key = await serviceAuthorization(secret, path, '{"a":1}');
  expect(key).not.toContain(secret);
  expect(parseServiceAuthorization(key)).not.toBeNull();
  expect(
    await internalCallAllowed(call(key, { body: '{"a":1}' }), secret, fresh()),
  ).toBe(true);
});

it('refuses a copied key the second time', async () => {
  const used = fresh();
  const key = await serviceAuthorization(secret, path);
  expect(await internalCallAllowed(call(key), secret, used)).toBe(true);
  expect(await internalCallAllowed(call(key), secret, used)).toBe(false);
});

it('refuses a key used for another job, body, method or query', async () => {
  const key = await serviceAuthorization(secret, path, '{}');
  for (const changed of [
    { url: '/internal/withdrawals/process', body: '{}' },
    { body: '{"force":true}' },
    { body: undefined },
    { body: '{}', method: 'GET' },
    { body: '{}', url: path + '?all=1' },
  ])
    expect(await internalCallAllowed(call(key, changed), secret, fresh())).toBe(
      false,
    );
});

it('refuses old keys, keys from the future and keys made before a restart', async () => {
  const now = Date.now();
  const at = (offset: number) =>
    serviceAuthorization(secret, path, '', now + offset);
  for (const offset of [
    -serviceKeyRules.maxAgeMs - 1_000,
    serviceKeyRules.maxAheadMs + 1_000,
  ])
    expect(
      await internalCallAllowed(call(await at(offset)), secret, fresh()),
    ).toBe(false);
  expect(
    await internalCallAllowed(
      call(await at(-20_000)),
      secret,
      new UsedServiceKeys(now),
    ),
  ).toBe(false);
});

it('refuses forged, damaged and missing keys, and an unset or short secret', async () => {
  const key = await serviceAuthorization(secret, path);
  const other = await serviceAuthorization('x'.repeat(40), path);
  const longer = key.replace(/\.(\d{13})\./, (_m: string, t: string) => {
    return `.${Number(t) + 1}.`;
  });
  for (const header of [
    other,
    longer,
    key.slice(0, -1),
    key + '0',
    'Service v1',
    'Service ' + secret,
    // The plain key of earlier versions.
    'Bearer ' + secret,
    'Bearer ' + 'x'.repeat(40),
    '',
    undefined,
  ])
    expect(await internalCallAllowed(call(header), secret, fresh())).toBe(
      false,
    );
  expect(await internalCallAllowed(call(key), undefined, fresh())).toBe(false);
  expect(await internalCallAllowed(call(key), 'short', fresh())).toBe(false);
  await expect(serviceAuthorization('short', path)).rejects.toThrow('32');
});

it('keeps working when the server clock is set back after a start', async () => {
  const now = Date.now();
  const key = await serviceAuthorization(secret, path, '', now);
  const startedFast = now + 600_000;
  expect(
    await internalCallAllowed(
      call(key),
      secret,
      new UsedServiceKeys(startedFast, () => 70_000),
    ),
  ).toBe(true);
});

it('forgets used keys once they have expired', () => {
  const start = Date.now();
  const used = new UsedServiceKeys(start);
  for (let i = 0; i < 1000; i++) used.accept('n' + i, start, start);
  expect(used.size).toBe(1000);
  const later = start + 120_000;
  expect(used.accept('late', later, later)).toBe(true);
  expect(used.size).toBe(1);
});
