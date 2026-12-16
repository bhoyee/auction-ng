import { requireStaffPermission } from '../auth/staff-access';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  calculateWithdrawal,
  DEFAULT_WITHDRAWAL_RULES,
  fromLedgerKobo,
  type WithdrawalAttention,
  withdrawalBankInputSchema,
  withdrawalConfirmSchema,
  withdrawalSchema,
  withdrawalStartSchema,
  canCancelWithdrawal,
  isUnfinishedWithdrawal,
  WITHDRAWAL_CODE_ATTEMPTS,
  WITHDRAWAL_IN_FLIGHT,
  WITHDRAWAL_IN_PROGRESS,
  BVN_ALREADY_LINKED,
  BANK_ACCOUNT_ALREADY_LINKED,
  WITHDRAWAL_ACCOUNT_HELD,
  WITHDRAWAL_BUYER_SUSPENDED,
  withdrawalConflictMessages,
  withdrawalInProgressMessage,
  payoutNeedsApproval,
  mobileBuyerSessionRules,
  type WithdrawalReviewReason,
} from '@auction-ng/shared';
import type { Withdrawal, Prisma } from '../generated/prisma/client';
import { LedgerService } from '../ledger/ledger-service';
import { AuthService } from '../auth/auth-service';
import { verifyStaffPassword } from '../auth/staff-crypto';
import { decryptPii, encryptPii, hashPii } from '../security/pii';
import type { PaymentProvider } from '../payments/payment-provider';
import { PayoutSetupError } from '../payments/payment-provider';
import { paymentReturnUrl } from '../payments/payment-return-url';

const safe = (row: Withdrawal) =>
  withdrawalSchema.parse({
    id: row.id,
    // Buyers' apps only know "review" and "provider_account"; asking for ID
    // and a low Paystack balance are finance details (2026-12-04).
    status: row.status === 'id_requested' ? 'review' : row.status,
    processingIssue:
      row.processingIssue === 'provider_account' ? row.processingIssue : null,
    amountKobo: fromLedgerKobo(row.amountKobo),
    feeKobo: fromLedgerKobo(row.feeKobo),
    levyKobo: fromLedgerKobo(row.levyKobo),
    totalKobo: fromLedgerKobo(row.totalKobo),
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    reviewRequired: row.reviewRequired,
    settledFeeKobo:
      row.settledFeeKobo === null ? null : fromLedgerKobo(row.settledFeeKobo),
    returnedKobo:
      row.returnedKobo === null ? null : fromLedgerKobo(row.returnedKobo),
  });
