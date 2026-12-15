import { describe, expect, it } from 'vitest';
import { mobileLogDetailSchema, mobileLogPageSchema } from '@auction-ng/shared';
import {
  appVersion,
  MobileLogsService,
  readEvent,
  type MobileLogsEnv,
} from '../src/engineering/mobile-logs-service';

// Engineering › Mobile logs (2026-12-15). Synthetic Sentry answers only.
const TOKEN = 'synthetic-read-token-never-real';
const env: MobileLogsEnv = {
  SENTRY_READ_TOKEN: TOKEN,
  SENTRY_ORG: 'example',
  SENTRY_MOBILE_PROJECT: 'the-app',
  SENTRY_API_URL: 'https://de.sentry.io',
};
const issue = (over: object = {}) => ({
  id: '101',
  title: 'TypeError: ada@example.com has no bids',
  culprit: 'PlaceBid(apps/mobile/screens/lot)',
  status: 'unresolved',
  isUnhandled: true,
  count: '12',
  userCount: 4,
  firstSeen: '2026-12-14T22:35:20Z',
  lastSeen: '2026-12-15T06:35:20.468000Z',
  permalink: 'https://example.sentry.io/issues/101/',
  project: { id: '1', slug: 'the-app' },
  ...over,
});
const event = {
  dateCreated: '2026-12-15T06:35:20.468000Z',
  release: { version: 'ng.giddydeal.app@1.2.0+12' },
  user: { id: 'buyer-1', ip_address: '194.207.252.2', geo: { city: 'Lagos' } },
  contexts: {
    device: { manufacturer: 'TECNO', model: 'KG5j' },
    os: { name: 'Android', version: '13' },
  },
  entries: [
    { type: 'breadcrumbs', data: {} },
    {
      type: 'exception',
      data: {
        values: [
          {
            stacktrace: {
              frames: [
                { function: 'run', filename: 'node_modules/react.js' },
                {
                  function: 'placeBid',
                  filename: 'app:///screens/lot.tsx?token=secret',
                  lineNo: 42,
                  inApp: true,
                  vars: { password: 'hidden' },
                },
              ],
            },
          },
        ],
      },
    },
  ],
};
function sentry(
  answer: (url: URL) => { status?: number; body?: unknown; link?: string },
  settings = env,
) {
  const calls: { url: URL; init?: RequestInit }[] = [];
  let now = Date.parse('2026-12-15T07:00:00Z');
  const service = new MobileLogsService(
    settings,
    (async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      calls.push({ url, init });
      const { status = 200, body = [], link } = answer(url);
      return new Response(JSON.stringify(body), {
        status,
        headers: link ? { link } : {},
      });
    }) as typeof fetch,
    () => now,
  );
  return { service, calls, wait: (ms: number) => (now += ms) };
}

