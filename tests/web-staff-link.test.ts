import { afterEach, expect, it, vi } from 'vitest';
import { staffSiteUrl } from '../apps/web/lib/support';

afterEach(() => vi.unstubAllEnvs());

it('links the footer to the staff sign-in site only when it is set', () => {
  vi.stubEnv('STAFF_URL', 'https://staff.giddydeal.ng');
  expect(staffSiteUrl()).toBe('https://staff.giddydeal.ng/');
  vi.stubEnv('STAFF_URL', 'https://staff.giddydeal.ng/some/path?x=1');
  expect(staffSiteUrl()).toBe('https://staff.giddydeal.ng/');
  for (const bad of [
    '',
    'staff.giddydeal.ng',
    'javascript:alert(1)',
    'https://a:b@staff.giddydeal.ng',
  ]) {
    vi.stubEnv('STAFF_URL', bad);
    expect(staffSiteUrl(), bad).toBeUndefined();
  }
});
