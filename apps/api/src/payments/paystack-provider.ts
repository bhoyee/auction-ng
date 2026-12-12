import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { z } from 'zod';
import {
  pageInputSchema,
  paymentBankPageSchema,
  type PageInput,
  type VirtualAccountInput,
} from '@auction-ng/shared';
import type { PaymentProvider } from './payment-provider';
import { PayoutSetupError } from './payment-provider';

const code = z.string().regex(/^CUS_[A-Za-z0-9_-]+$/);
const kobo = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export class PaystackProvider implements PaymentProvider {
  async resolvePayoutAccount(bankCode: string, accountNumber: string) {
    const value = z
      .object({
        account_number: z.literal(accountNumber),
        account_name: z.string().min(1),
      })
      .parse(
        await this.request(
          `/bank/resolve?${new URLSearchParams({ bank_code: bankCode, account_number: accountNumber })}`,
        ),
      );
    return {
      accountName: value.account_name,
      bankName: 'Nigerian bank account',
    };
  }
  async payoutCustomer(email: string, firstName: string, lastName: string) {
    const value = z.object({ email: z.email(), customer_code: code }).parse(
      await this.request('/customer', {
        email,
        first_name: firstName,
        last_name: lastName,
      }),
    );
    if (value.email.toLowerCase() !== email.toLowerCase())
      throw new ServiceUnavailableException();
    return value.customer_code;
  }
  async validatePayoutCustomer(
    customerCode: string,
    input: {
      bankCode: string;
      accountNumber: string;
      bvn: string;
      firstName: string;
      lastName: string;
    },
  ) {
    await this.request(
      `/customer/${encodeURIComponent(customerCode)}/identification`,
      {
        country: 'NG',
        type: 'bank_account',
        bank_code: input.bankCode,
        account_number: input.accountNumber,
        bvn: input.bvn,
        first_name: input.firstName,
        last_name: input.lastName,
      },
    );
  }
  async verifyPayoutCustomer(customerCode: string, email: string) {
    const value = z
      .object({
        domain: z.literal('test'),
        customer_code: z.literal(customerCode),
        email: z.email(),
        identified: z.boolean(),
      })
      .parse(
        await this.request(`/customer/${encodeURIComponent(customerCode)}`),
      );
    return (
      value.identified && value.email.toLowerCase() === email.toLowerCase()
    );
  }
  async payoutRecipient(input: {
    bankCode: string;
    accountNumber: string;
    accountName: string;
  }) {
    const value = z
      .object({
        recipient_code: z.string().regex(/^RCP_[A-Za-z0-9]+$/),
        domain: z.literal('test'),
        currency: z.literal('NGN'),
        details: z.object({
          account_number: z.literal(input.accountNumber),
          bank_code: z.literal(input.bankCode),
        }),
      })
      .parse(
        await this.request('/transferrecipient', {
          type: 'nuban',
          currency: 'NGN',
          name: input.accountName,
          account_number: input.accountNumber,
          bank_code: input.bankCode,
        }),
      );
    return value.recipient_code;
  }
  async sendPayout(input: {
    reference: string;
    recipientCode: string;
    amountKobo: number;
  }) {
    await this.request('/transfer', {
      source: 'balance',
      currency: 'NGN',
      reference: input.reference,
      recipient: input.recipientCode,
      amount: input.amountKobo,
      reason: 'GiddyDeal wallet withdrawal',
    });
  }
  async verifyPayout(reference: string) {
    const raw = await this.request(
      `/transfer/verify/${encodeURIComponent(reference)}`,
      undefined,
      true,
    );
    if (raw === null) return null;
    const value = z
      .object({
        reference: z.string(),
        amount: kobo,
        fee_charged: kobo,
        currency: z.string(),
        domain: z.string(),
        status: z.string(),
        recipient: z.object({ recipient_code: z.string() }),
        gateway_response: z.string().max(200).nullish(),
      })
      .parse(raw);
    return {
      reference: value.reference,
      amountKobo: value.amount,
      feeKobo: value.fee_charged,
      currency: value.currency,
      domain: value.domain,
      status: value.status,
      recipientCode: value.recipient.recipient_code,
      failureReason: value.gateway_response ?? null,
    };
  }
  async payoutBalance() {
    const value = z
      .array(z.object({ currency: z.string(), balance: kobo }))
      .parse(await this.request('/balance'));
    return value.find((row) => row.currency === 'NGN')?.balance ?? 0;
  }
  constructor(
    private readonly secret: string,
    private readonly fetcher: typeof fetch = fetch,
    /**
     * Local development only: offer Paystack's test bank (001), which test
     * mode resolves without the 3-a-day limit on real banks. Never shown in
     * production (2026-12-03).
     */
    private readonly options: { testBank?: boolean } = {},
  ) {
    if (!/^sk_test_[A-Za-z0-9]+$/.test(secret))
      throw new Error('Only a Paystack test secret key is allowed.');
  }
  verifySignature(raw: Buffer, signature: string) {
    if (!/^[a-f0-9]{128}$/i.test(signature)) return false;
    const expected = createHmac('sha512', this.secret).update(raw).digest();
    return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
  }
  private async request(
    path: string,
    body?: unknown,
    allowMissing = false,
    includeMeta = false,
  ): Promise<unknown> {
    try {
      const response = await this.fetcher(
        new URL(path, 'https://api.paystack.co'),
        {
          method: body === undefined ? 'GET' : 'POST',
          redirect: 'error',
          headers: {
            Authorization: `Bearer ${this.secret}`,
            'Content-Type': 'application/json',
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(10000),
        },
      );
      if (allowMissing && response.status === 404) return null;
      // Paystack answers an unknown payment reference with 400.
      if (
        allowMissing &&
        path.startsWith('/transaction/verify/') &&
        response.status === 400
      )
        return null;
      // Paystack couldn't find the account: the buyer can fix this, so it
      // isn't reported as our failure.
      if (
        path.startsWith('/bank/resolve?') &&
        (response.status === 400 || response.status === 422)
      )
        throw new BadRequestException(
          'We couldn’t find that account. Check the bank and the account number.',
        );
      if (!response.ok) {
        if (path === '/transfer' && response.status === 400) {
          const failure = z
            .object({
              status: z.literal(false),
              code: z.literal('transfer_unavailable'),
            })
            .safeParse(await response.json());
          if (failure.success) throw new PayoutSetupError();
        }
        throw new Error('Provider request failed');
      }
      const parsed = z
        .object({
          status: z.literal(true),
          data: z.unknown().optional(),
          meta: z.unknown().optional(),
        })
        .parse(await response.json());
      return includeMeta ? parsed : parsed.data;
    } catch (error) {
      if (
        error instanceof PayoutSetupError ||
        error instanceof BadRequestException
      )
        throw error;
      throw new ServiceUnavailableException(
        'Bank transfer service is unavailable. Try again later.',
      );
    }
  }
  async listBanks(input: PageInput) {
    const page = pageInputSchema.parse(input);
    const query = new URLSearchParams({
      country: 'nigeria',
      currency: 'NGN',
      use_cursor: 'true',
      perPage: String(page.limit),
    });
    if (page.cursor) {
      const cursor = Buffer.from(page.cursor, 'base64url').toString();
      if (!/^[A-Za-z0-9+/=_-]{1,512}$/.test(cursor))
        throw new BadRequestException();
      query.set('next', cursor);
    }
    const raw = z
      .object({
        data: z
          .array(
            z.object({
              name: z.string(),
              code: z.string(),
              active: z.boolean(),
              is_deleted: z.boolean(),
              country: z.literal('Nigeria'),
              currency: z.literal('NGN'),
            }),
          )
          .max(50),
        meta: z.object({
          next: z
            .string()
            .regex(/^[A-Za-z0-9+/=_-]{1,512}$/)
            .nullable(),
        }),
      })
      .parse(await this.request(`/bank?${query}`, undefined, false, true));
    const testBank =
      this.options.testBank &&
      process.env.NODE_ENV !== 'production' &&
      !page.cursor
        ? [{ name: 'Paystack test bank (local testing only)', code: '001' }]
        : [];
    return paymentBankPageSchema.parse({
      items: [
        ...testBank,
        ...raw.data
          .filter((bank) => bank.active && !bank.is_deleted)
          .map((bank) => ({ name: bank.name, code: bank.code })),
      ].slice(0, page.limit),
      nextCursor: raw.meta.next
        ? Buffer.from(raw.meta.next).toString('base64url')
        : null,
    });
  }
  async assignAccount(input: VirtualAccountInput & { email: string }) {
    await this.request('/dedicated_account/assign', {
      email: input.email,
      first_name: input.firstName,
      last_name: input.lastName,
      phone: input.phone,
      preferred_bank: 'test-bank',
      country: 'NG',
      bvn: input.bvn,
      bank_code: input.bankCode,
      account_number: input.accountNumber,
    });
  }
  async initializeCard(input: {
    callbackUrl?: string;
    cancelUrl?: string;
    channel?: 'card' | 'bank_transfer';
    email: string;
    reference: string;
    amountKobo: number;
  }) {
    const result = z
      .object({ reference: z.string(), authorization_url: z.url() })
      .parse(
        await this.request('/transaction/initialize', {
          email: input.email,
          amount: input.amountKobo,
          currency: 'NGN',
          reference: input.reference,
          channels: [input.channel ?? 'card'],
          ...(input.callbackUrl ? { callback_url: input.callbackUrl } : {}),
          ...(input.cancelUrl
            ? { metadata: { cancel_action: input.cancelUrl } }
            : {}),
        }),
      );
    const url = new URL(result.authorization_url);
    if (
      result.reference !== input.reference ||
      url.protocol !== 'https:' ||
      url.hostname !== 'checkout.paystack.com' ||
      url.username ||
      url.password ||
      url.port
    )
      throw new ServiceUnavailableException(
        'Invalid hosted checkout response.',
      );
    return { authorizationUrl: url.href };
  }
  async getAccount(email: string) {
    const raw = await this.request(
      `/customer/${encodeURIComponent(email)}`,
      undefined,
      true,
    );
    if (raw === null) return null;
    const customer = z
      .object({
        domain: z.literal('test'),
        email: z.string(),
        customer_code: code,
        identified: z.boolean(),
        dedicated_account: z
          .object({
            account_number: z.string().regex(/^\d{10}$/),
            currency: z.literal('NGN'),
            active: z.literal(true),
            assigned: z.literal(true),
            bank: z.object({ name: z.string() }),
          })
          .nullish(),
      })
      .parse(raw);
    if (customer.email.toLowerCase() !== email.toLowerCase())
      throw new ServiceUnavailableException();
    if (!customer.identified || !customer.dedicated_account) return null;
    return {
      customerCode: customer.customer_code,
      identified: true,
      bankName: customer.dedicated_account.bank.name,
      accountNumber: customer.dedicated_account.account_number,
    };
  }
  async verifyTransfer(reference: string) {
    return this.transaction(
      await this.request(
        `/transaction/verify/${encodeURIComponent(reference)}`,
      ),
    );
  }
  /** Like verifyTransfer, but null when Paystack has no such payment. */
  async findTransfer(reference: string) {
    const raw = await this.request(
      `/transaction/verify/${encodeURIComponent(reference)}`,
      undefined,
      true,
    );
    return raw === null ? null : this.transaction(raw);
  }
  private transaction(raw: unknown) {
    const value = z
      .object({
        reference: z.string(),
        amount: kobo,
        fees: kobo.nullish(),
        currency: z.string(),
        domain: z.string(),
        status: z.string(),
        customer: z.object({
          customer_code: code,
          email: z.email().optional(),
        }),
        // A cancelled or abandoned checkout comes back with an empty
        // authorization ({}), so channel is optional here.
        authorization: z
          .object({
            channel: z.string().optional(),
            country_code: z
              .string()
              .regex(/^[A-Z]{2}$/)
              .optional(),
          })
          .nullish(),
        channel: z.string().optional(),
      })
      .parse(raw);
    return {
      reference: value.reference,
      amountKobo: value.amount,
      feeKobo: value.fees ?? null,
      currency: value.currency,
      domain: value.domain,
      status: value.status,
      customerCode: value.customer.customer_code,
      channel: value.authorization?.channel ?? value.channel ?? '',
      customerEmail: value.customer.email,
      cardCountry: value.authorization?.country_code,
    };
  }
  async listTransfers(from: Date, to: Date) {
    const result: string[] = [];
    for (let page = 1; page <= 10000; page++) {
      const query = new URLSearchParams({
        from: from.toISOString(),
        to: to.toISOString(),
        status: 'success',
        perPage: '50',
        page: String(page),
      });
      const rows = z
        .array(
          z.object({
            reference: z.string(),
            domain: z.literal('test'),
            authorization: z.object({ channel: z.string() }).nullish(),
          }),
        )
        .max(50)
        .parse(await this.request(`/transaction?${query}`));
      result.push(
        ...rows
          .filter(
            (row) =>
              row.authorization?.channel === 'dedicated_nuban' ||
              // Wallet top-ups by card or transfer checkout, Buy Now
              // payments and storage fees (2026-12-03: the last two are
              // reconciled too).
              (['card', 'bank_transfer'].includes(
                row.authorization?.channel ?? '',
              ) &&
                /^auction-(card|transfer|buy|storage)-/.test(row.reference)),
          )
          .map((row) => row.reference),
      );
      if (rows.length < 50) return result;
    }
    throw new ServiceUnavailableException('Reconciliation page limit reached.');
  }
  private refund(raw: unknown) {
    const value = z
      .object({
        id: z.union([z.number().int(), z.string()]),
        status: z.string().max(40),
        amount: kobo,
      })
      .parse(raw);
    return {
      id: String(value.id),
      status: value.status.replace('-', '_'),
      amountKobo: value.amount,
    };
  }
  async refundPayment(input: { reference: string; note: string }) {
    return this.refund(
      await this.request('/refund', {
        transaction: input.reference,
        merchant_note: input.note.slice(0, 200),
      }),
    );
  }
  async getRefund(id: string) {
    if (!/^\d{1,20}$/.test(id)) return null;
    const raw = await this.request(`/refund/${id}`, undefined, true);
    return raw === null ? null : this.refund(raw);
  }
  async findRefunds(reference: string) {
    const payment = await this.request(
      `/transaction/verify/${encodeURIComponent(reference)}`,
      undefined,
      true,
    );
    if (payment === null) return [];
    const { id } = z
      .object({ id: z.union([z.number().int(), z.string()]) })
      .parse(payment);
    const query = new URLSearchParams({
      transaction: String(id),
      perPage: '50',
    });
    return z
      .array(z.unknown())
      .max(50)
      .parse(await this.request(`/refund?${query}`))
      .map((row) => this.refund(row));
  }
  /** Withdrawal transfers Paystack created in [from, to), any status. */
  async listPayouts(from: Date, to: Date) {
    const result: string[] = [];
    for (let page = 1; page <= 10000; page++) {
      const query = new URLSearchParams({
        from: from.toISOString(),
        to: to.toISOString(),
        perPage: '50',
        page: String(page),
      });
      const rows = z
        .array(
          z.object({
            reference: z.string().nullish(),
            domain: z.literal('test'),
          }),
        )
        .max(50)
        .parse(await this.request(`/transfer?${query}`));
      for (const row of rows)
        if (row.reference && /^wd_[a-f0-9]{32}$/.test(row.reference))
          result.push(row.reference);
      if (rows.length < 50) return result;
    }
    throw new ServiceUnavailableException('Reconciliation page limit reached.');
  }
}
