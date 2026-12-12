import { expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { PaystackProvider } from '../src/payments/paystack-provider';
import { PayoutSetupError } from '../src/payments/payment-provider';

const key = 'sk_test_fixtureonlynotarealkey';
const response = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ status: true, data }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
it('preserves the safe account-setup rejection without exposing provider payloads', async () => {
  const provider = new PaystackProvider(
    key,
    async () =>
      new Response(
        JSON.stringify({
          status: false,
          code: 'transfer_unavailable',
          message:
            'You cannot initiate third party payouts as a starter business',
          private: 'must-not-escape',
        }),
        { status: 400 },
      ),
  );
  await expect(
    provider.sendPayout({
      reference: 'wd_fixture1234567890',
      recipientCode: 'RCP_test',
      amountKobo: 100000,
    }),
  ).rejects.toBeInstanceOf(PayoutSetupError);
});
it('does not classify timeouts or unrecognised provider rejections as account setup', async () => {
  for (const fetcher of [
    async () => {
      throw Error('timeout');
    },
    async () =>
      new Response(
        JSON.stringify({
          status: false,
          code: 'unknown',
          message: 'private provider response',
        }),
        { status: 400 },
      ),
  ]) {
    const provider = new PaystackProvider(key, fetcher);
    const error = await provider
      .sendPayout({
        reference: 'wd_fixture1234567890',
        recipientCode: 'RCP_test',
        amountKobo: 100000,
      })
      .catch((cause: unknown) => cause);
    expect(error).not.toBeInstanceOf(PayoutSetupError);
    expect(String(error)).not.toContain('private provider response');
  }
});
it('preserves two-digit bank codes and cursor pagination from the Nigerian directory', async () => {
  const fetcher = vi.fn<typeof fetch>(
    async () =>
      new Response(
        JSON.stringify({
          status: true,
          data: [
            {
              name: 'MINT-FINEX MFB',
              code: '09',
              active: true,
              is_deleted: false,
              country: 'Nigeria',
              currency: 'NGN',
            },
          ],
          meta: { next: 'YmFuazo4Mjk=' },
        }),
        { status: 200 },
      ),
  );
  const provider = new PaystackProvider(key, fetcher);
  const page = await provider.listBanks({ limit: 50 });
  expect(page.items).toEqual([{ name: 'MINT-FINEX MFB', code: '09' }]);
  await provider.listBanks({ limit: 50, cursor: page.nextCursor ?? undefined });
  expect(
    new URL(String(fetcher.mock.calls[1]?.[0])).searchParams.get('next'),
  ).toBe('YmFuazo4Mjk=');
});
it('offers the Paystack test bank on the first page only when enabled', async () => {
  const bank = {
    name: 'MINT-FINEX MFB',
    code: '09',
    active: true,
    is_deleted: false,
    country: 'Nigeria',
    currency: 'NGN',
  };
  const fetcher = async () =>
    new Response(
      JSON.stringify({ status: true, data: [bank], meta: { next: 'abc' } }),
    );
  const off = await new PaystackProvider(key, fetcher).listBanks({ limit: 50 });
  expect(off.items.map((b) => b.code)).toEqual(['09']);
  const on = new PaystackProvider(key, fetcher, { testBank: true });
  expect((await on.listBanks({ limit: 50 })).items.map((b) => b.code)).toEqual([
    '001',
    '09',
  ]);
  expect((await on.listBanks({ limit: 1 })).items.map((b) => b.code)).toEqual([
    '001',
  ]);
  const cursor = off.nextCursor ?? undefined;
  expect(
    (await on.listBanks({ limit: 50, cursor })).items.map((b) => b.code),
  ).toEqual(['09']);
  vi.stubEnv('NODE_ENV', 'production');
  try {
    expect(
      (await on.listBanks({ limit: 50 })).items.map((b) => b.code),
    ).toEqual(['09']);
  } finally {
    vi.unstubAllEnvs();
  }
});
it('tells the buyer to check details when Paystack cannot find the account, and stays unavailable when busy', async () => {
  for (const status of [400, 422]) {
    const error = await new PaystackProvider(
      key,
      async () =>
        new Response(
          JSON.stringify({ status: false, message: 'private resolve detail' }),
          { status },
        ),
    )
      .resolvePayoutAccount('058', '0123456789')
      .catch((cause: unknown) => cause);
    expect(error).toMatchObject({ status: 400 });
    expect(String((error as Error).message)).toContain('Check the bank');
    expect(String((error as Error).message)).not.toContain('private');
  }
  for (const status of [429, 500]) {
    const error = await new PaystackProvider(
      key,
      async () => new Response(JSON.stringify({ status: false }), { status }),
    )
      .resolvePayoutAccount('058', '0123456789')
      .catch((cause: unknown) => cause);
    expect(error).toMatchObject({ status: 503 });
  }
});
it('uses separate outbound verification and stable transfer references in test mode', async () => {
  const calls: { path: string; body: unknown }[] = [];
  const fetcher: typeof fetch = async (url, options) => {
    const path = new URL(String(url)).pathname;
    calls.push({
      path,
      body: options?.body ? JSON.parse(String(options.body)) : null,
    });
    if (path === '/bank/resolve')
      return response({
        account_number: '0123456789',
        account_name: 'Amina Yusuf',
      });
    if (path === '/customer')
      return response({
        email: 'amina@example.test',
        customer_code: 'CUS_test',
      });
    if (path === '/customer/CUS_test/identification') return response({});
    if (path === '/customer/CUS_test')
      return response({
        domain: 'test',
        customer_code: 'CUS_test',
        email: 'amina@example.test',
        identified: true,
      });
    if (path === '/transferrecipient')
      return response({
        recipient_code: 'RCP_test',
        domain: 'test',
        currency: 'NGN',
        details: { account_number: '0123456789', bank_code: '058' },
      });
    if (path === '/transfer') return response({});
    return response({
      reference: 'wd_fixture1234567890',
      amount: 100000,
      fee_charged: 1000,
      currency: 'NGN',
      domain: 'test',
      status: 'success',
      recipient: { recipient_code: 'RCP_test' },
    });
  };
  const provider = new PaystackProvider(key, fetcher);
  expect(
    (await provider.resolvePayoutAccount('058', '0123456789')).accountName,
  ).toBe('Amina Yusuf');
  expect(
    await provider.payoutCustomer('amina@example.test', 'Amina', 'Yusuf'),
  ).toBe('CUS_test');
  await provider.validatePayoutCustomer('CUS_test', {
    bankCode: '058',
    accountNumber: '0123456789',
    bvn: '22222222222',
    firstName: 'Amina',
    lastName: 'Yusuf',
  });
  expect(
    await provider.verifyPayoutCustomer('CUS_test', 'amina@example.test'),
  ).toBe(true);
  expect(
    await provider.payoutRecipient({
      bankCode: '058',
      accountNumber: '0123456789',
      accountName: 'Amina Yusuf',
    }),
  ).toBe('RCP_test');
  await provider.sendPayout({
    reference: 'wd_fixture1234567890',
    recipientCode: 'RCP_test',
    amountKobo: 100000,
  });
  expect(await provider.verifyPayout('wd_fixture1234567890')).toMatchObject({
    reference: 'wd_fixture1234567890',
    recipientCode: 'RCP_test',
    feeKobo: 1000,
  });
  expect(calls.at(-1)?.path).toBe('/transfer/verify/wd_fixture1234567890');
  expect(calls.find((call) => call.path === '/transfer')?.body).toMatchObject({
    reference: 'wd_fixture1234567890',
    source: 'balance',
  });
});
it('rejects live or malformed keys and verifies the exact raw webhook bytes', () => {
  for (const value of ['', 'sk_live_notallowed', 'pk_test_notallowed'])
    expect(() => new PaystackProvider(value)).toThrow();
  const p = new PaystackProvider(key);
  const raw = Buffer.from('{"event":"charge.success"}');
  const signature = createHmac('sha512', key).update(raw).digest('hex');
  expect(p.verifySignature(raw, signature)).toBe(true);
  expect(p.verifySignature(Buffer.from(raw.toString() + ' '), signature)).toBe(
    false,
  );
  expect(p.verifySignature(raw, 'x')).toBe(false);
});
it('uses fixed HTTPS Paystack endpoints with test credentials and extracts verified transfer data', async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    response({
      reference: 'ref-12345678',
      amount: 1000000,
      fees: 10000,
      currency: 'NGN',
      domain: 'test',
      status: 'success',
      customer: { customer_code: 'CUS_1234' },
      authorization: { channel: 'dedicated_nuban' },
    }),
  );
  const p = new PaystackProvider(key, fetcher);
  expect(await p.verifyTransfer('ref-12345678')).toMatchObject({
    reference: 'ref-12345678',
    feeKobo: 10000,
    customerCode: 'CUS_1234',
  });
  const call = fetcher.mock.calls[0];
  expect(String(call?.[0])).toBe(
    'https://api.paystack.co/transaction/verify/ref-12345678',
  );
  expect(call?.[1]?.redirect).toBe('error');
});
it('fails safely on provider HTTP errors and invalid money without exposing response data', async () => {
  const p = new PaystackProvider(key, async () =>
    response({ secret: 'must-not-leak' }, 500),
  );
  await expect(p.verifyTransfer('ref-12345678')).rejects.toThrow(
    'Bank transfer service is unavailable',
  );
  const invalid = new PaystackProvider(key, async () =>
    response({
      reference: 'ref',
      amount: 1.5,
      fees: 0,
      currency: 'NGN',
      domain: 'test',
      status: 'success',
      customer: { customer_code: 'CUS_1234' },
      authorization: { channel: 'dedicated_nuban' },
    }),
  );
  await expect(invalid.verifyTransfer('ref-12345678')).rejects.toThrow();
});
it('requires identified test customers and active assigned NGN accounts', async () => {
  const customer = {
    email: 'ada@example.test',
    domain: 'test',
    customer_code: 'CUS_1234',
    identified: true,
    dedicated_account: {
      account_number: '9930000001',
      currency: 'NGN',
      active: true,
      assigned: true,
      bank: { name: 'Test Bank' },
    },
  };
  const p = new PaystackProvider(key, async () => response(customer));
  expect(await p.getAccount('ada@example.test')).toMatchObject({
    identified: true,
    accountNumber: '9930000001',
  });
  await expect(p.getAccount('other@example.test')).rejects.toThrow();
  expect(
    await new PaystackProvider(key, async () =>
      response({ ...customer, identified: false }),
    ).getAccount('ada@example.test'),
  ).toBeNull();
  expect(
    await new PaystackProvider(
      key,
      async () => new Response('', { status: 404 }),
    ).getAccount('ada@example.test'),
  ).toBeNull();
  await expect(
    new PaystackProvider(key, async () =>
      response({ ...customer, domain: 'live' }),
    ).getAccount('ada@example.test'),
  ).rejects.toThrow();
});
it('sends explicit identity details to test-bank only and handles asynchronous assignment', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => response(undefined));
  const p = new PaystackProvider(key, fetcher);
  await p.assignAccount({
    email: 'ada@example.test',
    firstName: 'Ada',
    lastName: 'Okafor',
    phone: '+2348030000000',
    bvn: '20012345678',
    bankCode: '007',
    accountNumber: '0123456789',
    consent: true,
    feePolicy: 'paystack-dva-v1',
  });
  const payload = JSON.parse(
    String(fetcher.mock.calls[0]?.[1]?.body),
  ) as Record<string, unknown>;
  expect(payload.preferred_bank).toBe('test-bank');
  expect(payload.bvn).toBe('20012345678');
});
it('paginates provider results in pages of 50 and excludes other channels', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      response(
        Array.from({ length: 50 }, (_, i) => ({
          reference: `ref-${i}`,
          domain: 'test',
          authorization: { channel: 'dedicated_nuban' },
        })),
      ),
    )
    .mockResolvedValueOnce(
      response([
        {
          reference: 'card-ref',
          domain: 'test',
          authorization: { channel: 'card' },
        },
      ]),
    );
  const p = new PaystackProvider(key, fetcher);
  expect(
    await p.listTransfers(new Date('2026-10-23'), new Date('2026-10-24')),
  ).toHaveLength(50);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it('initializes card-only hosted checkout using the server-owned reference and NGN amount', async () => {
  const reference = 'auction-card-synthetic123';
  const fetcher = vi.fn<typeof fetch>(async () =>
    response({
      reference,
      authorization_url: 'https://checkout.paystack.com/synthetic123',
      access_code: 'synthetic-access-code',
    }),
  );
  const p = new PaystackProvider(key, fetcher);
  expect(
    await p.initializeCard({
      email: 'ada@example.test',
      reference,
      amountKobo: 1000000,
    }),
  ).toEqual({ authorizationUrl: 'https://checkout.paystack.com/synthetic123' });
  const payload = JSON.parse(
    String(fetcher.mock.calls[0]?.[1]?.body),
  ) as Record<string, unknown>;
  expect(payload).toEqual({
    email: 'ada@example.test',
    reference,
    amount: 1000000,
    currency: 'NGN',
    channels: ['card'],
  });
  expect(payload).not.toHaveProperty('card_number');
});
it('sends the server supplied callback URL with hosted checkout initialization', async () => {
  const reference = 'auction-card-callback';
  const callbackUrl =
    'http://localhost:3300/payments/return?kind=wallet&id=befb5e30-e497-47ec-ad8d-7258be80eadb';
  const fetcher = vi.fn<typeof fetch>(async () =>
    response({
      reference,
      authorization_url: 'https://checkout.paystack.com/callback-test',
    }),
  );
  await new PaystackProvider(key, fetcher).initializeCard({
    email: 'ada@example.test',
    reference,
    amountKobo: 1000000,
    callbackUrl,
  });
  expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({
    callback_url: callbackUrl,
  });
});
it('sends a cancel address so Paystack’s Cancel button returns the buyer', async () => {
  const reference = 'auction-transfer-cancel';
  const callbackUrl =
    'http://localhost:3300/payments/return?kind=wallet_transfer&id=befb5e30-e497-47ec-ad8d-7258be80eadb';
  const cancelUrl = callbackUrl + '&cancelled=1';
  const fetcher = vi.fn<typeof fetch>(async () =>
    response({
      reference,
      authorization_url: 'https://checkout.paystack.com/cancel-test',
    }),
  );
  await new PaystackProvider(key, fetcher).initializeCard({
    channel: 'bank_transfer',
    email: 'ada@example.test',
    reference,
    amountKobo: 1000000,
    callbackUrl,
    cancelUrl,
  });
  expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({
    callback_url: callbackUrl,
    metadata: { cancel_action: cancelUrl },
  });
});
it('reads an abandoned checkout whose authorization is empty', async () => {
  // Paystack's real answer for a cancelled transfer checkout (seen 2026-12-12).
  const result = {
    reference: 'auction-transfer-abandoned',
    amount: 50000,
    fees: null,
    currency: 'NGN',
    domain: 'test',
    status: 'abandoned',
    customer: { customer_code: 'CUS_synthetic', email: 'ada@example.test' },
    authorization: {},
    channel: 'bank_transfer',
  };
  expect(
    await new PaystackProvider(key, async () =>
      response(result),
    ).verifyTransfer(result.reference),
  ).toMatchObject({
    status: 'abandoned',
    channel: 'bank_transfer',
    feeKobo: null,
    cardCountry: undefined,
  });
});
it('rejects foreign checkout hosts and changed initialization references', async () => {
  const reference = 'auction-card-synthetic123';
  for (const result of [
    { reference, authorization_url: 'https://example.test/checkout' },
    {
      reference: 'changed-reference',
      authorization_url: 'https://checkout.paystack.com/synthetic123',
    },
    {
      reference,
      authorization_url: 'http://checkout.paystack.com/synthetic123',
    },
  ]) {
    await expect(
      new PaystackProvider(key, async () => response(result)).initializeCard({
        email: 'ada@example.test',
        reference,
        amountKobo: 1000000,
      }),
    ).rejects.toThrow();
  }
});
it('extracts card ownership and issuer information and supports pending transactions without an authorization yet', async () => {
  const result = {
    reference: 'auction-card-synthetic123',
    amount: 1000000,
    fees: 25000,
    currency: 'NGN',
    domain: 'test',
    status: 'success',
    customer: { customer_code: 'CUS_synthetic', email: 'ada@example.test' },
    authorization: { channel: 'card', country_code: 'NG' },
  };
  expect(
    await new PaystackProvider(key, async () =>
      response(result),
    ).verifyTransfer(result.reference),
  ).toMatchObject({
    customerEmail: 'ada@example.test',
    cardCountry: 'NG',
    channel: 'card',
    feeKobo: 25000,
  });
  expect(
    await new PaystackProvider(key, async () =>
      response({
        ...result,
        status: 'pending',
        fees: null,
        authorization: null,
        channel: 'card',
      }),
    ).verifyTransfer(result.reference),
  ).toMatchObject({ status: 'pending', feeKobo: null, channel: 'card' });
});
it('includes only locally scoped card references alongside DVA transfers during reconciliation', async () => {
  const rows = [
    {
      reference: 'auction-card-synthetic123',
      domain: 'test',
      authorization: { channel: 'card' },
    },
    {
      reference: 'other-product-card',
      domain: 'test',
      authorization: { channel: 'card' },
    },
    {
      reference: 'bank-reference',
      domain: 'test',
      authorization: { channel: 'dedicated_nuban' },
    },
  ];
  expect(
    await new PaystackProvider(key, async () => response(rows)).listTransfers(
      new Date('2026-10-24'),
      new Date('2026-10-25'),
    ),
  ).toEqual(['auction-card-synthetic123', 'bank-reference']);
});
