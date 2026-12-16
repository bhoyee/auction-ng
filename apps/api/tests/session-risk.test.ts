import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { createApi } from '../src/app';
import { AuthService } from '../src/auth/auth-service';
import { hashStaffPassword } from '../src/auth/staff-crypto';
import { encryptPii, hashPii } from '../src/security/pii';
import { runInRequestContext } from '../src/security/request-context';
import { SessionRiskService } from '../src/session-risk/session-risk-service';
import { StaffPolicyService } from '../src/policy/staff-policy-service';
import { LedgerService } from '../src/ledger/ledger-service';
import { StaffActivityService } from '../src/staff-admin/staff-activity-service';

// Session risk over HTTP (2026-12-16): stolen and misused sign-ins are
// questioned or ended, while ordinary people notice nothing.
const MIN = 60_000;
const password = 'synthetic session risk password';
const origin = 'http://localhost:3301';
const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const FIREFOX =
  'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';
let app: Awaited<ReturnType<typeof createApi>>;
let auth: AuthService;
let base: string;
let passwordHash: string;
let clock = Date.parse('2027-02-01T10:00:00.000Z');
const codes = new Map<string, string>();
const saved = {
  trust: process.env.TRUST_PROXY_CLIENT_IP,
  mode: process.env.SESSION_RISK_MODE,
};
const restore = (key: string, value: string | undefined) => {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
};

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
beforeEach(() => {
  process.env.SESSION_RISK_MODE = 'enforce';
  clock += 24 * 60 * MIN;
});
afterAll(async () => {
  restore('TRUST_PROXY_CLIENT_IP', saved.trust);
  restore('SESSION_RISK_MODE', saved.mode);
  await app?.close();
});

async function person(role: 'admin' | 'support' = 'admin') {
  const email = `${randomUUID()}@example.test`;
  const user = await auth.db.user.create({
    data: {
      name: 'Ngozi Session',
      role,
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      emailVerifiedAt: new Date(clock),
      staffCredential: { create: { passwordHash } },
    },
  });
  return { id: user.id, email, device: randomUUID() as string };
}
type Person = Awaited<ReturnType<typeof person>>;
type From = { country?: string; agent?: string };
const headers = (from: From) => ({
  'Content-Type': 'application/json',
  'X-Auction-Client': 'web',
  Origin: origin,
  // A new address on every single request, as on a phone network.
  'X-Client-IP': `102.${randomInt(0, 255)}.${randomInt(0, 255)}.7`,
  'X-Client-Country': from.country ?? 'NG',
  'User-Agent': from.agent ?? CHROME,
});
async function signIn(p: Person, from: From = {}) {
  const response = await fetch(base + '/auth/staff/sign-in', {
    method: 'POST',
    headers: headers(from),
    body: JSON.stringify({
      email: p.email,
      password,
      client: 'web',
      deviceId: p.device,
    }),
  });
  expect(response.status).toBe(200);
  const { accessToken } = (await response.json()) as { accessToken: string };
  return async (path: string, at: From = from, body?: unknown) => {
    const answer = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...headers(at),
        Authorization: `Bearer ${accessToken}`,
        'X-Device-Id': p.device,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await answer.text();
    return {
      status: answer.status,
      body: (text.startsWith('{') ? JSON.parse(text) : {}) as Record<
        string,
        unknown
      >,
    };
  };
}
type Call = Awaited<ReturnType<typeof signIn>>;
async function confirm(p: Person, call: Call, from: From = {}) {
  const asked = await call('/auth/staff/confirm/start', from, { password });
  expect(asked.status).toBe(200);
  const done = await call('/auth/staff/confirm/finish', from, {
    id: asked.body.id,
    code: codes.get(p.email),
  });
  expect(done.status).toBe(200);
}
const events = (userId: string) =>
  auth.db.sessionRiskEvent.findMany({
    where: { userId },
    orderBy: [{ createdAt: 'asc' }, { score: 'asc' }],
    select: {
      kind: true,
      points: true,
      score: true,
      outcome: true,
      enforced: true,
      detail: true,
    },
  });
const NORMAL = '/staff/notifications?limit=5';
const EXPORT = '/admin/invoices/export';

it('a normal day: new addresses, many requests and a renewal raise nothing', async () => {
  const p = await person();
  const call = await signIn(p);
  for (let i = 0; i < 4; i++) {
    const answers = await Promise.all(
      Array.from({ length: 12 }, () => call(NORMAL)),
    );
    expect(answers.every((a) => a.status === 200)).toBe(true);
    clock += 3 * MIN;
  }
  expect(await events(p.id)).toEqual([]);
  expect(
    await auth.db.sessionRiskState.findFirst({ where: { userId: p.id } }),
  ).toMatchObject({ country: 'NG', deviceLabel: 'Chrome on Windows' });
});

