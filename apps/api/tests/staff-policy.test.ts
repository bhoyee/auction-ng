import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomInt, randomUUID } from 'node:crypto';
import { createApi } from '../src/app';
import { AuthService } from '../src/auth/auth-service';
import {
  hashStaffPassword,
  newTotpSecret,
  totpCode,
} from '../src/auth/staff-crypto';
import { encryptPii, hashPii } from '../src/security/pii';

// The staff access policy over HTTP (2026-12-15): ordinary staff carry on as
// before; unusual sign-ins, stolen sessions and overdue two-step are stopped.
const DAY = 24 * 60 * 60_000;
const password = 'synthetic staff policy password';
const origin = 'http://localhost:3301';
let app: Awaited<ReturnType<typeof createApi>>;
let auth: AuthService;
let base: string;
let passwordHash: string;
let clock = Date.parse('2027-01-11T10:00:00.000Z');
const codes = new Map<string, string>();
const trust = process.env.TRUST_PROXY_CLIENT_IP;

beforeAll(async () => {
  const url = process.env.SYSTEM_HEALTH_TEST_DATABASE_URL;
  if (
    process.env.NODE_ENV !== 'test' ||
    !url ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname)
  )
    throw new Error('Isolated database required.');
  // The test plays Caddy: it sets the visitor's address and country.
  process.env.TRUST_PROXY_CLIENT_IP = 'true';
  app = await createApi({
    databaseUrl: url,
    mode: 'local',
    origins: [origin],
    now: () => clock,
    emailProvider: {
      async sendCode(email, code) {
        codes.set(email, code);
      },
    },
  });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  auth = app.get(AuthService);
  passwordHash = await hashStaffPassword(password);
});
afterAll(async () => {
  if (trust === undefined) delete process.env.TRUST_PROXY_CLIENT_IP;
  else process.env.TRUST_PROXY_CLIENT_IP = trust;
  await app?.close();
});

const address = () =>
  `102.${randomInt(0, 255)}.${randomInt(0, 255)}.${randomInt(1, 255)}`;
async function person(twoStep = false, role = 'admin') {
  const email = `${randomUUID()}@example.test`;
  const secret = newTotpSecret();
  const user = await auth.db.user.create({
    data: {
      name: 'Synthetic policy staff',
      role,
      authenticatorEnabled: twoStep,
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      emailVerifiedAt: new Date(clock),
      staffCredential: {
        create: {
          passwordHash,
          ...(twoStep
            ? { totpSecretCiphertext: encryptPii(secret, 'staff-totp') }
            : {}),
        },
      },
    },
  });
  return { id: user.id, email, secret, device: randomUUID() as string };
}
type Person = Awaited<ReturnType<typeof person>>;
const totp = (p: Person) => totpCode(p.secret, Math.floor(clock / 30000));

function client(p: Person, token: string, country = 'GB') {
  return async (path: string, body?: unknown) => {
    const response = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Device-Id': p.device,
        'X-Auction-Client': 'web',
        Origin: origin,
        'X-Client-IP': address(),
        'X-Client-Country': country,
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return {
      status: response.status,
      body: (text ? JSON.parse(text) : {}) as Record<string, unknown>,
    };
  };
}
async function signIn(p: Person, country = 'GB', device = p.device) {
  p.device = device;
  const response = await fetch(base + '/auth/staff/sign-in', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Auction-Client': 'web',
      Origin: origin,
      'X-Client-IP': address(),
      'X-Client-Country': country,
    },
    body: JSON.stringify({
      email: p.email,
      password,
      client: 'web',
      deviceId: device,
      ...((await auth.db.user.findUniqueOrThrow({ where: { id: p.id } }))
        .authenticatorEnabled
        ? { code: totp(p) }
        : {}),
    }),
  });
  expect(response.status).toBe(200);
  const value = (await response.json()) as { accessToken: string };
  return value.accessToken;
}
async function confirmByEmail(p: Person, call: ReturnType<typeof client>) {
  const asked = await call('/auth/staff/confirm/start', { password });
  expect(asked.status).toBe(200);
  return call('/auth/staff/confirm/finish', {
    id: asked.body.id,
    code: codes.get(p.email),
  });
}
const NORMAL = '/staff/notifications?limit=5';
const invoiceExport = '/admin/invoices/export';