import {
  details,
  masked,
  nameWords,
  matchesMask,
} from './withdrawal-bank-details';
import { BankChangeService } from './bank-change-service';
import { consumeTwoFactor, factorError } from '../auth/two-factor-proof';
import { acrossBuyers } from '../database/buyer-rows';
import { WalletControlsService } from '../payments/wallet-controls-service';
import { checkWithdrawal } from '../risk/risk-engine';
export class WithdrawalService {
  readonly bankChanges: BankChangeService;
  /** Refuses while another of the buyer's withdrawals is unfinished. */
  private async onlyOne(
    tx: Prisma.TransactionClient,
    userId: string,
    /** Confirming: only money already held or being sent blocks it. */
    confirming?: string,
  ) {
    const now = new Date();
    const open = await tx.withdrawal.findMany({
      where: {
        userId,
        ...(confirming
          ? {
              id: { not: confirming },
              status: { in: [...WITHDRAWAL_IN_FLIGHT] },
            }
          : {
              OR: [
                {
                  status: 'draft',
                  expiresAt: { gt: now },
                  attempts: { lt: WITHDRAWAL_CODE_ATTEMPTS },
                },
                { status: { in: [...WITHDRAWAL_IN_FLIGHT] } },
              ],
            }),
      },
      select: { status: true, expiresAt: true, attempts: true },
      take: 1,
    });
    if (open.some((r) => isUnfinishedWithdrawal(r, now)))
      throw new ConflictException({
        code: WITHDRAWAL_IN_PROGRESS,
        message: withdrawalInProgressMessage,
      });
  }
  private async notify(
    tx: Prisma.TransactionClient,
    row: Withdrawal,
    status:
      | 'review'
      | 'received'
      | 'id_requested'
      | 'success'
      | 'failed'
      | 'reversed'
      | 'rejected'
      | 'cancelled'
      | 'levy_returned'
      | 'levy_kept',
    feeKobo: bigint,
    /** Finance's reason when declining, shown to the buyer. */
    reason?: string,
    /** The ₦50 stamp duty set apart after a failed transfer. */
    levyHeldKobo = 0n,
  ) {
    const user = await tx.user.findUniqueOrThrow({
        where: { id: row.userId },
        select: { emailCiphertext: true },
      }),
      bank = await tx.withdrawalBank.findUniqueOrThrow({
        where: { id: row.bankId },
      });
    await tx.notification.createMany({
      skipDuplicates: true,
      data: [
        {
          userId: row.userId,
          reference: `withdrawal:${row.id}:${status}`,
          channel: 'email',
          template: 'withdrawal-v1',
          payloadCiphertext: encryptPii(
            JSON.stringify({
              emailCiphertext: user.emailCiphertext
                ? Buffer.from(user.emailCiphertext).toString('base64')
                : null,
              message: {
                reference: row.id.slice(0, 8).toUpperCase(),
                last4: details(bank).accountNumber.slice(-4),
                status,
                amountKobo: fromLedgerKobo(row.amountKobo),
                feeKobo: fromLedgerKobo(feeKobo),
                returnedKobo:
                  status === 'levy_returned'
                    ? fromLedgerKobo(row.levyKobo)
                    : status === 'levy_kept' ||
                        status === 'success' ||
                        status === 'review' ||
                        status === 'received' ||
                        status === 'id_requested' ||
                        (status === 'cancelled' && !row.holdId)
                      ? 0
                      : fromLedgerKobo(row.totalKobo - feeKobo - levyHeldKobo),
                ...(levyHeldKobo > 0n
                  ? { levyHeldKobo: fromLedgerKobo(levyHeldKobo) }
                  : {}),
                ...(reason ? { reason } : {}),
                walletUrl: new URL(
                  '/wallet',
                  paymentReturnUrl('wallet', row.id),
                ).href,
              },
            }),
            'notification',
          ),
        },
      ],
    });
  }
  readonly enabled: boolean;
  readonly rules: typeof DEFAULT_WITHDRAWAL_RULES;
  /** Set by the app: revokes bid sessions when an account is signed out. */
  fenceEligibility?: (
    tx: Prisma.TransactionClient,
    userId: string,
  ) => Promise<void>;
  constructor(
    private readonly ledger: LedgerService,
    private readonly auth: AuthService,
    private readonly provider?: PaymentProvider,
    options: { enabled?: boolean } = {},
  ) {
    this.enabled =
      options.enabled ?? process.env.WITHDRAWALS_ENABLED === 'true';
    const number = (key: string, fallback: number) =>
      z.coerce
        .number()
        .int()
        .positive()
        .safe()
        .parse(process.env[key] ?? fallback);
    this.rules = {
      ...DEFAULT_WITHDRAWAL_RULES,
      minimumKobo: number(
        'WITHDRAWAL_MINIMUM_KOBO',
        DEFAULT_WITHDRAWAL_RULES.minimumKobo,
      ),
    };
    this.bankChanges = new BankChangeService(ledger, auth, () =>
      this.available(),
    );
  }
  startBankChange(...args: Parameters<BankChangeService['start']>) {
    return this.bankChanges.start(...args);
  }
  confirmBankChange(...args: Parameters<BankChangeService['confirm']>) {
    return this.bankChanges.confirm(...args);
  }
  getBankChange(...args: Parameters<BankChangeService['get']>) {
    return this.bankChanges.get(...args);
  }
  /**
   * Daily limit per buyer (owner 2026-12-12): set by admins in Fees and
   * rules, read inside the caller's transaction so a change applies to the
   * next confirmation.
   */
  private async dailyLimit(tx: Prisma.TransactionClient = this.ledger.db) {
    const rules = await tx.payoutRules.findUniqueOrThrow({
      where: { id: 1 },
      select: { dailyLimitKobo: true },
    });
    return rules.dailyLimitKobo;
  }
  private available() {
    if (!this.enabled || !this.provider)
      throw new ServiceUnavailableException(
        'Withdrawals are not enabled. Contact support.',
      );
    return this.provider;
  }
  private async buyer(
    userId: string,
    tx: Prisma.TransactionClient = this.ledger.db,
  ) {
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (
      !user ||
      user.role !== 'buyer' ||
      user.status !== 'active' ||
      !user.emailVerifiedAt ||
      !user.emailCiphertext
    )
      throw new ForbiddenException(
        'A verified, active buyer account is required.',
      );
    return user;
  }
  async overview(userId: string) {
    await this.buyer(userId);
    const wallet = await this.ledger.db.wallet.findUnique({
      where: { userId },
    });
    const bank = await this.ledger.db.withdrawalBank.findFirst({
      where: { userId, isCurrent: true },
    });
    let automatic = 0n,
      review = 0n;
    if (wallet) {
      await this.ledger.db.$transaction(async (tx) => {
        const balance = await this.ledger.lockedBalances(tx, wallet.id);
        automatic = (await this.ledger.bankFunds(wallet.id, tx)).availableKobo;
        review = balance.availableKobo - automatic;
      });
    }
    return {
      bankChange: await this.bankChanges.active(userId),
      enabled:
        this.enabled &&
        (await new WalletControlsService(this.ledger).read())
          .withdrawalsEnabled &&
        Boolean(this.provider?.sendPayout && this.provider.verifyPayout),
      automaticAvailableKobo: fromLedgerKobo(automatic),
      reviewAvailableKobo: fromLedgerKobo(review),
      minimumKobo: this.rules.minimumKobo,
      dailyLimitKobo: fromLedgerKobo(await this.dailyLimit()),
      bank: bank ? masked(bank) : null,
    };
  }
  quote(amount: number) {
    this.available();
    try {
      return calculateWithdrawal(amount, this.rules);
    } catch {
      throw new BadRequestException('Check the withdrawal amount and minimum.');
    }
  }
  async quoteForBuyer(userId: string, amount: number) {
    const quote = this.quote(amount);
    await this.buyer(userId);
    await this.ledger.db.$transaction(async (tx) => {
      await new WalletControlsService(this.ledger).assertNew(tx, 'withdrawals');
      const wallet = await tx.wallet.findUnique({ where: { userId } });
      if (!wallet)
        throw new UnprocessableEntityException(
          'Insufficient funds to cover the withdrawal amount and fees.',
        );
      const balance = await this.ledger.lockedBalances(tx, wallet.id);
      if (balance.availableKobo < BigInt(quote.totalKobo))
        throw new UnprocessableEntityException(
          'Insufficient funds to cover the withdrawal amount and fees.',
        );
    });
    // A quote never reserves money; confirmation must still check under the wallet lock.
    return quote;
  }
  async verifyBank(
    userId: string,
    input: z.input<typeof withdrawalBankInputSchema>,
  ) {
    const provider = this.available();
    const value = withdrawalBankInputSchema.parse(input);
    const user = await this.buyer(userId);
    if (user.bvnHash && user.bvnHash !== hashPii(value.bvn, 'bvn'))
      throw new ConflictException(
        'Contact support to correct your verified identity details.',
      );
    if (
      !provider.resolvePayoutAccount ||
      !provider.payoutCustomer ||
      !provider.validatePayoutCustomer
    )
      throw new ServiceUnavailableException(
        'Bank verification is unavailable.',
      );
    const existing = await this.ledger.db.withdrawalBank.findFirst({
      where: { userId, isCurrent: true },
    });
    const accountHash = hashPii(
      `${value.bankCode}:${value.accountNumber}`,
      'withdrawal-account',
    );
    if (existing) {
      if (existing.accountHash !== accountHash)
        throw new ConflictException(
          'Contact support to change your withdrawal bank account.',
        );
      return this.retryBank(userId);
    }
    const bvnHash = hashPii(value.bvn, 'bvn');
    // Before Paystack, so a refused attempt costs no bank check (2026-12-03).
    await this.notLinkedElsewhere(userId, bvnHash, accountHash);
    const resolved = await provider.resolvePayoutAccount(
      value.bankCode,
      value.accountNumber,
    );
    const words = nameWords(resolved.accountName);
    if (
      ![...nameWords(value.firstName), ...nameWords(value.lastName)].every(
        (word) => words.includes(word),
      )
    )
      throw new BadRequestException(
        'Use the names registered to your bank account and BVN.',
      );
    const bank = await this.ledger.db
      .$transaction(async (tx) => {
        await tx.user.update({
          where: { id: userId },
          data: {
            bvnHash,
            bvnCiphertext: encryptPii(value.bvn, 'bvn'),
          },
        });
        return tx.withdrawalBank.create({
          data: {
            userId,
            accountHash,
            detailsCiphertext: encryptPii(
              JSON.stringify({
                bankCode: value.bankCode,
                accountNumber: value.accountNumber,
                accountName: resolved.accountName,
                bankName: resolved.bankName,
                firstName: value.firstName,
                lastName: value.lastName,
              }),
              'withdrawal-bank',
            ),
          },
        });
      })
      .catch(async (error: unknown) => {
        // Another buyer saved the same BVN or account in the meantime.
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === 'P2002'
        )
          await this.notLinkedElsewhere(userId, bvnHash, accountHash);
        throw error;
      });
    return this.retryBank(bank.userId);
  }
  /** One BVN and one bank account per buyer; refusals carry no penalty. */
  private async notLinkedElsewhere(
    userId: string,
    bvnHash: string,
    accountHash: string,
  ) {
    const db = this.ledger.db;
    const [bvnOwner, accountOwner] = await Promise.all([
      db.user.findFirst({
        where: { bvnHash, id: { not: userId } },
        select: { id: true },
      }),
      acrossBuyers(() =>
        db.withdrawalBank.findFirst({
          where: { accountHash, userId: { not: userId } },
          select: { id: true },
        }),
      ),
    ]);
    const code = bvnOwner
      ? BVN_ALREADY_LINKED
      : accountOwner
        ? BANK_ACCOUNT_ALREADY_LINKED
        : undefined;
    if (code)
      throw new ConflictException({
        code,
        message: withdrawalConflictMessages[code],
      });
  }
  async retryBank(userId: string) {
    const provider = this.available(),
      user = await this.buyer(userId);
    let bank = await this.ledger.db.withdrawalBank.findFirstOrThrow({
      where: { userId, isCurrent: true },
    });
    if (bank.status !== 'pending') return masked(bank);
    if (
      !provider.payoutCustomer ||
      !provider.validatePayoutCustomer ||
      !user.bvnCiphertext
    )
      throw new ServiceUnavailableException(
        'Identity verification is unavailable.',
      );
    const account = details(bank);
    if (!bank.customerCode) {
      const customerCode = await provider.payoutCustomer(
        decryptPii(Buffer.from(user.emailCiphertext ?? []), 'email'),
        account.firstName,
        account.lastName,
      );
      bank = await this.ledger.db.withdrawalBank.update({
        where: { id: bank.id },
        data: { customerCode },
      });
    }
    if (!bank.customerCode) throw new ConflictException();
    await provider.validatePayoutCustomer(bank.customerCode, {
      ...account,
      bvn: decryptPii(Buffer.from(user.bvnCiphertext), 'bvn'),
    });
    return masked(bank);
  }
  async providerEvent(event: string, data: unknown) {
    if (
      ['transfer.success', 'transfer.failed', 'transfer.reversed'].includes(
        event,
      )
    ) {
      const parsed = z
        .object({ reference: z.string().max(160) })
        .safeParse(data);
      if (!parsed.success) throw new BadRequestException();
      const row = await this.ledger.db.withdrawal.findUnique({
        where: { reference: parsed.data.reference },
      });
      if (row) await this.process(row.id);
      return;
    }
    if (
      ![
        'customeridentification.success',
        'customeridentification.failed',
      ].includes(event)
    )
      return;
    const value = z
      .object({
        customer_code: z.string(),
        identification: z.object({
          country: z.literal('NG'),
          type: z.literal('bank_account'),
          bank_code: z.string(),
          account_number: z.string(),
          bvn: z.string(),
        }),
      })
      .parse(data);
    if (await this.bankChanges.providerEvent(event, value)) return;
    const bank = await this.ledger.db.withdrawalBank.findFirst({
      where: {
        customerCode: value.customer_code,
        isCurrent: true,
        status: 'pending',
      },
    });
    if (!bank || bank.status !== 'pending') return;
    const user = await this.buyer(bank.userId);
    const account = details(bank);
    const bvn = user.bvnCiphertext
      ? decryptPii(Buffer.from(user.bvnCiphertext), 'bvn')
      : '';
    if (
      value.identification.bank_code !== account.bankCode ||
      !matchesMask(
        account.accountNumber,
        value.identification.account_number,
      ) ||
      !matchesMask(bvn, value.identification.bvn)
    )
      throw new BadRequestException(
        'Bank verification does not match the requested account.',
      );
    if (event.endsWith('.failed')) {
      await this.ledger.db.withdrawalBank.updateMany({
        where: { id: bank.id, status: 'pending' },
        data: { status: 'rejected' },
      });
      return;
    }
    const provider = this.available();
    const email = decryptPii(Buffer.from(user.emailCiphertext ?? []), 'email');
    if (
      !provider.verifyPayoutCustomer ||
      !(await provider.verifyPayoutCustomer(value.customer_code, email))
    )
      throw new ConflictException('Identity verification is not confirmed.');
    await this.ledger.db.withdrawalBank.updateMany({
      where: { id: bank.id, status: 'pending' },
      data: { status: 'verified', verifiedAt: new Date() },
    });
  }
  async start(
    userId: string,
    sessionId: string,
    input: z.input<typeof withdrawalStartSchema>,
  ) {
    this.available();
    const value = withdrawalStartSchema.parse(input);
    const user = await this.buyer(userId);
    if (
      !user.buyerPasswordHash ||
      !(await verifyStaffPassword(value.password, user.buyerPasswordHash))
    )
      throw new UnauthorizedException('Check your password.');
    const quote = this.quote(value.amountKobo);
    if (quote.totalKobo !== value.acceptedTotalKobo)
      throw new ConflictException(
        'Withdrawal fees changed. Review the total again.',
      );
    const bank = await this.ledger.db.withdrawalBank.findFirst({
      where: { id: value.bankId, userId, status: 'verified' },
    });
    if (!bank)
      throw new ConflictException(
        'Verify your own bank account before withdrawing.',
      );
    const wallet = await this.ledger.db.wallet.findUniqueOrThrow({
      where: { userId },
    });
    // Bound to the sign-in chain, not the session row: a page reload
    // refreshes the session (new row, same family), and the buyer's retry of
    // the same withdrawal must still match it (2026-12-03).
    const session = await this.ledger.db.authSession.findFirst({
      where: { id: sessionId, userId },
      select: { familyId: true },
    });
    if (!session) throw new UnauthorizedException();
    const requestHash = hashPii(
      JSON.stringify([
        value.bankId,
        value.amountKobo,
        value.acceptedTotalKobo,
        session.familyId,
      ]),
      'withdrawal-request',
    );
    const row = await this.ledger.db.$transaction(async (tx) => {
      // Match deposit admission: global gate before buyer locks, including retries.
      await new WalletControlsService(this.ledger).admission(tx);
      await tx.$queryRaw`SELECT id FROM users WHERE id=${userId}::uuid FOR UPDATE`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${userId + value.idempotencyKey},529))`;
      const prior = await tx.withdrawal.findUnique({
        where: {
          userId_requestKey: { userId, requestKey: value.idempotencyKey },
        },
      });
      if (prior) {
        if (prior.requestHash !== requestHash)
          throw new ConflictException(
            'Use a new request key for a changed withdrawal.',
          );
        return prior;
      }
      // One withdrawal in progress at a time (owner, 2026-12-03). The user
      // row lock above serialises this with every other start and confirm.
      await this.onlyOne(tx, userId);
      await new WalletControlsService(this.ledger).assertNew(tx, 'withdrawals');
      await this.bankChanges.noVerification(tx, userId);
      const currentBank = await tx.withdrawalBank.findFirst({
        where: { id: bank.id, userId, isCurrent: true, status: 'verified' },
      });
      if (!currentBank)
        throw new ConflictException(
          'Your bank changed. Reload and start again.',
        );
      const id = randomUUID(),
        code = randomInt(0, 1000000).toString().padStart(6, '0');
      return tx.withdrawal.create({
        data: {
          id,
          userId,
          walletId: wallet.id,
          bankId: bank.id,
          sessionId,
          requestKey: value.idempotencyKey,
          requestHash,
          reference: 'wd_' + id.replaceAll('-', ''),
          amountKobo: BigInt(quote.amountKobo),
          feeKobo: BigInt(quote.feeKobo),
          levyKobo: BigInt(quote.levyKobo),
          totalKobo: BigInt(quote.totalKobo),
          passwordSnapshot: hashPii(
            user.buyerPasswordHash ?? '',
            'withdrawal-password',
          ),
          codeHash: hashPii(id + ':' + code, 'withdrawal-code'),
          codeCiphertext: encryptPii(code, 'withdrawal-code'),
          expiresAt: new Date(Date.now() + 300000),
        },
      });
    });
    if (
      row.status === 'draft' &&
      bank.isCurrent &&
      !row.emailedAt &&
      row.expiresAt > new Date()
    ) {
      await this.auth.sendWithdrawalCode(
        decryptPii(Buffer.from(user.emailCiphertext ?? []), 'email'),
        decryptPii(Buffer.from(row.codeCiphertext), 'withdrawal-code'),
      );
      await this.ledger.db.withdrawal.updateMany({
        where: { id: row.id, emailedAt: null },
        data: { emailedAt: new Date() },
      });
    }
    return safe(row);
  }
  async confirm(
    userId: string,
    sessionId: string,
    input: z.input<typeof withdrawalConfirmSchema>,
  ) {
    this.available();
    const value = withdrawalConfirmSchema.parse(input);
    const outcome = await this.ledger.db.$transaction(async (tx) => {
      // Same user/session/wallet lock order as password and eligibility changes.
      await tx.$queryRaw`SELECT id FROM users WHERE id=${userId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM auth_sessions WHERE id=${sessionId}::uuid FOR UPDATE`;
      const user = await this.buyer(userId, tx);
      const session = await tx.authSession.findFirst({
        where: {
          id: sessionId,
          userId,
          buyerMfa: true,
          staffMfa: false,
          staffAuthenticated: false,
          authenticatorVersion: user.authenticatorVersion,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
      });
      if (!session) throw new UnauthorizedException();
      await tx.$queryRaw`SELECT id FROM withdrawals WHERE id=${value.id}::uuid AND user_id=${userId}::uuid FOR UPDATE`;
      const row = await tx.withdrawal.findFirst({
        where: { id: value.id, userId },
      });
      if (!row) throw new NotFoundException();
      if (row.sessionId !== sessionId) {
        // Refresh rotates the row ID, but cannot change the verified sign-in chain.
        const origin = await tx.authSession.findUnique({
          where: { id: row.sessionId },
        });
        if (
          !origin ||
          origin.userId !== userId ||
          !origin.revokedAt ||
          !origin.buyerMfa ||
          origin.staffMfa ||
          origin.staffAuthenticated ||
          origin.familyId !== session.familyId ||
          origin.deviceHash !== session.deviceHash ||
          origin.client !== session.client ||
          origin.authenticatorVersion !== session.authenticatorVersion ||
          origin.expiresAt <= new Date() ||
          // Website sign-ins never move their end. App sign-ins move it to
          // 90 days after each renewal (owner 2026-12-13), never further.
          (session.client === 'mobile'
            ? session.expiresAt.getTime() >
              Date.now() + mobileBuyerSessionRules.lifetimeMs
            : session.expiresAt > origin.expiresAt)
        )
          throw new ForbiddenException();
      }
      if (row.status !== 'draft') return { row };
      // Backstop for drafts made before the rule: never two held or sent.
      await this.onlyOne(tx, userId, row.id);
      await this.bankChanges.noVerification(tx, userId);
      if (
        row.expiresAt <= new Date() ||
        row.attempts >= 5 ||
        row.passwordSnapshot !==
          hashPii(user.buyerPasswordHash ?? '', 'withdrawal-password')
      )
        return { error: 'This withdrawal code expired. Start again.' };
      const actual = Buffer.from(
        hashPii(row.id + ':' + value.code, 'withdrawal-code'),
      );
      if (!timingSafeEqual(actual, Buffer.from(row.codeHash))) {
        await tx.withdrawal.update({
          where: { id: row.id },
          data: { attempts: { increment: 1 } },
        });
        return { error: 'Check the six-digit withdrawal code.' };
      }
      const factor = await consumeTwoFactor(tx, userId, value.factor);
      if (factor === 'required' || factor === 'invalid') {
        if (factor === 'invalid')
          await tx.withdrawal.update({
            where: { id: row.id },
            data: { attempts: { increment: 1 } },
          });
        return { factor };
      }
      const bank = await tx.withdrawalBank.findFirst({
        where: { id: row.bankId, userId, status: 'verified', isCurrent: true },
      });
      if (!bank) throw new ConflictException('Bank verification is required.');
      const balance = await this.ledger.lockedBalances(tx, row.walletId);
      if (balance.availableKobo < row.totalKobo)
        throw new ConflictException(
          'Available wallet funds are too low for this withdrawal and fees.',
        );
      const day = new Date(
        Math.floor((Date.now() + 3600000) / 86400000) * 86400000 - 3600000,
      );
      const used = await tx.withdrawal.aggregate({
        where: {
          userId,
          confirmedAt: { gte: day },
          status: {
            in: [
              'review',
              'id_requested',
              'queued',
              'processing',
              'pending',
              'success',
            ],
          },
        },
        _sum: { amountKobo: true },
      });
      // Refunds and payouts (owner 2026-12-04): the approval amount and the
      // daily limit (owner 2026-12-12) are both admin-set in Fees and rules.
      const rules = await tx.payoutRules.findUniqueOrThrow({
        where: { id: 1 },
      });
      if ((used._sum.amountKobo ?? 0n) + row.amountKobo > rules.dailyLimitKobo)
        throw new ConflictException(
          'Your daily withdrawal limit would be exceeded. Try a smaller amount or tomorrow.',
        );
      const bankFunds = await this.ledger.bankFunds(row.walletId, tx);
      // Fraud and risk (2026-11-30): checked the moment the buyer confirms.
      // A failed check never lets money out unreviewed: it holds instead.
      let risk: Awaited<ReturnType<typeof checkWithdrawal>> = {
        hold: false,
        signOut: false,
        reasons: [],
      };
      await tx.$executeRaw`SAVEPOINT withdrawal_risk`;
      try {
        risk = await checkWithdrawal(tx, { row, session });
        await tx.$executeRaw`RELEASE SAVEPOINT withdrawal_risk`;
      } catch (error) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT withdrawal_risk`;
        console.error('Withdrawal risk check failed; holding for review', {
          withdrawalId: row.id,
          error: error instanceof Error ? error.message : 'unknown',
        });
        risk = { hold: true, signOut: false, reasons: [] };
      }
      // Above the admin-set amount a withdrawal always waits for one finance
      // approval, on top of the existing checks.
      const reasons: WithdrawalReviewReason[] = [];
      if (
        payoutNeedsApproval(
          fromLedgerKobo(row.amountKobo),
          fromLedgerKobo(rules.approvalAboveKobo),
        )
      )
        reasons.push('over_limit');
      if (bankFunds.availableKobo < row.totalKobo) reasons.push('bank_funds');
      reasons.push(...risk.reasons);
      if (risk.hold && !risk.reasons.length) reasons.push('risk_check');
      const reviewRequired = reasons.length > 0;
      const holdId = randomUUID();
      await this.ledger.holdInTransaction(tx, {
        walletId: row.walletId,
        holdId,
        amountKobo: row.totalKobo,
        idempotencyKey: `withdraw:hold:${row.id}`,
        reference: `withdraw:hold:${row.id}`,
      });
      const updated = await tx.withdrawal.update({
        where: { id: row.id },
        data: {
          holdId,
          reviewRequired,
          reviewReasons: [...new Set(reasons)],
          confirmedAt: new Date(),
          status: reviewRequired ? 'review' : 'queued',
        },
      });
      await this.notify(
        tx,
        updated,
        reviewRequired ? 'review' : 'received',
        0n,
      );
      // Account takeover: sign the account out everywhere, so whoever holds
      // this session has to prove the password and email code again.
      if (risk.signOut) {
        // Also closes cached bid eligibility, so a hijacked session cannot
        // spend the wallet on bids or Buy Now either.
        await this.fenceEligibility?.(tx, userId);
        await tx.authSession.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      return { row: updated };
    });
    if ('error' in outcome) throw new BadRequestException(outcome.error);
    if ('factor' in outcome && outcome.factor)
      throw factorError(outcome.factor);
    return safe(outcome.row);
  }
  async get(userId: string, id: string) {
    const row = await this.ledger.db.withdrawal.findFirst({
      where: { id, userId },
    });
    if (!row) throw new NotFoundException();
    return safe(row);
  }
  async cancel(userId: string, id: string) {
    return this.ledger.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id=${userId}::uuid FOR UPDATE`;
      await this.buyer(userId, tx);
      const initial = await tx.withdrawal.findFirst({ where: { id, userId } });
      if (!initial) throw new NotFoundException();
      // Finance review also locks wallet before request; keep this order to avoid a deadlock.
      await this.ledger.lockedBalances(tx, initial.walletId);
      await tx.$queryRaw`SELECT id FROM withdrawals WHERE id=${id}::uuid AND user_id=${userId}::uuid FOR UPDATE`;
      const row = await tx.withdrawal.findUniqueOrThrow({ where: { id } });
      if (row.status === 'cancelled') return safe(row);
      if (!canCancelWithdrawal(row.status) || row.attemptedAt || row.payoutId)
        throw new ConflictException(
          'This withdrawal is already approved or closed and cannot be cancelled.',
        );
      if (row.status === 'review' || row.status === 'id_requested') {
        if (!row.holdId)
          throw new ConflictException(
            'The withdrawal reservation needs review.',
          );
        await this.ledger.releaseInTransaction(tx, {
          walletId: row.walletId,
          holdId: row.holdId,
          idempotencyKey: `withdraw:cancel:${id}`,
          reference: `withdraw:cancel:${id}`,
        });
      }
      const updated = await tx.withdrawal.update({
        where: { id },
        data: {
          status: 'cancelled',
          settledFeeKobo: 0n,
          returnedKobo: row.holdId ? row.totalKobo : 0n,
        },
      });
      await this.notify(tx, updated, 'cancelled', 0n);
      return safe(updated);
    });
  }
  /**
   * Freezing a wallet (Wallets and ledger part 2) stops its withdrawals that
   * haven't been sent to Paystack: awaiting review, or queued and not yet
   * attempted. The money goes back to available and the buyer is told it was
   * declined. Runs inside the freeze transaction, which already holds the
   * wallet lock; the sender only claims a queued row whose attempt is unset,
   * so it can never send one stopped here. Sent withdrawals settle normally.
   */
  async stopForFreezeInTransaction(
    tx: Prisma.TransactionClient,
    walletId: string,
    freezeId: string,
    actorId: string,
  ) {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM withdrawals
      WHERE wallet_id = ${walletId}::uuid AND status IN ('review', 'id_requested', 'queued')
        AND attempted_at IS NULL AND payout_id IS NULL
        -- No reservation means no money held: leave it for finance review
        -- rather than block the freeze.
        AND hold_id IS NOT NULL
      ORDER BY id FOR UPDATE`;
    let returnedKobo = 0n;
    for (const { id } of rows) {
      const row = await tx.withdrawal.findUniqueOrThrow({ where: { id } });
      const holdId = row.holdId;
      if (!holdId) continue;
      await this.ledger.releaseInTransaction(tx, {
        walletId,
        holdId,
        idempotencyKey: `withdraw:freeze:${id}`,
        reference: `withdraw:freeze:${id}`,
      });
      const updated = await tx.withdrawal.update({
        where: { id },
        data: {
          status: 'rejected',
          settledFeeKobo: 0n,
          returnedKobo: row.totalKobo,
        },
      });
      await tx.auditLog.create({
        data: {
          actorId,
          action: 'withdrawal.stopped_by_freeze',
          entityType: 'withdrawal',
          entityId: id,
          beforeCiphertext: encryptPii(
            JSON.stringify({
              status: row.status,
              totalKobo: String(row.totalKobo),
            }),
            'audit',
          ),
          afterCiphertext: encryptPii(
            JSON.stringify({ status: 'rejected', freezeId }),
            'audit',
          ),
        },
      });
      await this.notify(tx, updated, 'rejected', 0n);
      returnedKobo += row.totalKobo;
    }
    return { count: rows.length, returnedKobo };
  }
  async history(userId: string, limit: number, cursor?: string) {
    let anchor: { at: string; id: string; owner: string } | undefined;
    if (cursor) {
      try {
        anchor = z
          .object({
            at: z.iso.datetime(),
            id: z.uuid(),
            owner: z.literal(userId),
          })
          .strict()
          .parse(JSON.parse(Buffer.from(cursor, 'base64url').toString()));
      } catch {
        throw new BadRequestException(
          'Use the next cursor for your withdrawal list.',
        );
      }
    }
    const rows = await this.ledger.db.withdrawal.findMany({
      where: {
        userId,
        ...(anchor
          ? {
              OR: [
                { createdAt: { lt: new Date(anchor.at) } },
                { createdAt: new Date(anchor.at), id: { lt: anchor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const items = rows.slice(0, limit),
      last = items.at(-1);
    return {
      items: items.map(safe),
      nextCursor:
        rows.length > limit && last
          ? Buffer.from(
              JSON.stringify({
                at: last.createdAt.toISOString(),
                id: last.id,
                owner: userId,
              }),
            ).toString('base64url')
          : null,
    };
  }
  async process(id: string) {
    const provider = this.available();
    const recordSetupIssue = async (error: unknown) => {
      if (error instanceof PayoutSetupError)
        await this.ledger.db.withdrawal.updateMany({
          where: { id, status: { in: ['processing', 'pending'] } },
          data: { processingIssue: 'provider_account' },
        });
    };
    let row = await this.ledger.db.withdrawal.findUniqueOrThrow({
      where: { id },
    });
    if (!['queued', 'processing', 'pending', 'success'].includes(row.status))
      return;
    let bank = await this.ledger.db.withdrawalBank.findUniqueOrThrow({
      where: { id: row.bankId },
    });
    if (row.status === 'queued') {
      await this.buyer(row.userId);
      if (bank.status !== 'verified')
        throw new ConflictException(
          'Bank verification is required before payment.',
        );
      if (!bank.recipientCode) {
        if (!provider.payoutRecipient) throw new ServiceUnavailableException();
        const account = details(bank);
        const recipientCode = await provider.payoutRecipient(account);
        bank = await this.ledger.db.withdrawalBank.update({
          where: { id: bank.id },
          data: { recipientCode },
        });
      }
      // Refunds and payouts (2026-12-04): an approved payout waits while our
      // Paystack balance can't cover it, tells finance once a day, and goes
      // by itself when the balance allows. Check, claim and send run one at a
      // time across the API and the worker, against a fresh balance: Paystack
      // debits it when the transfer is created, so the next payout in line
      // sees what is left (amount + fee + stamp duty). The claim commits on
      // its own before Paystack is called: if this transaction then fails
      // (timeout, lost connection), the row must still read as attempted so
      // freeze and risk paths never release money that may be on its way.
      let claimedHere = false;
      type Sent = { waiting: boolean; error?: unknown };
      let sent: Sent;
      try {
        sent = await this.ledger.db.$transaction(
          async (tx): Promise<Sent> => {
            await tx.$executeRaw`SET LOCAL lock_timeout = '20s'`;
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('paystack-payout-send'))`;
            if (
              !(await this.balanceCovers(
                row.amountKobo + row.feeKobo + row.levyKobo,
              ))
            ) {
              const waiting = await tx.withdrawal.updateMany({
                where: { id, status: 'queued', attemptedAt: null },
                data: { processingIssue: 'low_balance', checkedAt: new Date() },
              });
              if (waiting.count)
                await tx.staffActivityEvent.createMany({
                  skipDuplicates: true,
                  data: [
                    {
                      sourceKey: 'payouts.low_balance:' + lagosDay(new Date()),
                      kind: 'payouts.low_balance',
                      entityId: id,
                    },
                  ],
                });
              return { waiting: true };
            }
            const claimed = await this.ledger.db.withdrawal.updateMany({
              where: { id, status: 'queued', attemptedAt: null },
              data: {
                status: 'processing',
                attemptedAt: new Date(),
                processingIssue: null,
              },
            });
            if (!claimed.count) return { waiting: false };
            claimedHere = true;
            try {
              if (!provider.sendPayout || !bank.recipientCode)
                throw new ServiceUnavailableException();
              await provider.sendPayout({
                reference: row.reference,
                recipientCode: bank.recipientCode,
                amountKobo: fromLedgerKobo(row.amountKobo),
              });
            } catch (error) {
              /* An ambiguous request must be verified, never blindly sent twice. */
              return { waiting: false, error };
            }
            return { waiting: false };
          },
          { maxWait: 30_000, timeout: 60_000 },
        );
      } catch (error) {
        // Claimed and maybe sent: verify by reference below, never resend blind.
        if (!claimedHere) throw error;
        sent = { waiting: false };
      }
      if (sent.waiting) return;
      if (sent.error !== undefined) await recordSetupIssue(sent.error);
    }
    if (!provider.verifyPayout) return;
    let remote = await provider.verifyPayout(row.reference);
    // Paystack documents retries with the original reference as the duplicate-
    // credit protection. Reconcile first; never replace that reference.
    if (
      !remote &&
      row.attemptedAt &&
      row.attemptedAt.getTime() < Date.now() - 30000 &&
      bank.recipientCode &&
      provider.sendPayout
    ) {
      const claimed = await this.ledger.db.withdrawal.updateMany({
        where: {
          id,
          status: { in: ['processing', 'pending'] },
          OR: [
            { checkedAt: null },
            { checkedAt: { lt: new Date(Date.now() - 1000) } },
          ],
        },
        data: { checkedAt: new Date() },
      });
      if (claimed.count) {
        try {
          await provider.sendPayout({
            reference: row.reference,
            recipientCode: bank.recipientCode,
            amountKobo: fromLedgerKobo(row.amountKobo),
          });
        } catch (error) {
          await recordSetupIssue(error);
          /* The original reference remains the only transfer identity. */
        }
        remote = await provider.verifyPayout(row.reference);
      }
    }
    if (!remote) {
      await this.ledger.db.withdrawal.updateMany({
        where: { id, status: { in: ['processing', 'pending'] } },
        data: { status: 'pending', checkedAt: new Date() },
      });
      return;
    }
    if (
      remote.reference !== row.reference ||
      remote.amountKobo !== fromLedgerKobo(row.amountKobo) ||
      remote.recipientCode !== bank.recipientCode ||
      remote.currency !== 'NGN' ||
      remote.domain !== 'test' ||
      !Number.isSafeInteger(remote.feeKobo) ||
      remote.feeKobo < 0 ||
      BigInt(remote.feeKobo) > row.feeKobo + row.levyKobo
    )
      throw new ConflictException('The transfer result needs reconciliation.');
    await this.ledger.db.$transaction(async (tx) => {
      await this.ledger.lockedBalances(tx, row.walletId);
      await tx.$queryRaw`SELECT id FROM withdrawals WHERE id=${id}::uuid FOR UPDATE`;
      row = await tx.withdrawal.findUniqueOrThrow({ where: { id } });
      if (['failed', 'reversed', 'rejected'].includes(row.status)) return;
      if (row.processingIssue)
        await tx.withdrawal.update({
          where: { id },
          data: { processingIssue: null },
        });
      if (!row.holdId) throw new ConflictException();
      const success = remote.status === 'success',
        failed = ['failed', 'reversed'].includes(remote.status);
      // Paystack's transfer record doesn't say whether the ₦50 stamp duty
      // comes back when a transfer fails. Owner rule (2026-12-04): give the
      // buyer what Paystack returned now and keep the ₦50 apart until finance
      // confirms what Paystack did with it (settleLevy). Never guess a tax
      // refund, and GiddyDeal never pays it in advance.
      if (row.status === 'success' && remote.status === 'failed')
        throw new ConflictException(
          'A completed transfer requires a verified reversal.',
        );
      if (!success && !failed) {
        await tx.withdrawal.update({
          where: { id },
          data: {
            ...(row.status === 'success' ? {} : { status: 'pending' }),
            checkedAt: new Date(),
          },
        });
        return;
      }
      if (success && row.status === 'success') {
        await tx.withdrawal.update({
          where: { id },
          data: { checkedAt: new Date() },
        });
        return;
      }
      const base = {
        walletId: row.walletId,
        holdId: row.holdId,
        idempotencyKey: `withdraw:release:${id}`,
        reference: `withdraw:release:${id}`,
      };
      if (row.status !== 'success')
        await this.ledger.releaseInTransaction(tx, base);
      if (success) {
        const payout = await this.ledger.payoutInTransaction(tx, {
          walletId: row.walletId,
          amountKobo: row.totalKobo,
          idempotencyKey: `withdraw:pay:${id}`,
          reference: `withdraw:pay:${id}`,
        });
        await tx.withdrawal.update({
          where: { id },
          data: {
            status: 'success',
            settledFeeKobo: row.feeKobo + row.levyKobo,
            returnedKobo: 0n,
            payoutId: payout.id,
            checkedAt: new Date(),
          },
        });
        await this.notify(tx, row, 'success', row.feeKobo + row.levyKobo);
      } else {
        // With the ₦50 apart, only Paystack's own fee can be kept here.
        const levy = row.levyKobo,
          reported = BigInt(remote.feeKobo),
          retained =
            levy > 0n && reported > row.feeKobo ? row.feeKobo : reported,
          returned = row.totalKobo - retained - levy;
        let levyHoldId: string | null = null;
        if (row.status === 'success' && row.payoutId) {
          // The ₦50 stays with the payout until finance settles it.
          await this.ledger.reversePayoutInTransaction(tx, {
            walletId: row.walletId,
            amountKobo: returned,
            sourceTransactionId: row.payoutId,
            idempotencyKey: `withdraw:reverse:${id}`,
            reference: `withdraw:reverse:${id}`,
          });
        } else {
          if (retained > 0n)
            await this.ledger.payoutInTransaction(tx, {
              walletId: row.walletId,
              amountKobo: retained,
              idempotencyKey: `withdraw:fee:${id}`,
              reference: `withdraw:fee:${id}`,
            });
          if (levy > 0n) {
            // Always fits: the release above freed at least ₦10,000.
            levyHoldId = randomUUID();
            await this.ledger.holdInTransaction(tx, {
              walletId: row.walletId,
              holdId: levyHoldId,
              amountKobo: levy,
              idempotencyKey: `withdraw:levy-hold:${id}`,
              reference: `withdraw:levy-hold:${id}`,
            });
          }
        }
        await tx.withdrawal.update({
          where: { id },
          data: {
            status: remote.status,
            checkedAt: new Date(),
            settledFeeKobo: retained,
            returnedKobo: returned,
            ...(levy > 0n ? { levyStatus: 'waiting', levyHoldId } : {}),
            failureReason: (
              remote.failureReason ||
              (remote.status === 'reversed'
                ? 'The bank sent the transfer back.'
                : 'Paystack reported the transfer as failed.')
            ).slice(0, 200),
          },
        });
        await tx.staffActivityEvent.createMany({
          skipDuplicates: true,
          data: [
            {
              sourceKey: 'withdrawal.failed:' + id,
              kind: 'withdrawal.failed',
              entityId: id,
            },
          ],
        });
        await this.notify(
          tx,
          row,
          remote.status === 'reversed' ? 'reversed' : 'failed',
          retained,
          undefined,
          levy,
        );
      }
    });
  }
  async maintain() {
    if (!this.enabled) return { checked: 0, failed: 0 };
    const pending = await this.ledger.db.withdrawal.findMany({
      where: { status: { in: ['queued', 'processing', 'pending'] } },
      orderBy: [{ checkedAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
      take: 3,
      select: { id: true },
    });
    const completed = await this.ledger.db.withdrawal.findMany({
      where: { status: 'success' },
      orderBy: [{ checkedAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
      take: 1,
      select: { id: true },
    });
    const rows = [...pending, ...completed];
    let failed = 0;
    for (const row of rows) {
      try {
        await this.process(row.id);
      } catch {
        failed++;
        await this.ledger.db.withdrawal.update({
          where: { id: row.id },
          data: { checkedAt: new Date() },
        });
      }
    }
    return { checked: rows.length, failed };
  }
  async review(actorId: string, id: string, approve: boolean, reason: string) {
    return this.ledger.db.$transaction(async (tx) => {
      await requireStaffPermission(tx, actorId, 'withdrawals.manage');
      const initial = await tx.withdrawal.findUniqueOrThrow({ where: { id } });
      await this.ledger.lockedBalances(tx, initial.walletId);
      await tx.$queryRaw`SELECT id FROM withdrawals WHERE id=${id}::uuid FOR UPDATE`;
      const row = await tx.withdrawal.findUniqueOrThrow({ where: { id } });
      if (
        row.reviewRequired &&
        approve &&
        [
          'queued',
          'processing',
          'pending',
          'success',
          'failed',
          'reversed',
        ].includes(row.status)
      )
        return safe(row);
      if (!approve && row.status === 'rejected') return safe(row);
      if (row.status !== 'review' && row.status !== 'id_requested')
        throw new ConflictException('This withdrawal is not awaiting review.');
      if (row.userId === actorId)
        throw new ForbiddenException('You can’t approve your own withdrawal.');
      if (approve) {
        // Fraud and risk (2026-11-30): never send money for a suspended or
        // held account; rejecting (money back to the wallet) stays allowed.
        const [owner, risk] = await Promise.all([
          tx.user.findUniqueOrThrow({
            where: { id: row.userId },
            select: { status: true },
          }),
          tx.riskAccountState.findUnique({
            where: { userId: row.userId },
            select: { withdrawalsHeldAt: true },
          }),
        ]);
        if (owner.status !== 'active')
          throw new ConflictException({
            code: WITHDRAWAL_BUYER_SUSPENDED,
            message: withdrawalConflictMessages[WITHDRAWAL_BUYER_SUSPENDED],
          });
        if (risk?.withdrawalsHeldAt)
          throw new ConflictException({
            code: WITHDRAWAL_ACCOUNT_HELD,
            message: withdrawalConflictMessages[WITHDRAWAL_ACCOUNT_HELD],
          });
      }
      if (!approve) {
        if (!row.holdId) throw new ConflictException();
        await this.ledger.releaseInTransaction(tx, {
          walletId: row.walletId,
          holdId: row.holdId,
          idempotencyKey: `withdraw:reject:${id}`,
          reference: `withdraw:reject:${id}`,
        });
        await this.notify(tx, row, 'rejected', 0n, reason);
      }
      await tx.auditLog.create({
        data: {
          actorId,
          action: approve ? 'withdrawal.approved' : 'withdrawal.rejected',
          entityType: 'withdrawal',
          entityId: id,
          afterCiphertext: encryptPii(JSON.stringify({ reason }), 'audit'),
          beforeCiphertext: encryptPii(
            JSON.stringify({
              status: row.status,
              totalKobo: String(row.totalKobo),
            }),
            'audit',
          ),
        },
      });
      return safe(
        await tx.withdrawal.update({
          where: { id },
          data: {
            status: approve ? 'queued' : 'rejected',
            decidedById: actorId,
            decidedAt: new Date(),
            decisionNoteCiphertext: encryptPii(reason, 'withdrawal-decision'),
            ...(!approve
              ? { settledFeeKobo: 0n, returnedKobo: row.totalKobo }
              : {}),
          },
        }),
      );
    });
  }
  private balanceCache?: { at: number; kobo: number };
  /**
   * Our Paystack balance covers this, read fresh (never the display cache);
   * unknown counts as yes because Paystack itself refuses an overdraft.
   */
  private async balanceCovers(kobo: bigint) {
    const provider = this.provider;
    if (!provider?.payoutBalance) return true;
    try {
      const fresh = await provider.payoutBalance();
      this.balanceCache = { at: Date.now(), kobo: fresh };
      return BigInt(fresh) >= kobo;
    } catch {
      return true;
    }
  }
  /** For the payout checks: our balance, or null when Paystack can't say. */
  async paystackBalance(): Promise<number | null> {
    if (!this.provider?.payoutBalance) return null;
    try {
      if (!this.balanceCache || Date.now() - this.balanceCache.at > 60_000)
        this.balanceCache = {
          at: Date.now(),
          kobo: await this.provider.payoutBalance(),
        };
      return this.balanceCache.kobo;
    } catch {
      return null;
    }
  }
  /**
   * Ask for ID (2026-12-04): the buyer is emailed how to send it; the money
   * stays set aside until finance approves or rejects.
   */
  async askForId(actorId: string, id: string, note: string) {
    return this.ledger.db.$transaction(async (tx) => {
      await requireStaffPermission(tx, actorId, 'withdrawals.manage');
      const initial = await tx.withdrawal.findUniqueOrThrow({ where: { id } });
      await this.ledger.lockedBalances(tx, initial.walletId);
      await tx.$queryRaw`SELECT id FROM withdrawals WHERE id=${id}::uuid FOR UPDATE`;
      const row = await tx.withdrawal.findUniqueOrThrow({ where: { id } });
      if (row.status === 'id_requested') return row;
      if (row.status !== 'review')
        throw new ConflictException('This withdrawal is not awaiting review.');
      const updated = await tx.withdrawal.update({
        where: { id },
        data: {
          status: 'id_requested',
          idRequestedAt: new Date(),
          idRequestedById: actorId,
        },
      });
      await tx.auditLog.create({
        data: {
          actorId,
          action: 'withdrawal.id_requested',
          entityType: 'withdrawal',
          entityId: id,
          beforeCiphertext: encryptPii(
            JSON.stringify({ status: row.status }),
            'audit',
          ),
          afterCiphertext: encryptPii(
            JSON.stringify({ status: 'id_requested', note }),
            'audit',
          ),
        },
      });
      await this.notify(tx, updated, 'id_requested', 0n);
      return updated;
    });
  }
  /**
   * Mark ID received (owner, 2026-12-05): the buyer replied to our email with
   * their ID. The queue then reads "ready to review" and the buyer's banner
   * goes; approving or rejecting is still a separate decision.
   */
  async markIdReceived(actorId: string, id: string, note: string) {
    return this.ledger.db.$transaction(async (tx) => {
      await requireStaffPermission(tx, actorId, 'withdrawals.manage');
      const initial = await tx.withdrawal.findUniqueOrThrow({ where: { id } });
      await this.ledger.lockedBalances(tx, initial.walletId);
      await tx.$queryRaw`SELECT id FROM withdrawals WHERE id=${id}::uuid FOR UPDATE`;
      const row = await tx.withdrawal.findUniqueOrThrow({ where: { id } });
      if (row.idReceivedAt) return row;
      if (row.status !== 'id_requested')
        throw new ConflictException(
          'We haven’t asked this buyer for ID, or the withdrawal was already decided.',
        );
      if (row.userId === actorId)
        throw new ForbiddenException(
          'You can’t record ID for your own withdrawal.',
        );
      const receivedAt = new Date();
      const updated = await tx.withdrawal.update({
        where: { id },
        data: { idReceivedAt: receivedAt, idReceivedById: actorId },
      });
      await tx.auditLog.create({
        data: {
          actorId,
          action: 'withdrawal.id_received',
          entityType: 'withdrawal',
          entityId: id,
          beforeCiphertext: encryptPii(
            JSON.stringify({ idReceivedAt: null }),
            'audit',
          ),
          afterCiphertext: encryptPii(
            JSON.stringify({ idReceivedAt: receivedAt.toISOString(), note }),
            'audit',
          ),
        },
      });
      return updated;
    });
  }
  /** What the buyer must do: send ID while finance is waiting for it. */
  async attention(userId: string): Promise<WithdrawalAttention> {
    const row = await this.ledger.db.withdrawal.findFirst({
      where: { userId, status: 'id_requested', idReceivedAt: null },
      orderBy: { idRequestedAt: 'desc' },
      select: {
        reference: true,
        amountKobo: true,
        idRequestedAt: true,
        createdAt: true,
      },
    });
    return {
      idRequest: row
        ? {
            reference: row.reference,
            amountKobo: fromLedgerKobo(row.amountKobo),
            requestedAt: (row.idRequestedAt ?? row.createdAt).toISOString(),
          }
        : null,
    };
  }
  /**
   * Retry a failed transfer (2026-12-04). The failed one is closed and its
   * money already back in the wallet, so the retry is a new reservation and
   * a new transfer, at most one per failed withdrawal (unique retry_of_id):
   * pressing Retry twice can never send twice.
   */
  async retry(actorId: string, id: string, note: string) {
    return this.ledger.db.$transaction(async (tx) => {
      await requireStaffPermission(tx, actorId, 'withdrawals.manage');
      // A retry is a new withdrawal: the marketplace-wide pause applies.
      await new WalletControlsService(this.ledger).assertNew(tx, 'withdrawals');
      const initial = await tx.withdrawal.findUniqueOrThrow({ where: { id } });
      await tx.$queryRaw`SELECT id FROM users WHERE id=${initial.userId}::uuid FOR UPDATE`;
      const balance = await this.ledger.lockedBalances(tx, initial.walletId);
      await tx.$queryRaw`SELECT id FROM withdrawals WHERE id=${id}::uuid FOR UPDATE`;
      const row = await tx.withdrawal.findUniqueOrThrow({ where: { id } });
      const prior = await tx.withdrawal.findUnique({
        where: { retryOfId: id },
      });
      if (prior) return prior;
      if (
        !['failed', 'reversed'].includes(row.status) ||
        row.payoutId ||
        !retryable(row)
      )
        throw new ConflictException(
          'Only a failed transfer whose money is back in the wallet can be retried.',
        );
      if (row.userId === actorId)
        throw new ForbiddenException('You can’t retry your own withdrawal.');
      // At most one retry per withdrawal, retries included (owner rule).
      if (row.retryOfId)
        throw new ConflictException(
          'This was already a retry. Ask the buyer to start a new withdrawal.',
        );
      await this.bankChanges.noVerification(tx, row.userId);
      const [owner, risk, bank] = await Promise.all([
        tx.user.findUniqueOrThrow({
          where: { id: row.userId },
          select: { status: true },
        }),
        tx.riskAccountState.findUnique({
          where: { userId: row.userId },
          select: { withdrawalsHeldAt: true },
        }),
        tx.withdrawalBank.findFirst({
          where: { id: row.bankId, isCurrent: true, status: 'verified' },
        }),
      ]);
      if (owner.status !== 'active')
        throw new ConflictException({
          code: WITHDRAWAL_BUYER_SUSPENDED,
          message: withdrawalConflictMessages[WITHDRAWAL_BUYER_SUSPENDED],
        });
      if (risk?.withdrawalsHeldAt)
        throw new ConflictException({
          code: WITHDRAWAL_ACCOUNT_HELD,
          message: withdrawalConflictMessages[WITHDRAWAL_ACCOUNT_HELD],
        });
      if (!bank)
        throw new ConflictException(
          'The buyer’s bank account changed. They need to start a new withdrawal.',
        );
      await this.onlyOne(tx, row.userId, id);
      if (balance.availableKobo < row.totalKobo)
        throw new ConflictException(
          row.levyStatus === 'waiting' &&
            row.levyHoldId &&
            balance.availableKobo + row.levyKobo >= row.totalKobo
            ? 'The ₦50 stamp duty from the failed transfer is still set aside in the buyer’s wallet. Settle it first, then retry.'
            : 'The buyer no longer has enough available in their wallet for this withdrawal and fees.',
        );
      // Money that didn't come from a bank top-up is never paid out without
      // review; a retry skips review, so it needs enough bank-funded money.
      if (
        (await this.ledger.bankFunds(row.walletId, tx)).availableKobo <
        row.totalKobo
      )
        throw new ConflictException(
          'Part of this money didn’t come from a bank top-up now. Ask the buyer to start a new withdrawal so it can be reviewed.',
        );
      const day = new Date(
        Math.floor((Date.now() + 3600000) / 86400000) * 86400000 - 3600000,
      );
      const used = await tx.withdrawal.aggregate({
        where: {
          userId: row.userId,
          confirmedAt: { gte: day },
          status: {
            in: [
              'review',
              'id_requested',
              'queued',
              'processing',
              'pending',
              'success',
            ],
          },
        },
        _sum: { amountKobo: true },
      });
      if (
        (used._sum.amountKobo ?? 0n) + row.amountKobo >
        (await this.dailyLimit(tx))
      )
        throw new ConflictException(
          'This would pass the buyer’s daily withdrawal limit. Retry tomorrow.',
        );
      const retryId = randomUUID(),
        holdId = randomUUID(),
        code = randomInt(0, 1000000).toString().padStart(6, '0');
      await this.ledger.holdInTransaction(tx, {
        walletId: row.walletId,
        holdId,
        amountKobo: row.totalKobo,
        idempotencyKey: `withdraw:hold:${retryId}`,
        reference: `withdraw:hold:${retryId}`,
      });
      const now = new Date();
      const created = await tx.withdrawal.create({
        data: {
          id: retryId,
          userId: row.userId,
          walletId: row.walletId,
          bankId: row.bankId,
          sessionId: row.sessionId,
          requestKey: randomUUID(),
          requestHash: hashPii(
            JSON.stringify(['retry', id]),
            'withdrawal-request',
          ),
          reference: 'wd_' + retryId.replaceAll('-', ''),
          amountKobo: row.amountKobo,
          feeKobo: row.feeKobo,
          levyKobo: row.levyKobo,
          totalKobo: row.totalKobo,
          passwordSnapshot: row.passwordSnapshot,
          codeHash: hashPii(retryId + ':' + code, 'withdrawal-code'),
          codeCiphertext: encryptPii(code, 'withdrawal-code'),
          expiresAt: now,
          status: 'queued',
          holdId,
          confirmedAt: now,
          reviewRequired: true,
          reviewReasons: row.reviewReasons,
          decidedById: actorId,
          decidedAt: now,
          decisionNoteCiphertext: encryptPii(note, 'withdrawal-decision'),
          retryOfId: id,
        },
      });
      await tx.auditLog.create({
        data: {
          actorId,
          action: 'withdrawal.retried',
          entityType: 'withdrawal',
          entityId: id,
          beforeCiphertext: encryptPii(
            JSON.stringify({ status: row.status }),
            'audit',
          ),
          afterCiphertext: encryptPii(
            JSON.stringify({ retryId, note }),
            'audit',
          ),
        },
      });
      return created;
    });
  }
  /** "Send now": try an approved payout straight away (e.g. after a top-up of our balance). */
  async sendNow(actorId: string, id: string) {
    await this.ledger.db.$transaction((tx) =>
      requireStaffPermission(tx, actorId, 'withdrawals.manage'),
    );
    const row = await this.ledger.db.withdrawal.findUniqueOrThrow({
      where: { id },
    });
    if (row.status !== 'queued')
      throw new ConflictException(
        'Only an approved payout waiting to be sent can be sent now.',
      );
    this.balanceCache = undefined;
    await this.process(id);
    return this.ledger.db.withdrawal.findUniqueOrThrow({ where: { id } });
  }
  /**
   * Settle the ₦50 stamp duty of a failed ₦10,000+ transfer (owner rule
   * 2026-12-04), once finance has checked Paystack. Returned: it goes to the
   * buyer. Kept: the buyer bears it. GiddyDeal never pays it.
   */
  async settleLevy(
    actorId: string,
    id: string,
    outcome: 'returned' | 'kept',
    note: string,
  ) {
    return this.ledger.db.$transaction(async (tx) => {
      await requireStaffPermission(tx, actorId, 'withdrawals.manage');
      const initial = await tx.withdrawal.findUniqueOrThrow({ where: { id } });
      await this.ledger.lockedBalances(tx, initial.walletId);
      await tx.$queryRaw`SELECT id FROM withdrawals WHERE id=${id}::uuid FOR UPDATE`;
      const row = await tx.withdrawal.findUniqueOrThrow({ where: { id } });
      if (row.levyStatus === outcome) return row;
      if (row.levyStatus !== 'waiting')
        throw new ConflictException(
          'There is no stamp duty waiting on this withdrawal.',
        );
      if (row.userId === actorId)
        throw new ForbiddenException('You can’t settle your own withdrawal.');
      const levy = row.levyKobo,
        key = `withdraw:levy-${outcome === 'returned' ? 'release' : 'kept'}:${id}`;
      if (row.levyHoldId) {
        await this.ledger.releaseInTransaction(tx, {
          walletId: row.walletId,
          holdId: row.levyHoldId,
          idempotencyKey: key + ':release',
          reference: key + ':release',
        });
        if (outcome === 'kept')
          await this.ledger.payoutInTransaction(tx, {
            walletId: row.walletId,
            amountKobo: levy,
            idempotencyKey: key,
            reference: key,
          });
      } else if (outcome === 'returned') {
        // A sent transfer the bank reversed: the ₦50 is still with the payout.
        if (!row.payoutId)
          throw new ConflictException('This withdrawal has no payout.');
        await this.ledger.reversePayoutInTransaction(tx, {
          walletId: row.walletId,
          amountKobo: levy,
          sourceTransactionId: row.payoutId,
          idempotencyKey: key,
          reference: key,
        });
      }
      const returned = row.returnedKobo ?? 0n,
        settled = row.settledFeeKobo ?? 0n;
      const updated = await tx.withdrawal.update({
        where: { id },
        data: {
          levyStatus: outcome,
          levyDecidedById: actorId,
          levyDecidedAt: new Date(),
          levyNoteCiphertext: encryptPii(note, 'withdrawal-decision'),
          ...(outcome === 'returned'
            ? { returnedKobo: returned + levy }
            : { settledFeeKobo: settled + levy }),
        },
      });
      await tx.auditLog.create({
        data: {
          actorId,
          action: 'withdrawal.levy_' + outcome,
          entityType: 'withdrawal',
          entityId: id,
          beforeCiphertext: encryptPii(
            JSON.stringify({ levyStatus: 'waiting' }),
            'audit',
          ),
          afterCiphertext: encryptPii(
            JSON.stringify({
              levyStatus: outcome,
              levyKobo: levy.toString(),
              note,
            }),
            'audit',
          ),
        },
      });
      await this.notify(
        tx,
        updated,
        outcome === 'returned' ? 'levy_returned' : 'levy_kept',
        outcome === 'returned' ? 0n : levy,
      );
      return updated;
    });
  }
}

/**
 * A failed transfer can be retried when Paystack kept none of its own fee and
 * the money is back, apart from a ₦50 stamp duty still being settled or kept.
 */
export function retryable(row: {
  totalKobo: bigint;
  levyKobo: bigint;
  returnedKobo: bigint | null;
  settledFeeKobo: bigint | null;
  levyStatus: string | null;
}) {
  const kept = row.levyStatus === 'kept' ? row.levyKobo : 0n,
    apart = row.levyStatus ? row.levyKobo : 0n;
  return (
    (row.settledFeeKobo ?? 0n) - kept === 0n &&
    (row.returnedKobo ?? 0n) + apart >= row.totalKobo
  );
}

/** The Lagos calendar day, for once-a-day alerts. */
function lagosDay(at: Date) {
  return new Date(at.getTime() + 3_600_000).toISOString().slice(0, 10);
}
