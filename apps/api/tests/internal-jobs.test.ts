import 'reflect-metadata';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { serviceAuthorization } from '@auction-ng/shared';
import { createApi } from '../src/app';

// Private worker routes (docs/specs/internal-connections.md): every one is
// found by its decorator and attacked over HTTP.
type Job = { path: string; secret: string };
const jobs: Job[] = [];
const secrets = [
  'BID_MAINTENANCE_TOKEN',
  'RECONCILIATION_TOKEN',
  'SEARCH_SYNC_TOKEN',
  'SUPPORT_DELIVERY_TOKEN',
];
const before = new Map(
  [...secrets, 'TRUST_PROXY_CLIENT_IP'].map((k) => [k, process.env[k]]),
);
const otherPublic: string[] = [];
let app: INestApplication, base: string;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory())
      return name === 'generated' ? [] : files(path);
    return /controller\.ts$/.test(name) ? [path] : [];
  });
}

beforeAll(async () => {
  secrets.forEach((k, i) => (process.env[k] = `${i}`.repeat(40)));
  for (const file of files(join(__dirname, '../src'))) {
    const mod = (await import(pathToFileURL(file).href)) as Record<
      string,
      unknown
    >;
    for (const value of Object.values(mod)) {
      if (typeof value !== 'function') continue;
      const prefix = Reflect.getMetadata('path', value) as string | undefined;
      if (prefix === undefined) continue;
      const proto = (value as { prototype: object }).prototype;
      for (const key of Object.getOwnPropertyNames(proto)) {
        const handler = (proto as Record<string, unknown>)[key];
        if (key === 'constructor' || typeof handler !== 'function') continue;
        const route = Reflect.getMetadata('path', handler) as
          string | undefined;
        if (route === undefined) continue;
        const path =
          '/' +
          [prefix, route]
            .map((p) => p.replace(/^\/|\/$/g, ''))
            .filter(Boolean)
            .join('/');
        const secret = Reflect.getMetadata('internal:secret', handler) as
          string | undefined;
        if (secret) jobs.push({ path, secret });
        else if (Reflect.getMetadata('auth:public', handler))
          otherPublic.push(path);
      }
    }
  }
  app = await createApi({
    databaseUrl: process.env.AUTH_TEST_DATABASE_URL,
    mode: 'local',
  });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
}, 120_000);
afterAll(async () => {
  await app?.close();
  for (const [k, v] of before)
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
});

const send = (
  path: string,
  authorization?: string,
  headers: Record<string, string> = {},
) =>
  fetch(base + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(authorization ? { Authorization: authorization } : {}),
      ...headers,
    },
    body: '{}',
  });

it('finds every private route, and Caddy blocks each one', () => {
  expect(jobs).toHaveLength(24);
  // No internal address may be open without a service key.
  expect(
    otherPublic.filter((p) => /^\/internal|reconcile|maintain/.test(p)),
  ).toEqual([]);
  const rule = /@private path (.+)/.exec(
    readFileSync(join(__dirname, '../../../infra/Caddyfile'), 'utf8'),
  )?.[1];
  const blocked = (rule ?? '').trim().split(/\s+/);
  for (const { path } of jobs)
    expect(
      blocked.some((b) =>
        b.endsWith('*') ? path.startsWith(b.slice(0, -1)) : path === b,
      ),
      path,
    ).toBe(true);
  // Payment and email providers must still get through.
  for (const open of ['/payments/webhook', '/webhooks/brevo/email'])
    expect(otherPublic).toContain(open);
});

it('does not name the software behind the site', async () => {
  expect((await fetch(base + '/health')).headers.has('x-powered-by')).toBe(
    false,
  );
  const caddy = readFileSync(
    join(__dirname, '../../../infra/Caddyfile'),
    'utf8',
  );
  for (const name of ['Server', 'X-Powered-By', 'Via'])
    expect(caddy).toMatch(new RegExp(`^\\s*-${name}$`, 'm'));
});

it('refuses no key, a wrong key and a key signed for a different job', async () => {
  for (const { path, secret } of jobs) {
    const value = process.env[secret] ?? '';
    const elsewhere = jobs.find((j) => j.path !== path)?.path ?? '/';
    for (const key of [
      undefined,
      'Bearer ' + 'z'.repeat(40),
      // The plain key of earlier versions.
      'Bearer ' + value,
      await serviceAuthorization('z'.repeat(40), path, '{}'),
      await serviceAuthorization(value, elsewhere, '{}'),
      await serviceAuthorization(value, path, '{"changed":true}'),
    ])
      expect((await send(path, key)).status, path).toBe(401);
  }
});

it('does not exist for a visitor, even one holding a genuine key', async () => {
  process.env.TRUST_PROXY_CLIENT_IP = 'true';
  try {
    for (const { path, secret } of jobs)
      expect(
        (
          await send(
            path,
            await serviceAuthorization(process.env[secret] ?? '', path, '{}'),
            { 'X-Client-IP': '203.0.113.9' },
          )
        ).status,
        path,
      ).toBe(404);
  } finally {
    delete process.env.TRUST_PROXY_CLIENT_IP;
  }
});

it('runs the job once for a genuine key and refuses its replay', async () => {
  const path = '/internal/finance/ledger/float';
  const key = await serviceAuthorization(
    process.env.BID_MAINTENANCE_TOKEN ?? '',
    path,
    '{}',
  );
  expect((await send(path, key)).status).toBe(200);
  expect((await send(path, key)).status).toBe(401);
});