it('lets a usual sign-in work, and asks before a sensitive action', async () => {
  const p = await person();
  const call = client(p, await signIn(p));
  expect((await call(NORMAL)).status).toBe(200);
  expect((await call('/auth/staff/confirm')).body).toMatchObject({
    state: 'ok',
    authenticator: false,
    confirmedUntil: null,
  });
  const refused = await call(invoiceExport);
  expect(refused).toMatchObject({
    status: 403,
    body: { code: 'STAFF_CONFIRM_REQUIRED' },
  });
  expect((await confirmByEmail(p, call)).status).toBe(200);
  expect((await call(invoiceExport)).status).toBe(200);
  // Ten minutes, and not a second more.
  clock += 10 * 60_000;
  expect((await call(invoiceExport)).status).toBe(403);
  expect((await call(NORMAL)).status).toBe(200);
});

it('refuses before any action runs: an invite needs confirming too', async () => {
  const p = await person();
  const call = client(p, await signIn(p));
  const before = await auth.db.user.count();
  const refused = await call('/staff/invite', {
    name: 'Chidi Eze',
    email: 'chidi@example.test',
    role: 'admin',
  });
  expect(refused.body.code).toBe('STAFF_CONFIRM_REQUIRED');
  expect(await auth.db.user.count()).toBe(before);
});

it('refuses wrong, reused and borrowed codes, and locks after five', async () => {
  const p = await person();
  const call = client(p, await signIn(p));
  expect(
    (await call('/auth/staff/confirm/start', { password: 'not it' })).body,
  ).toMatchObject({ code: 'FIELD_ERROR', field: 'password' });
  const asked = await call('/auth/staff/confirm/start', { password });
  const code = codes.get(p.email) ?? '';
  const wrong = code === '000000' ? '000001' : '000000';
  expect(
    (
      await call('/auth/staff/confirm/finish', {
        id: asked.body.id,
        code: wrong,
      })
    ).status,
  ).toBe(400);
  // Someone else's sign-in can't use this code.
  const other = await person();
  const otherCall = client(other, await signIn(other));
  expect(
    (await otherCall('/auth/staff/confirm/finish', { id: asked.body.id, code }))
      .status,
  ).toBe(409);
  const good = { id: asked.body.id, code };
  expect((await call('/auth/staff/confirm/finish', good)).status).toBe(200);
  expect((await call('/auth/staff/confirm/finish', good)).status).toBe(409);
  // Guessing the password with a stolen session locks the account.
  for (let i = 0; i < 4; i++)
    await call('/auth/staff/confirm/start', { password: 'guess ' + i });
  expect((await call('/auth/staff/confirm/start', { password })).status).toBe(
    429,
  );
});

it('with two-step on, only the authenticator confirms, and once per code', async () => {
  const p = await person(true);
  const call = client(p, await signIn(p));
  // Signing in with the authenticator just now counts as confirming.
  expect((await call(invoiceExport)).status).toBe(200);
  clock += 11 * 60_000;
  expect((await call(invoiceExport)).status).toBe(403);
  // The weaker email route is closed.
  expect((await call('/auth/staff/confirm/start', { password })).status).toBe(
    422,
  );
  expect(
    (
      await call('/auth/staff/confirm/finish', {
        id: randomUUID(),
        code: '123456',
      })
    ).status,
  ).toBe(422);
  const factor = { method: 'authenticator', code: totp(p) };
  expect((await call('/auth/staff/confirm/finish', { factor })).status).toBe(
    200,
  );
  expect((await call(invoiceExport)).status).toBe(200);
  expect((await call('/auth/staff/confirm/finish', { factor })).status).toBe(
    422,
  );
});

it('confirms a new device once before the portal opens', async () => {
  const p = await person();
  await signIn(p);
  const call = client(p, await signIn(p, 'GB', randomUUID()));
  expect((await call('/auth/staff/confirm')).body).toMatchObject({
    state: 'confirm',
    reasons: ['new-device'],
  });
  expect((await call(NORMAL)).body.code).toBe('STAFF_CONFIRM_REQUIRED');
  // Enough to see who is signed in and to confirm, nothing else.
  expect((await call('/staff/me')).status).toBe(200);
  expect((await confirmByEmail(p, call)).body.state).toBe('ok');
  expect((await call(NORMAL)).status).toBe(200);
  const again = client(p, await signIn(p));
  expect((await again(NORMAL)).status).toBe(200);
});