describe('Mobile logs list', () => {
  it('lists the app project only, masked, with a next page', async () => {
    const { service, calls } = sentry(() => ({
      body: [
        issue(),
        issue({ id: '102', project: { slug: 'the-server' } }),
        { broken: true },
      ],
      link: '<x>; rel="previous"; results="false"; cursor="1:0:1", <y>; rel="next"; results="true"; cursor="1797287720000:25:0"',
    }));
    const page = await service.list({ status: 'unresolved', period: '24h' });
    expect(mobileLogPageSchema.parse(page)).toEqual(page);
    expect(page).toMatchObject({
      state: 'ok',
      nextCursor: '1797287720000:25:0',
      items: [
        {
          id: '101',
          title: 'TypeError: [email] has no bids',
          crash: true,
          count: 12,
          people: 4,
        },
      ],
    });
    expect(page.items).toHaveLength(1);
    expect(calls[0]?.url.searchParams.get('query')).toBe(
      'is:unresolved project:the-app',
    );
    expect(calls[0]?.url.searchParams.get('statsPeriod')).toBe('24h');
    expect(JSON.stringify(page)).not.toContain(TOKEN);
  });

  it('asks Sentry at most once a minute, but retries after a failure', async () => {
    let status = 200;
    const { service, calls, wait } = sentry(() => ({ status }));
    await service.list({});
    await service.list({});
    expect(calls).toHaveLength(1);
    wait(61_000);
    status = 500;
    await expect(service.list({})).rejects.toMatchObject({ status: 503 });
    status = 200;
    expect((await service.list({})).state).toBe('ok');
    expect(calls).toHaveLength(3);
  });

  it('says when it is not connected or the token stopped working', async () => {
    const off = sentry(() => ({}), { ...env, SENTRY_READ_TOKEN: '' });
    expect((await off.service.list({})).state).toBe('not-set-up');
    expect(off.calls).toHaveLength(0);
    for (const status of [401, 403])
      expect((await sentry(() => ({ status })).service.list({})).state).toBe(
        'refused',
      );
  });

  it('never sends the token anywhere but Sentry over https', async () => {
    for (const SENTRY_API_URL of [
      'http://de.sentry.io',
      'https://evilsentry.io',
      'https://sentry.io.example.com',
    ]) {
      const { service, calls } = sentry(() => ({}), { ...env, SENTRY_API_URL });
      expect((await service.list({})).state).toBe('not-set-up');
      expect(calls).toHaveLength(0);
    }
    const { service, calls } = sentry(() => ({}));
    await service.list({});
    expect(calls[0]?.init?.redirect).toBe('error');
  });

  it('hides the cause when Sentry cannot be reached', async () => {
    const service = new MobileLogsService(env, (async () => {
      throw new TypeError('fetch failed ' + TOKEN);
    }) as typeof fetch);
    const error = await service.list({}).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 503 });
    expect(String(error)).not.toContain(TOKEN);
  });

  it('refuses unknown filters and made-up cursors', async () => {
    const { service, calls } = sentry(() => ({}));
    for (const query of [
      { status: 'ignored' },
      { period: '90d' },
      { cursor: 'x' },
      { query: 'project:the-server' },
    ])
      await expect(service.list(query)).rejects.toMatchObject({ status: 400 });
    expect(calls).toHaveLength(0);
  });
});

describe('Mobile logs detail', () => {
  it('shows the newest report without the person behind it', async () => {
    const { service } = sentry((url) => ({
      body: url.pathname.endsWith('/events/latest/') ? event : issue(),
    }));
    const detail = await service.detail('101');
    expect(mobileLogDetailSchema.parse(detail)).toEqual(detail);
    expect(detail).toMatchObject({
      link: 'https://example.sentry.io/issues/101/',
      latest: {
        appVersion: '1.2.0',
        phone: 'TECNO KG5j',
        system: 'Android 13',
        steps: [
          {
            where: 'placeBid',
            file: 'app:///screens/lot.tsx',
            line: 42,
            ours: true,
          },
          { where: 'run', ours: false, line: null },
        ],
      },
    });
    const text = JSON.stringify(detail);
    for (const secret of ['buyer-1', '194.207', 'Lagos', 'secret', 'hidden'])
      expect(text).not.toContain(secret);
  });

  it('still opens when the report itself has expired', async () => {
    const { service } = sentry((url) =>
      url.pathname.endsWith('/events/latest/')
        ? { status: 404 }
        : { body: issue({ permalink: 'javascript:alert(1)' }) },
    );
    expect(await service.detail('101')).toMatchObject({
      latest: null,
      link: null,
    });
  });

  it('refuses other projects and ids that are not numbers', async () => {
    const other = sentry(() => ({
      body: issue({ project: { slug: 'the-server' } }),
    }));
    await expect(other.service.detail('101')).rejects.toMatchObject({
      status: 404,
    });
    const bad = sentry(() => ({}));
    for (const id of ['../../projects', '1/../2', ''])
      await expect(bad.service.detail(id)).rejects.toMatchObject({
        status: 404,
      });
    expect(bad.calls).toHaveLength(0);
  });

  it('copes with missing or odd report fields', () => {
    expect(readEvent(null)).toBeNull();
    expect(readEvent({ entries: 'x', contexts: 5 })).toEqual({
      at: null,
      appVersion: null,
      phone: null,
      system: null,
      steps: [],
    });
    expect(
      readEvent({
        contexts: { device: { brand: 'Infinix', model: 'Infinix X6525' } },
      })?.phone,
    ).toBe('Infinix X6525');
    expect(appVersion('b6bc9064f3ec')).toBeNull();
  });
});
