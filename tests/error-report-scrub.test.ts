import { describe, expect, it } from 'vitest';
import {
  scrubBreadcrumb,
  scrubErrorEvent,
  scrubText,
  scrubUrl,
} from '../packages/shared/src/error-report-scrub';

// Sentry events must never carry personal data or secrets (2026-12-14).
describe('error report scrubbing', () => {
  it.each([
    ['Email ada.obi@example.ng failed', 'Email [email] failed'],
    ['Phone +2348031234567 busy', 'Phone [phone] busy'],
    ['Phone 08031234567 busy', 'Phone [phone] busy'],
    ['Phone 2349031234567 busy', 'Phone [phone] busy'],
    ['BVN 12345678901 invalid', 'BVN [number] invalid'],
    ['Code 482913 expired', 'Code [code] expired'],
    ['Card 4084 0840 8408 4081 declined', 'Card [number] declined'],
    ['Key sk_live_abcdef1234567890 rejected', 'Key [key] rejected'],
    [
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abc.def',
      'Authorization: Bearer [token]',
    ],
    ['Session ' + 'a'.repeat(43) + ' gone', 'Session [token] gone'],
  ])('masks %s', (input, output) => {
    expect(scrubText(input)).toBe(output);
  });

  it('keeps ordinary messages, lot numbers and money readable', () => {
    expect(scrubText('Lot LOT-K7M4X9Q2 closed at ₦12,500 (1250000 kobo)')).toBe(
      'Lot LOT-K7M4X9Q2 closed at ₦12,500 (1250000 kobo)',
    );
    expect(scrubText('TypeError: Cannot read properties of undefined')).toBe(
      'TypeError: Cannot read properties of undefined',
    );
  });

  it('drops query strings and fragments from URLs', () => {
    expect(
      scrubUrl('https://giddydeal.ng/reset?token=abc&email=a@b.ng#x'),
    ).toBe('https://giddydeal.ng/reset');
  });

  it('strips request data, cookies, headers, extra and user details', () => {
    const event = scrubErrorEvent({
      message: 'Login for ada@example.ng',
      user: { id: 'u-1', email: 'ada@example.ng', ip_address: '1.2.3.4' },
      request: {
        method: 'POST',
        url: 'https://api.giddydeal.ng/auth/login?next=/wallet',
        data: { password: 'secret', otp: '123456' },
        cookies: { refresh: 'x' },
        headers: { authorization: 'Bearer abc' },
        query_string: 'next=/wallet',
      },
      extra: { body: 'anything' },
      contexts: { os: { name: 'Android' }, wallet: { balance: 1 } },
      exception: {
        values: [
          {
            type: 'Error',
            value: 'No account for 08031234567',
            stacktrace: {
              frames: [{ filename: 'a.ts', lineno: 3, vars: { pin: '1234' } }],
            },
          },
        ],
      },
      breadcrumbs: [
        {
          category: 'fetch',
          message: 'GET /wallet',
          data: {
            url: '/pay?ref=abc',
            method: 'GET',
            status_code: 500,
            body: 'x',
          },
        },
      ],
    });
    expect(event).toEqual({
      message: 'Login for [email]',
      user: { id: 'u-1' },
      request: { method: 'POST', url: 'https://api.giddydeal.ng/auth/login' },
      contexts: { os: { name: 'Android' } },
      exception: {
        values: [
          {
            type: 'Error',
            value: 'No account for [phone]',
            stacktrace: { frames: [{ filename: 'a.ts', lineno: 3 }] },
          },
        ],
      },
      breadcrumbs: [
        {
          category: 'fetch',
          message: 'GET /wallet',
          data: { url: '/pay', method: 'GET', status_code: 500 },
        },
      ],
    });
  });

  it('leaves non-objects alone', () => {
    expect(scrubErrorEvent(null)).toBeNull();
    expect(scrubBreadcrumb('x')).toBe('x');
  });
});
