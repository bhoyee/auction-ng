import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { staffTwoStepTimeLeft } from '../packages/shared/src/staff-policy';
import {
  decideStaffAccess,
  signInAttention,
  unusualHour,
  usualCountriesFrom,
  type StaffPolicyContext,
} from '../apps/api/src/policy/staff-policy';
import { sensitivityOf } from '../apps/api/src/policy/staff-route-sensitivity';
import { confirmingFetch } from '../apps/admin/lib/staff-confirm-fetch';

const now = Date.parse('2026-12-15T12:00:00Z');
const base: StaffPolicyContext = {
  now,
  sensitivity: 'normal',
  twoStepOn: true,
  twoStepDueAt: null,
  attention: [],
  country: 'GB',
  countries: ['GB'],
  confirmedUntil: null,
};
const past = new Date(now - 1);
const future = new Date(now + 1);

describe('decideStaffAccess', () => {
  it.each([
    ['usual work', {}, 'allow'],
    ['sensitive, not confirmed', { sensitivity: 'sensitive' }, 'confirm'],
    ['critical, not confirmed', { sensitivity: 'critical' }, 'confirm'],
    [
      'critical, confirmed',
      { sensitivity: 'critical', confirmedUntil: future },
      'allow',
    ],
    [
      'critical, confirmation over',
      { sensitivity: 'critical', confirmedUntil: new Date(now) },
      'confirm',
    ],
    ['new device', { attention: ['new-device'] }, 'confirm'],
    [
      'new country, even when confirmed',
      { country: 'RU', confirmedUntil: future },
      'confirm',
    ],
    ['country unknown', { country: null }, 'allow'],
    [
      'two-step off, still in the first week',
      { twoStepOn: false, twoStepDueAt: future },
      'allow',
    ],
    ['two-step overdue', { twoStepOn: false, twoStepDueAt: past }, 'setup'],
    [
      'two-step overdue, confirmed',
      {
        twoStepOn: false,
        twoStepDueAt: past,
        confirmedUntil: future,
        sensitivity: 'critical',
      },
      'setup',
    ],
    ['two-step on, old deadline passed', { twoStepDueAt: past }, 'allow'],
    [
      'own security pages, whatever happened',
      {
        sensitivity: 'account',
        twoStepOn: false,
        twoStepDueAt: past,
        attention: ['new-device'],
        country: 'RU',
      },
      'allow',
    ],
  ] as [string, Partial<StaffPolicyContext>, string][])(
    '%s',
    (_name, over, expected) => {
      const decision = decideStaffAccess({ ...base, ...over });
      expect(decision.allow ? 'allow' : decision.need).toBe(expected);
    },
  );
});

describe('what is unusual about a sign-in', () => {
  const at = (hour: number) => new Date(Date.UTC(2026, 11, 1, hour));
  // Maryland office hours (09:00 to 17:00) in UTC.
  const maryland = Array.from({ length: 27 }, (_, i) => at(14 + (i % 9)));
  it('learns hours from the person, not from Lagos', () => {
    expect(unusualHour(at(22), maryland)).toBe(false);
    expect(unusualHour(at(0), maryland)).toBe(false);
    expect(unusualHour(at(6), maryland)).toBe(true);
  });
  it('says nothing until it knows someone’s habits', () => {
    expect(unusualHour(at(6), maryland.slice(0, 19))).toBe(false);
  });
  const usual = {
    first: false,
    newDevice: false,
    country: 'US',
    usualCountries: ['US'],
    now: at(15),
    earlier: maryland,
  };
  it('lists every reason, and none for the first sign-in', () => {
    expect(signInAttention(usual)).toEqual([]);
    const odd = { ...usual, newDevice: true, country: 'RU', now: at(6) };
    expect(signInAttention(odd)).toEqual([
      'new-device',
      'new-country',
      'unusual-hour',
    ]);
    expect(signInAttention({ ...odd, first: true })).toEqual([]);
  });
  it('never treats the Tor network as a usual place', () => {
    expect(
      usualCountriesFrom([{ countries: ['US', 'T1'] }, { countries: ['US'] }]),
    ).toEqual(['US']);
  });
});

it('treats an unlisted change as critical and an unlisted page as normal', () => {
  expect(sensitivityOf('POST admin/something-new')).toBe('critical');
  expect(sensitivityOf('GET admin/something-new')).toBe('normal');
  expect(sensitivityOf('GET admin/buyers/export')).toBe('sensitive');
});

it('words the time left', () => {
  const left = (ms: number) =>
    staffTwoStepTimeLeft(new Date(now + ms).toISOString(), now);
  const hour = 3_600_000;
  expect(left(7 * 24 * hour)).toBe('7 days');
  expect(left(24 * hour)).toBe('1 day');
  expect(left(5 * hour)).toBe('5 hours');
  expect(left(60_000)).toBe('less than an hour');
  expect(left(-5)).toBe('less than an hour');
});

describe('confirmingFetch', () => {
  const api = 'http://localhost:4000';
  const refusal = (code = 'STAFF_CONFIRM_REQUIRED') =>
    new Response(JSON.stringify({ code }), { status: 403 });
  beforeEach(() => {
    vi.stubGlobal('window', { location: { href: 'http://localhost:3301/' } });
  });
  afterEach(() => vi.unstubAllGlobals());
  const setUp = (confirmed: boolean, ...answers: Response[]) => {
    const original = vi.fn<typeof fetch>();
    for (const answer of answers) original.mockResolvedValueOnce(answer);
    const confirm = vi.fn(async () => confirmed);
    const setup = vi.fn();
    const run = confirmingFetch(original, {
      apiUrl: api,
      confirm,
      setup,
      accessToken: () => 'renewed',
    });
    return { original, confirm, setup, run };
  };
  const init = {
    method: 'POST',
    headers: { Authorization: 'Bearer old' },
    body: '{"a":1}',
  };
  it('sends the same request again after confirming, with the current token', async () => {
    const t = setUp(true, refusal(), new Response('ok'));
    expect((await t.run(api + '/staff/invite', init)).status).toBe(200);
    const [url, again] = t.original.mock.calls[1] ?? [];
    expect(url).toBe(api + '/staff/invite');
    expect(again?.body).toBe(init.body);
    expect(new Headers(again?.headers).get('Authorization')).toBe(
      'Bearer renewed',
    );
  });
  it('does nothing more when the person cancels', async () => {
    const t = setUp(false, refusal());
    expect((await t.run(api + '/staff/invite', init)).status).toBe(403);
    expect(t.original).toHaveBeenCalledTimes(1);
  });
  it('asks once for several refusals together', async () => {
    const t = setUp(true, refusal(), refusal(), new Response(), new Response());
    await Promise.all([t.run(api + '/a', init), t.run(api + '/b', init)]);
    expect(t.confirm).toHaveBeenCalledTimes(1);
  });
  it('leaves other refusals and other sites alone', async () => {
    const t = setUp(true, refusal('OTHER'), refusal());
    expect((await t.run(api + '/a', init)).status).toBe(403);
    expect((await t.run('https://example.test/a', init)).status).toBe(403);
    expect(t.confirm).not.toHaveBeenCalled();
  });
  it('opens the set-up screen when two-step becomes due', async () => {
    const t = setUp(true, refusal('STAFF_TWO_STEP_SETUP'));
    await t.run(api + '/a', init);
    expect(t.setup).toHaveBeenCalledOnce();
    expect(t.confirm).not.toHaveBeenCalled();
  });
});