it('a stolen sign-in used in another country and browser is ended, and admins hear', async () => {
  const p = await person();
  const call = await signIn(p);
  expect((await call(NORMAL)).status).toBe(200);
  clock += 5 * MIN;
  const thief: From = { country: 'CN', agent: FIREFOX };
  const answers = await Promise.all(
    Array.from({ length: 10 }, () => call(NORMAL, thief)),
  );
  expect(answers.every((a) => a.status === 401)).toBe(true);
  // It is over for everyone holding it, the real person included.
  expect((await call(NORMAL)).status).toBe(401);
  expect(await events(p.id)).toMatchObject([
    { kind: 'impossible-travel', score: 40, detail: 'NG to CN in 5 min' },
    {
      kind: 'browser-changed',
      score: 80,
      outcome: 'end',
      enforced: true,
      detail: 'Chrome on Windows to Firefox on Linux',
    },
  ]);
  const notice = await auth.db.staffActivityEvent.findMany({
    where: { kind: 'security.session' },
  });
  expect(notice).toHaveLength(1);
  expect(
    await auth.db.auditLog.count({
      where: { action: 'session.ended_risk', entityId: p.id },
    }),
  ).toBe(1);
  // The real person signs in again and, so soon after, shows it is them.
  const again = await signIn(p);
  expect((await again(NORMAL)).body.code).toBe('STAFF_CONFIRM_REQUIRED');
  await confirm(p, again);
  expect((await again(NORMAL)).status).toBe(200);
});

it('travel nobody could make asks for a confirmation, which settles it', async () => {
  const p = await person();
  // Someone who works from both places, so the country itself is usual.
  const first = await signIn(p, { country: 'US' });
  await confirm(p, first, { country: 'US' });
  await first(NORMAL);
  clock += 2 * 24 * 60 * MIN;
  const call = await signIn(p);
  if ((await call(NORMAL)).status === 403) await confirm(p, call);
  expect((await call(NORMAL)).status).toBe(200);
  clock += 10 * MIN;
  expect(await call(NORMAL, { country: 'US' })).toMatchObject({
    status: 403,
    body: { code: 'STAFF_CONFIRM_REQUIRED' },
  });
  expect((await call('/auth/staff/confirm', { country: 'US' })).body).toEqual(
    expect.objectContaining({
      state: 'confirm',
      reasons: ['unusual-activity'],
    }),
  );
  await confirm(p, call, { country: 'US' });
  expect((await call(NORMAL, { country: 'US' })).status).toBe(200);
  // Settled points don't add to the next surprise.
  clock += MIN;
  expect((await call(NORMAL, { country: 'US', agent: FIREFOX })).status).toBe(
    403,
  );
  expect((await events(p.id)).at(-1)).toMatchObject({
    kind: 'browser-changed',
    score: 40,
    outcome: 'confirm',
  });
});

it.each([
  ['in another country', { country: 'CN' }],
  ['in another browser', { agent: FIREFOX }],
] as const)(
  'a thief %s is put out once the real person has confirmed',
  async (_, thief) => {
    const p = await person();
    const call = await signIn(p);
    await call(NORMAL);
    clock += MIN;
    expect((await call(NORMAL, thief)).status).toBe(403);
    clock += MIN;
    // The real person is asked once, and then left alone.
    expect((await call(NORMAL)).status).toBe(403);
    await confirm(p, call);
    for (let i = 0; i < 3; i++) {
      clock += MIN;
      expect((await call(NORMAL)).status).toBe(200);
    }
    expect((await call(NORMAL, thief)).status).toBe(401);
    expect((await call(NORMAL)).status).toBe(401);
    expect((await events(p.id)).map((e) => e.outcome)).toEqual([
      'confirm',
      'end',
    ]);
  },
);

it('someone switching a VPN on and off confirms once and is left alone', async () => {
  const p = await person();
  const call = await signIn(p);
  await call(NORMAL);
  clock += MIN;
  expect((await call(NORMAL, { country: 'NO' })).status).toBe(403);
  await confirm(p, call, { country: 'NO' });
  for (const country of ['NO', 'NG', 'NO', 'NG', 'NO']) {
    clock += 2 * MIN;
    expect((await call(NORMAL, { country })).status).toBe(200);
  }
});

it('work in progress by the same person does not hold up their requests', async () => {
  const p = await person();
  const call = await signIn(p);
  await auth.db.$transaction(async (tx) => {
    // A long import has already written an audit entry for them.
    await tx.auditLog.create({
      data: {
        actorId: p.id,
        action: 'test.import',
        entityType: 'user',
        entityId: p.id,
        afterCiphertext: encryptPii('{}', 'audit'),
      },
    });
    expect((await call(NORMAL)).status).toBe(200);
    expect(
      await auth.db.sessionRiskState.count({ where: { userId: p.id } }),
    ).toBe(1);
  });
});