it('learns where each person works: the owner in the USA confirms once', async () => {
  const owner = await person();
  await signIn(owner, 'NG');
  const first = client(owner, await signIn(owner, 'US'), 'US');
  expect((await first('/auth/staff/confirm')).body.reasons).toEqual([
    'new-country',
  ]);
  expect((await first(NORMAL)).status).toBe(403);
  expect((await confirmByEmail(owner, first)).body.state).toBe('ok');
  clock += DAY;
  const next = client(owner, await signIn(owner, 'US'), 'US');
  expect((await next(NORMAL)).status).toBe(200);
  // Both are usual now, so travelling between them asks nothing.
  const home = client(owner, await signIn(owner, 'NG'), 'NG');
  expect((await home(NORMAL)).status).toBe(200);
  // Another person's usual country says nothing about this one.
  const colleague = await person();
  await signIn(colleague, 'NG');
  const abroad = client(colleague, await signIn(colleague, 'US'), 'US');
  expect((await abroad(NORMAL)).status).toBe(403);
});

it('stops a stolen session used from another country, confirmed or not', async () => {
  const p = await person();
  const token = await signIn(p);
  const call = client(p, token);
  expect((await confirmByEmail(p, call)).status).toBe(200);
  expect((await call(invoiceExport)).status).toBe(200);
  const thief = client(p, token, 'RU');
  for (const path of [NORMAL, invoiceExport, '/auth/realtime-session'])
    expect(
      (await thief(path, path.startsWith('/auth') ? {} : undefined)).status,
    ).toBe(403);
  // The real person is not affected, and the thief's country isn't learned.
  expect((await call(invoiceExport)).status).toBe(200);
  expect((await thief(NORMAL)).status).toBe(403);
});

it('carries on when the country is unknown', async () => {
  const p = await person();
  const call = client(p, await signIn(p), 'XX');
  expect((await call(NORMAL)).status).toBe(200);
});

it('after seven days only the two-step set-up opens, then everything does', async () => {
  const p = await person();
  const call = client(p, await signIn(p));
  expect((await call('/auth/staff/confirm')).body.twoStepDueAt).toBe(
    new Date(clock + 7 * DAY).toISOString(),
  );
  clock += 7 * DAY - 60_000;
  expect((await client(p, await signIn(p))(NORMAL)).status).toBe(200);
  clock += 60_000;
  const late = client(p, await signIn(p));
  expect((await late('/auth/staff/confirm')).body.state).toBe('setup');
  for (const path of [NORMAL, invoiceExport])
    expect((await late(path)).body.code).toBe('STAFF_TWO_STEP_SETUP');
  // Confirming by email doesn't get round it.
  await confirmByEmail(p, late);
  expect((await late(NORMAL)).body.code).toBe('STAFF_TWO_STEP_SETUP');
  const asked = await late('/auth/security/start', {
    purpose: 'enable',
    password,
  });
  const setup = await late('/auth/security/email', {
    id: asked.body.id,
    code: codes.get(p.email),
  });
  p.secret = String(setup.body.secret);
  expect(
    (
      await late('/auth/security/finish', {
        id: asked.body.id,
        newCode: totp(p),
      })
    ).status,
  ).toBe(200);
  expect((await late('/auth/staff/confirm')).body).toMatchObject({
    state: 'ok',
    authenticator: true,
    twoStepDueAt: null,
  });
  expect((await late(NORMAL)).status).toBe(200);
  // And it can't be turned off again.
  expect((await late('/auth/security')).body.mandatory).toBe(true);
  expect(
    (await late('/auth/security/start', { purpose: 'disable', password }))
      .status,
  ).toBe(403);
});

it('records where each audited action came from', async () => {
  const p = await person();
  const call = client(p, await signIn(p));
  await confirmByEmail(p, call);
  const row = await auth.db.auditLog.findFirstOrThrow({
    where: { actorId: p.id, action: 'staff.confirmed' },
  });
  expect(row.country).toBe('GB');
  expect(row.ipMasked).toMatch(/^102\.\d+\.x\.x$/);
  expect(row.sessionId).toMatch(/^[0-9a-f-]{36}$/);
});