it('a fault in the risk tables never blocks confirming or ordinary pages', async () => {
  const p = await person();
  const call = await signIn(p);
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await auth.db
    .$executeRaw`ALTER TABLE session_risk_states RENAME TO session_risk_gone`;
  try {
    expect((await call(NORMAL)).status).toBe(200);
    await confirm(p, call);
    expect((await call('/auth/staff/confirm')).body.confirmedUntil).toEqual(
      expect.any(String),
    );
    process.env.SESSION_RISK_MODE = 'record';
    expect((await call(EXPORT)).status).toBe(200);
  } finally {
    await auth.db
      .$executeRaw`ALTER TABLE session_risk_gone RENAME TO session_risk_states`;
    log.mockRestore();
  }
});

it('going back to only recording stops asking people who were asked', async () => {
  const p = await person();
  const call = await signIn(p);
  await call(NORMAL);
  clock += MIN;
  expect((await call(NORMAL, { agent: FIREFOX })).status).toBe(403);
  process.env.SESSION_RISK_MODE = 'record';
  expect((await call(NORMAL, { agent: FIREFOX })).status).toBe(200);
});

it('trying many pages without permission is questioned, then ended', async () => {
  const p = await person('support');
  const call = await signIn(p);
  expect((await call(NORMAL)).status).toBe(200);
  const statuses: number[] = [];
  for (const path of forbidden.slice(0, 8))
    statuses.push((await call(path)).status);
  expect(statuses).toEqual(Array(8).fill(403));
  expect(await events(p.id)).toMatchObject([
    {
      kind: 'refused-pages',
      points: 40,
      outcome: 'confirm',
      detail: '8 in 10 min',
    },
  ]);
  // Their own pages now ask first.
  expect((await call(NORMAL)).body.code).toBe('STAFF_CONFIRM_REQUIRED');
  for (const path of forbidden.slice(8)) await call(path);
  expect((await call(NORMAL)).status).toBe(401);
  expect((await events(p.id)).map((e) => e.outcome)).toEqual([
    'confirm',
    'end',
  ]);
});

it('one export after another asks again', async () => {
  const p = await person();
  const call = await signIn(p);
  await confirm(p, call);
  for (let i = 0; i < 5; i++) expect((await call(EXPORT)).status).toBe(200);
  expect((await call(EXPORT)).body.code).toBe('STAFF_CONFIRM_REQUIRED');
  await confirm(p, call);
  expect((await call(EXPORT)).status).toBe(200);
  expect(await events(p.id)).toMatchObject([
    { kind: 'many-exports', outcome: 'confirm', detail: '6 in 60 min' },
  ]);
});

it('wrong confirmations add up', async () => {
  const p = await person();
  const call = await signIn(p);
  for (let i = 0; i < 3; i++)
    await call('/auth/staff/confirm/start', {}, { password: 'guess ' + i });
  expect((await events(p.id)).map((e) => [e.score, e.outcome])).toEqual([
    [15, 'none'],
    [30, 'none'],
    [45, 'confirm'],
  ]);
  expect((await call(NORMAL)).status).toBe(403);
});

it('while only recording, everything is written down and nobody is stopped', async () => {
  process.env.SESSION_RISK_MODE = 'record';
  const p = await person();
  const call = await signIn(p);
  await call(NORMAL);
  await confirm(p, call);
  clock += MIN;
  for (let i = 0; i < 7; i++)
    expect((await call(EXPORT, { agent: FIREFOX })).status).toBe(200);
  const found = await events(p.id);
  expect(found.map((e) => [e.kind, e.outcome, e.enforced])).toEqual([
    ['browser-changed', 'confirm', false],
    ['many-exports', 'end', false],
  ]);
  expect((await call(NORMAL)).status).toBe(200);
});

it('when the check itself fails, sensitive actions wait and ordinary work goes on', async () => {
  const p = await person();
  const call = await signIn(p);
  await confirm(p, call);
  const broken = vi
    .spyOn(SessionRiskService.prototype, 'place')
    .mockRejectedValue(new Error('risk store is down'));
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    expect((await call(NORMAL)).status).toBe(200);
    expect((await call(EXPORT)).status).toBe(503);
    process.env.SESSION_RISK_MODE = 'record';
    expect((await call(EXPORT)).status).toBe(200);
  } finally {
    broken.mockRestore();
    log.mockRestore();
  }
  expect(app.get(StaffPolicyService)).toBeDefined();
});

it('tells admins who it was and what to do', async () => {
  const p = await person();
  const call = await signIn(p);
  await call(NORMAL);
  clock += MIN;
  await call(NORMAL, { country: 'BR', agent: FIREFOX });
  const event = await auth.db.sessionRiskEvent.findFirstOrThrow({
    where: { userId: p.id, outcome: 'end' },
  });
  const activity = app.get(StaffActivityService) as unknown as {
    describe(
      tx: unknown,
      kind: string,
      id: string,
    ): Promise<{ permission: string; message: { description: string } }>;
  };
  const notice = await activity.describe(auth.db, 'security.session', event.id);
  expect(notice.permission).toBe('staff.manage');
  expect(notice.message.description).toContain('Ngozi Session');
});

async function buyerSession() {
  const ledger = app.get(LedgerService);
  const email = randomUUID() + '@example.test';
  const user = await ledger.db.user.create({
    data: {
      name: 'Synthetic buyer',
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      emailVerifiedAt: new Date(clock),
    },
  });
  const deviceId = randomUUID();
  let token = randomBytes(32).toString('base64url');
  const session = await ledger.db.authSession.create({
    data: {
      userId: user.id,
      buyerMfa: true,
      familyId: randomUUID(),
      deviceHash: hashPii(`web:${deviceId}`, 'auth-device'),
      client: 'web',
      accessHash: randomBytes(32).toString('hex'),
      refreshHash: refreshDigest(token),
      accessExpiresAt: new Date(clock + 900000),
      expiresAt: new Date(clock + 24 * 60 * MIN),
      buyerLastActiveAt: new Date(clock),
      createdAt: new Date(clock),
    },
  });
  const renew = (country: string, device = 'Chrome on Android') =>
    runInRequestContext(
      { ipMasked: '102.89.x.x', country, device },
      async () => {
        // Still using the site, so the idle limit doesn't apply.
        await auth.db.authSession.updateMany({
          where: { userId: user.id, revokedAt: null },
          data: { buyerLastActiveAt: new Date(clock) },
        });
        const next = await auth.refresh(
          { client: 'web', deviceId } as never,
          token,
          '102.89.0.1',
        );
        token = next.refreshToken;
      },
    );
  return { user, session, renew };
}
const refreshDigest = (token: string) =>
  (auth as unknown as { digest(value: string): string }).digest(token);

it('a buyer moving between countries keeps their sign-in; a moved one ends', async () => {
  const b = await buyerSession();
  await b.renew('NG');
  clock += 5 * MIN;
  // A VPN or a browser that saves data: unusual, but on its own it's fine.
  await b.renew('NO');
  // On and off again for most of an hour still counts once.
  for (const country of ['NG', 'NO', 'NG', 'NO', 'NG']) {
    clock += 9 * MIN;
    await b.renew(country);
  }
  expect(await events(b.user.id)).toMatchObject([
    { kind: 'impossible-travel', outcome: 'none', enforced: false },
  ]);
  clock += MIN;
  await expect(b.renew('NG', 'Firefox on Linux')).rejects.toThrow(
    'Sign in again',
  );
  expect(
    await auth.db.authSession.count({
      where: { userId: b.user.id, revokedAt: null },
    }),
  ).toBe(0);
  expect(
    await auth.db.auditLog.count({
      where: { action: 'session.ended_risk', entityId: b.user.id },
    }),
  ).toBe(1);
});

it('a visit over Tor does not hide where a buyer was before', async () => {
  const b = await buyerSession();
  await b.renew('NG');
  clock += MIN;
  await b.renew('T1');
  clock += MIN;
  await b.renew('CN');
  expect(await events(b.user.id)).toMatchObject([
    { kind: 'impossible-travel', detail: 'NG to CN in 2 min' },
  ]);
});

it('a failed check at renewal never signs a buyer out', async () => {
  const b = await buyerSession();
  await b.renew('NG');
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    // A label the column can't hold makes the database refuse the check.
    await b.renew('NG', 'x'.repeat(200));
    expect(log).toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
  await b.renew('NG');
});

// Pages the support role may not open.
const forbidden = [
  '/admin/auction-fees',
  '/admin/wallet-controls',
  '/admin/system-health',
  '/admin/system-logs',
  '/admin/mobile-logs',
  '/admin/mobile-logs/1',
  '/admin/database-backups',
  '/admin/risk/counts',
  '/admin/risk/flags',
  '/admin/risk/accounts',
  '/admin/risk/strikes',
  '/admin/risk/rules',
  '/admin/expenses',
  '/admin/expenses/options',
  '/admin/expenses/budgets',
  '/admin/expenses/settings',
  '/admin/finance/overview',
  '/admin/finance/reconciliation/days',
  '/admin/finance/reconciliation/days/2027-01-01',
  '/admin/finance/reconciliation/months/2027-01',
];
