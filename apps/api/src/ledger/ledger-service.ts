import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  classifyLedgerJournal,
  ledgerCommandSchema,
  ledgerDisplayAmount,
  walletBalanceSchema,
  walletHistoryInputSchema,
  walletHistorySchema,
  walletCursorSchema,
  databaseValues,
  fromLedgerKobo,
  type LedgerAmountInput,
  type LedgerHoldInput,
  type LedgerReleaseInput,
  type LedgerRefundInput,
  type LedgerCommand,
  type WalletHistoryInput,
} from '@auction-ng/shared';
import { createDatabase } from '../database/client';
import type { Prisma, LedgerTransaction } from '../generated/prisma/client';
import {
  InsufficientFundsError,
  LedgerConflictError,
  InvalidHoldError,
  InvalidRefundError,
  WalletNotFoundError,
  LedgerInvariantError,
  InvalidLedgerInputError,
  WalletFrozenError,
} from './ledger-errors';

type Tx = Prisma.TransactionClient;
type Operation = (typeof databaseValues.walletOperations)[number];
type Posting = {
  accountId: string;
  amountKobo: bigint;
  side: 'credit' | 'debit';
};
export type LedgerReceipt = {
  id: string;
  walletId: string;
  operation: Operation;
  amountKobo: bigint;
  availableDeltaKobo: bigint;
  heldDeltaKobo: bigint;
  holdId: string | null;
  sourceTransactionId: string | null;
  createdAt: Date;
};
const MAX = BigInt(Number.MAX_SAFE_INTEGER);
/**
 * What a frozen wallet may still post (Wallets and ledger part 2, 2026-12-04).
 * New holds (bids, pre-bids, withdrawal requests, fee reserves) and wallet
 * charges are refused. Money coming in, outbid releases, settling holds that
 * already exist and recording a transfer that already left the bank still
 * post. Storage paid from the wallet at collection is allowed pending the
 * owner's answer; existing holds settling is the same open question.
 * The ₦50 stamp duty set aside when a transfer that already left fails is
 * part of releasing that withdrawal's hold, not new spending, so it still
 * posts; refusing it would leave the failed transfer unsettled.
 */
export function frozenWalletAllows(command: {
  operation: Operation;
  reference: string;
}) {
  if (command.operation === 'hold')
    return command.reference.startsWith('withdraw:levy-hold:');
  // An admin's correction (Reconciliation, 2026-12-05) still posts: a wallet
  // is often frozen precisely because it was credited money that never came.
  if (command.operation === 'debit')
    return (
      command.reference.startsWith('storage:wallet:') ||
      command.reference.startsWith('correction:')
    );
  return true;
}
const SYSTEM = {
  topup: 'system:payments-clearing',
  sale: 'system:sales-settlement',
  payout: 'system:payout-clearing',
  corrections: 'system:corrections',
} as const;

export class LedgerService {
  readonly db: ReturnType<typeof createDatabase>;
  constructor(databaseUrl: string | undefined = process.env.DATABASE_URL) {
    this.db = createDatabase(databaseUrl);
  }
  async close() {
    await this.db.$disconnect();
  }
  async onModuleDestroy() {
    await this.close();
  }
  private async accounts(tx: Tx, walletId: string) {
    await tx.ledgerAccount.createMany({
      data: [
        { code: `wallet:${walletId}:available`, walletId, kind: 'available' },
        { code: `wallet:${walletId}:held`, walletId, kind: 'held' },
        ...Object.values(SYSTEM).map((code) => ({ code, kind: 'system' })),
      ],
      skipDuplicates: true,
    });
    const rows = await tx.ledgerAccount.findMany({
      where: { OR: [{ walletId }, { code: { in: Object.values(SYSTEM) } }] },
    });
    const account = (code: string) => {
      const row = rows.find((value) => value.code === code);
      if (!row || row.currency !== 'NGN')
        throw new LedgerInvariantError('Ledger account is unavailable.');
      return row.id;
    };
    return {
      available: account(`wallet:${walletId}:available`),
      held: account(`wallet:${walletId}:held`),
      topup: account(SYSTEM.topup),
      sale: account(SYSTEM.sale),
      payout: account(SYSTEM.payout),
      corrections: account(SYSTEM.corrections),
    };
  }
  // Recovery audits reuse the same invariant checks on their read-only transaction connection.
  async readBalances(
    tx: Tx | ReturnType<typeof createDatabase>,
    walletId: string,
  ) {
    const rows = await tx.$queryRaw<
      { available: bigint; held: bigint; reserved: bigint }[]
    >`SELECT COALESCE(SUM(CASE WHEN a.kind='available' THEN CASE WHEN e.side='credit' THEN e.amount_kobo ELSE -e.amount_kobo END ELSE 0 END),0)::bigint AS available, COALESCE(SUM(CASE WHEN a.kind='held' THEN CASE WHEN e.side='credit' THEN e.amount_kobo ELSE -e.amount_kobo END ELSE 0 END),0)::bigint AS held,(SELECT COALESCE(SUM(amount_kobo),0)::bigint FROM wallet_holds WHERE wallet_id=${walletId}::uuid AND status='active') AS reserved FROM ledger_accounts a LEFT JOIN ledger_entries e ON e.account_id=a.id WHERE a.wallet_id=${walletId}::uuid`;
    const row = rows[0];
    if (
      !row ||
      row.available < 0n ||
      row.held < 0n ||
      row.available + row.held > MAX ||
      row.held !== row.reserved
    )
      throw new LedgerInvariantError('Wallet balances do not reconcile.');
    return { availableKobo: row.available, heldKobo: row.held };
  }
  async balances(walletId: string) {
    if (!(await this.db.wallet.findUnique({ where: { id: walletId } })))
      throw new WalletNotFoundError('Wallet not found.');
    return this.readBalances(this.db, walletId);
  }
  async lockedBalances(tx: Tx, walletId: string) {
    const rows = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM wallets WHERE id=${walletId}::uuid FOR UPDATE`;
    if (rows.length !== 1) throw new WalletNotFoundError('Wallet not found.');
    return this.readBalances(tx, walletId);
  }
  private dto(
    wallet: { id: string; userId: string; currency: string },
    balance: { availableKobo: bigint; heldKobo: bigint },
  ) {
    return walletBalanceSchema.parse({
      id: wallet.id,
      userId: wallet.userId,
      currency: wallet.currency,
      availableKobo: fromLedgerKobo(balance.availableKobo),
      heldKobo: fromLedgerKobo(balance.heldKobo),
      totalKobo: fromLedgerKobo(balance.availableKobo + balance.heldKobo),
    });
  }
  async openWallet(userId: string) {
    if (!walletCursorSchema.shape.id.safeParse(userId).success)
      throw new InvalidLedgerInputError('Invalid user.');
    return this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${userId},510))`;
        const wallet = await tx.wallet.upsert({
          where: { userId },
          create: { userId },
          update: {},
        });
        await tx.$queryRaw`SELECT id FROM wallets WHERE id=${wallet.id}::uuid FOR UPDATE`;
        await this.accounts(tx, wallet.id);
        await tx.$executeRaw`INSERT INTO wallet_balances (wallet_id, available_kobo, held_kobo) VALUES (${wallet.id}::uuid, 0, 0) ON CONFLICT (wallet_id) DO NOTHING`;
        return this.dto(wallet, await this.readBalances(tx, wallet.id));
      },
      { maxWait: 60000, timeout: 15000 },
    );
  }
  async getWallet(userId: string) {
    const wallet = await this.db.wallet.findUnique({ where: { userId } });
    if (!wallet) throw new WalletNotFoundError('Open your wallet first.');
    return this.dto(wallet, await this.readBalances(this.db, wallet.id));
  }
  async receiptForKey(idempotencyKey: string) {
    const row = await this.db.ledgerTransaction.findUnique({
      where: { idempotencyKey },
    });
    return row ? this.receipt(row) : null;
  }
  private receipt(row: LedgerTransaction): LedgerReceipt {
    const {
      walletId,
      operation,
      amountKobo,
      availableDeltaKobo,
      heldDeltaKobo,
    } = row;
    if (
      walletId === null ||
      operation === null ||
      amountKobo === null ||
      availableDeltaKobo === null ||
      heldDeltaKobo === null
    )
      throw new LedgerInvariantError('Wallet journal metadata is missing.');
    const parsed =
      walletHistorySchema.shape.items.element.shape.operation.safeParse(
        operation,
      );
    if (!parsed.success)
      throw new LedgerInvariantError('Invalid wallet operation.');
    return {
      id: row.id,
      walletId,
      operation: parsed.data,
      amountKobo,
      availableDeltaKobo,
      heldDeltaKobo,
      holdId: row.holdId,
      sourceTransactionId: row.sourceTransactionId,
      createdAt: row.createdAt,
    };
  }
  topup(input: LedgerAmountInput, source: 'bank' | 'review' = 'review') {
    return this.execute(
      { ...input, operation: 'topup' },
      undefined,
      source === 'bank',
    );
  }
  async bankFunds(walletId: string, tx: Tx = this.db) {
    const sums = await tx.ledgerTransaction.aggregate({
      where: { walletId },
      _sum: { bankAvailableDeltaKobo: true, bankHeldDeltaKobo: true },
    });
    return {
      availableKobo: sums._sum.bankAvailableDeltaKobo ?? 0n,
      heldKobo: sums._sum.bankHeldDeltaKobo ?? 0n,
    };
  }
  payoutInTransaction(tx: Tx, input: LedgerAmountInput) {
    return this.execute({ ...input, operation: 'payout' }, tx);
  }
  refundInTransaction(tx: Tx, input: LedgerRefundInput) {
    return this.execute({ ...input, operation: 'refund' }, tx);
  }
  reversePayout(input: LedgerRefundInput) {
    return this.execute(
      { ...input, operation: 'refund' },
      undefined,
      false,
      true,
    );
  }
  reversePayoutInTransaction(tx: Tx, input: LedgerRefundInput) {
    return this.execute({ ...input, operation: 'refund' }, tx, false, true);
  }
  hold(input: LedgerHoldInput) {
    return this.execute({ ...input, operation: 'hold' });
  }
  holdInTransaction(tx: Tx, input: LedgerHoldInput) {
    return this.execute({ ...input, operation: 'hold' }, tx);
  }
  releaseHold(input: LedgerReleaseInput) {
    return this.execute({ ...input, operation: 'release' });
  }
  captureHold(input: LedgerHoldInput) {
    return this.execute({ ...input, operation: 'capture' });
  }
  async captureGroupInTransaction(
    tx: Tx,
    input: {
      walletId: string;
      holdIds: string[];
      amountKobo: bigint;
      idempotencyKey: string;
    },
  ) {
    const command = z
      .object({
        walletId: z.uuid(),
        holdIds: z.array(z.uuid()).min(1),
        amountKobo: z.bigint().positive().max(MAX),
        idempotencyKey: z.string().min(1).max(100),
      })
      .strict()
      .parse(input);
    const ids = [...new Set(command.holdIds)].sort();
    if (ids.length !== command.holdIds.length)
      throw new InvalidHoldError('Duplicate reservations.');
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify([command.walletId, ids, String(command.amountKobo)]),
      )
      .digest('hex');
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${command.idempotencyKey},513))`;
    const previous = await tx.idempotencyKey.findUnique({
      where: {
        scope_key: { scope: 'ledger-group', key: command.idempotencyKey },
      },
    });
    if (previous) {
      if (
        previous.requestHash !== requestHash ||
        previous.status !== 'completed'
      )
        throw new LedgerConflictError('Settlement retry conflicts.');
      await this.countReplay(tx);
      return;
    }
    await this.lockedBalances(tx, command.walletId);
    const holds = await tx.walletHold.findMany({
      where: { id: { in: ids }, walletId: command.walletId, status: 'active' },
      orderBy: { id: 'asc' },
    });
    if (holds.length !== ids.length)
      throw new InvalidHoldError('Settlement reservations need review.');
    if (holds.reduce((sum, h) => sum + h.amountKobo, 0n) < command.amountKobo)
      throw new InsufficientFundsError('Settlement funds are insufficient.');
    let remaining = command.amountKobo;
    const allocation = new Map<string, bigint>();
    // Allocate the group's bank source before card/review funds, independent of UUID order.
    for (const hold of holds) {
      const take =
        remaining < hold.bankAmountKobo ? remaining : hold.bankAmountKobo;
      allocation.set(hold.id, take);
      remaining -= take;
    }
    for (const hold of holds) {
      const allocated = allocation.get(hold.id) ?? 0n;
      const capacity = hold.amountKobo - allocated;
      const take = remaining < capacity ? remaining : capacity;
      allocation.set(hold.id, allocated + take);
      remaining -= take;
    }
    for (const hold of holds) {
      const key = `${command.idempotencyKey}:${hold.id}`;
      const base = {
        walletId: command.walletId,
        holdId: hold.id,
        idempotencyKey: key,
        reference: key,
      };
      const amountKobo = allocation.get(hold.id) ?? 0n;
      if (amountKobo > 0n) {
        await this.execute({ ...base, operation: 'capture', amountKobo }, tx);
      } else await this.execute({ ...base, operation: 'release' }, tx);
    }
    await tx.idempotencyKey.create({
      data: {
        scope: 'ledger-group',
        key: command.idempotencyKey,
        requestHash,
        status: 'completed',
      },
    });
  }
  releaseInTransaction(tx: Tx, input: LedgerReleaseInput) {
    return this.execute({ ...input, operation: 'release' }, tx);
  }
  async cancelBidInTransaction(
    tx: Tx,
    input: {
      walletId: string;
      holdIds: string[];
      feeKobo: bigint;
      key: string;
    },
  ) {
    await this.lockedBalances(tx, input.walletId);
    if (input.feeKobo > 0n) {
      const ids = [...input.holdIds];
      if (!ids.length) {
        const holdId = randomUUID();
        await this.holdInTransaction(tx, {
          walletId: input.walletId,
          holdId,
          amountKobo: input.feeKobo,
          idempotencyKey: input.key + ':reserve',
          reference: input.key + ':reserve',
        });
        ids.push(holdId);
      }
      await this.captureGroupInTransaction(tx, {
        walletId: input.walletId,
        holdIds: ids,
        amountKobo: input.feeKobo,
        idempotencyKey: input.key,
      });
    } else
      for (const holdId of input.holdIds)
        await this.releaseInTransaction(tx, {
          walletId: input.walletId,
          holdId,
          idempotencyKey: input.key + ':' + holdId,
          reference: input.key + ':' + holdId,
        });
  }
  async fundsForHoldsInTransaction(
    tx: Tx,
    walletId: string,
    holdIds: string[],
  ) {
    const ids = z.array(z.uuid()).parse(holdIds);
    if (new Set(ids).size !== ids.length)
      throw new InvalidHoldError('Duplicate reservations.');
    const balance = await this.lockedBalances(tx, walletId);
    const holds = await tx.walletHold.findMany({
      where: { id: { in: ids }, walletId, status: 'active' },
    });
    if (holds.length !== ids.length)
      throw new InvalidHoldError('Payment reservations need review.');
    return (
      balance.availableKobo +
      holds.reduce((sum, hold) => sum + hold.amountKobo, 0n)
    );
  }
  debitInTransaction(tx: Tx, input: LedgerAmountInput) {
    return this.execute({ ...input, operation: 'debit' }, tx);
  }
  async storageReceiptInTransaction(
    tx: Tx,
    input: {
      idempotencyKey: string;
      reference: string;
      amountKobo: number;
      suspense: boolean;
    },
  ) {
    const v = z
      .object({
        idempotencyKey: z.string().min(1).max(160),
        reference: z.string().startsWith('auction-storage-').max(160),
        amountKobo: z.number().int().positive().safe(),
        suspense: z.boolean(),
      })
      .strict()
      .parse(input);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${v.idempotencyKey},511))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${v.reference},512))`;
    const sourceCode = 'system:payments-clearing';
    const targetCode = v.suspense
      ? 'system:storage-suspense'
      : 'system:storage-settlement';
    const previous = await tx.ledgerTransaction.findFirst({
      where: {
        OR: [{ idempotencyKey: v.idempotencyKey }, { reference: v.reference }],
      },
      include: { entries: { include: { account: true } } },
    });
    if (previous) {
      if (
        previous.idempotencyKey !== v.idempotencyKey ||
        previous.reference !== v.reference ||
        previous.type !== 'storage_receipt' ||
        previous.entries.length !== 2 ||
        !previous.entries.some(
          (e) =>
            e.side === 'debit' &&
            e.account.code === sourceCode &&
            e.amountKobo === BigInt(v.amountKobo),
        ) ||
        !previous.entries.some(
          (e) =>
            e.side === 'credit' &&
            e.account.code === targetCode &&
            e.amountKobo === BigInt(v.amountKobo),
        )
      )
        throw new LedgerConflictError(
          'Storage receipt reference is already used for different terms.',
        );
      await this.countReplay(tx);
      return previous.id;
    }
    await tx.ledgerAccount.createMany({
      data: [
        { code: sourceCode, kind: 'system' },
        { code: targetCode, kind: 'system' },
      ],
      skipDuplicates: true,
    });
    const accounts = await tx.ledgerAccount.findMany({
      where: { code: { in: [sourceCode, targetCode] } },
    });
    const source = accounts.find((a) => a.code === sourceCode),
      target = accounts.find((a) => a.code === targetCode);
    if (!source || !target)
      throw new LedgerInvariantError(
        'Storage receipt accounts are unavailable.',
      );
    // Direct receipts use balanced system accounts. They never create or fund a buyer wallet.
    const journal = await tx.ledgerTransaction.create({
      data: {
        idempotencyKey: v.idempotencyKey,
        reference: v.reference,
        type: 'storage_receipt',
      },
    });
    await tx.ledgerEntry.createMany({
      data: [
        {
          transactionId: journal.id,
          accountId: source.id,
          amountKobo: BigInt(v.amountKobo),
          side: 'debit',
          idempotencyKey: v.idempotencyKey + ':0',
        },
        {
          transactionId: journal.id,
          accountId: target.id,
          amountKobo: BigInt(v.amountKobo),
          side: 'credit',
          idempotencyKey: v.idempotencyKey + ':1',
        },
      ],
    });
    await this.recordJournal(tx, journal, BigInt(v.amountKobo), null);
    return journal.id;
  }
  debit(input: LedgerAmountInput) {
    return this.execute({ ...input, operation: 'debit' });
  }
  refund(input: LedgerRefundInput) {
    return this.execute({ ...input, operation: 'refund' });
  }
  payout(input: LedgerAmountInput) {
    return this.execute({ ...input, operation: 'payout' });
  }
  /**
   * A correction to one buyer's wallet (Reconciliation, 2026-12-05): a credit
   * (amount > 0) or a debit (amount < 0) against system:corrections, posted at
   * most once per key. A credit is review money, never automatically
   * withdrawable; a debit needs the available balance, like any charge.
   */
  correctionInTransaction(
    tx: Tx,
    input: {
      idempotencyKey: string;
      correctionId: string;
      walletId: string;
      amountKobo: bigint;
    },
  ) {
    if (input.amountKobo === 0n)
      throw new InvalidLedgerInputError('A correction needs an amount.');
    return this.execute(
      {
        walletId: input.walletId,
        idempotencyKey: input.idempotencyKey,
        reference: 'correction:' + input.correctionId,
        amountKobo:
          input.amountKobo < 0n ? -input.amountKobo : input.amountKobo,
        operation: input.amountKobo > 0n ? 'topup' : 'debit',
      },
      tx,
      false,
      false,
      true,
    );
  }

  /**
   * The journal's read row (entry number, type, maker, balances after) and
   * the wallet's cached balance, in the journal's own transaction, so the
   * Wallets and ledger screens never sum the ledger at request time.
   */
  private async recordJournal(
    tx: Tx,
    row: Pick<
      LedgerTransaction,
      'id' | 'walletId' | 'createdAt' | 'operation' | 'reference' | 'type'
    >,
    displayKobo: bigint,
    after: { availableKobo: bigint; heldKobo: bigint } | null,
  ) {
    const { kind, maker, subjectId } = classifyLedgerJournal(row);
    await tx.$executeRaw`INSERT INTO ledger_journals (transaction_id, wallet_id, created_at, kind, made_by, subject_id, amount_kobo, available_after_kobo, held_after_kobo) VALUES (${row.id}::uuid, ${row.walletId}::uuid, ${row.createdAt}, ${kind}, ${maker}, ${subjectId}::uuid, ${displayKobo}, ${after?.availableKobo ?? null}, ${after?.heldKobo ?? null})`;
    if (row.walletId && after)
      await tx.$executeRaw`INSERT INTO wallet_balances (wallet_id, available_kobo, held_kobo, updated_at) VALUES (${row.walletId}::uuid, ${after.availableKobo}, ${after.heldKobo}, now()) ON CONFLICT (wallet_id) DO UPDATE SET available_kobo = EXCLUDED.available_kobo, held_kobo = EXCLUDED.held_kobo, updated_at = EXCLUDED.updated_at`;
  }
  /** A retried request answered from its first result. */
  private async countReplay(tx: Tx) {
    await tx.$executeRaw`INSERT INTO ledger_replays DEFAULT VALUES`;
  }

  private async execute(
    input: LedgerCommand,
    transaction?: Tx,
    bankTopup = false,
    payoutReversal = false,
    correction = false,
  ): Promise<LedgerReceipt> {
    const parsed = ledgerCommandSchema.safeParse(input);
    if (!parsed.success)
      throw new InvalidLedgerInputError('Invalid ledger command.');
    const command = parsed.data;
    if (
      correction !==
      (command.reference.startsWith('correction:') &&
        (command.operation === 'topup' || command.operation === 'debit'))
    )
      throw new InvalidLedgerInputError('Invalid correction.');
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify(
          {
            ...command,
            ...(payoutReversal ? { payoutReversal: true } : {}),
            ...(correction ? { correction: true } : {}),
          },
          (_key, value: unknown) =>
            typeof value === 'bigint' ? value.toString() : value,
        ),
      )
      .digest('hex');
    try {
      const run = async (tx: Tx) => {
        // Every writer uses the same lock order: request key, reference, wallet.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${command.idempotencyKey},511))`;
        const previous = await tx.ledgerTransaction.findUnique({
          where: { idempotencyKey: command.idempotencyKey },
        });
        if (previous) {
          if (previous.requestHash !== requestHash)
            throw new LedgerConflictError(
              'The idempotency key has already been used for another request.',
            );
          await this.countReplay(tx);
          return this.receipt(previous);
        }
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${command.reference},512))`;
        if (
          await tx.ledgerTransaction.findUnique({
            where: { reference: command.reference },
          })
        )
          throw new LedgerConflictError(
            'The reference has already been recorded.',
          );
        const locked = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM wallets WHERE id=${command.walletId}::uuid FOR UPDATE`;
        if (locked.length !== 1)
          throw new WalletNotFoundError('Wallet not found.');
        // Read under the wallet lock the freeze endpoint also takes, so a
        // freeze and a new hold on one wallet can never both commit unseen.
        if (
          !frozenWalletAllows(command) &&
          (await tx.walletFreeze.findFirst({
            where: { walletId: command.walletId, unfrozenAt: null },
            select: { id: true },
          }))
        )
          throw new WalletFrozenError('The wallet is frozen.');
        const account = await this.accounts(tx, command.walletId);
        const before = await this.readBalances(tx, command.walletId);
        const bank = await this.bankFunds(command.walletId, tx);
        const bankFirst = (value: bigint) =>
          value < bank.availableKobo ? value : bank.availableKobo;
        let bankAvailableDeltaKobo = 0n,
          bankHeldDeltaKobo = 0n;
        const postings: Posting[] = [];
        const move = (from: string, to: string, amountKobo: bigint) => {
          if (amountKobo === 0n) return;
          postings.push(
            { accountId: from, amountKobo, side: 'debit' },
            { accountId: to, amountKobo, side: 'credit' },
          );
        };
        const requireAvailable = (amount: bigint) => {
          if (before.availableKobo < amount)
            throw new InsufficientFundsError(
              'Available wallet balance is too low.',
            );
        };
        let amountKobo = 'amountKobo' in command ? command.amountKobo : 0n;
        let availableDeltaKobo = 0n;
        let heldDeltaKobo = 0n;
        if (command.operation === 'hold') {
          const hold = await tx.walletHold.findUnique({
            where: { id: command.holdId },
          });
          if (
            hold &&
            (hold.walletId !== command.walletId ||
              hold.status !== 'active' ||
              hold.amountKobo >= command.amountKobo)
          )
            throw new InvalidHoldError('The reservation cannot be raised.');
          amountKobo = command.amountKobo - (hold?.amountKobo ?? 0n);
          const bankAmount = bankFirst(amountKobo);
          bankAvailableDeltaKobo = -bankAmount;
          bankHeldDeltaKobo = bankAmount;
          requireAvailable(amountKobo);
          if (hold)
            await tx.walletHold.update({
              where: { id: hold.id },
              data: {
                amountKobo: command.amountKobo,
                bankAmountKobo: hold.bankAmountKobo + bankAmount,
              },
            });
          else
            await tx.walletHold.create({
              data: {
                id: command.holdId,
                walletId: command.walletId,
                amountKobo: command.amountKobo,
                bankAmountKobo: bankAmount,
              },
            });
          move(account.available, account.held, amountKobo);
          availableDeltaKobo = -amountKobo;
          heldDeltaKobo = amountKobo;
        } else if (
          command.operation === 'release' ||
          command.operation === 'capture'
        ) {
          const hold = await tx.walletHold.findUnique({
            where: { id: command.holdId },
          });
          if (
            !hold ||
            hold.walletId !== command.walletId ||
            hold.status !== 'active'
          )
            throw new InvalidHoldError(
              'The reservation is not active for this wallet.',
            );
          if (
            command.operation === 'capture' &&
            command.amountKobo > hold.amountKobo
          )
            throw new InvalidHoldError('The charge exceeds the reservation.');
          await tx.walletHold.update({
            where: { id: hold.id },
            data: {
              status: command.operation === 'capture' ? 'captured' : 'released',
            },
          });
          heldDeltaKobo = -hold.amountKobo;
          bankHeldDeltaKobo = -hold.bankAmountKobo;
          if (command.operation === 'release') {
            amountKobo = hold.amountKobo;
            availableDeltaKobo = amountKobo;
            bankAvailableDeltaKobo = hold.bankAmountKobo;
            move(account.held, account.available, amountKobo);
          } else {
            availableDeltaKobo = hold.amountKobo - command.amountKobo;
            bankAvailableDeltaKobo =
              hold.bankAmountKobo > command.amountKobo
                ? hold.bankAmountKobo - command.amountKobo
                : 0n;
            move(account.held, account.sale, command.amountKobo);
            move(account.held, account.available, availableDeltaKobo);
          }
        } else if (command.operation === 'refund') {
          const source = await tx.ledgerTransaction.findUnique({
            where: { id: command.sourceTransactionId },
          });
          if (
            !source ||
            source.walletId !== command.walletId ||
            !(payoutReversal ? ['payout'] : ['debit', 'capture']).includes(
              source.operation ?? '',
            ) ||
            source.amountKobo === null
          )
            throw new InvalidRefundError(
              'Refund must reference an original wallet charge.',
            );
          const refunded = await tx.ledgerTransaction.aggregate({
            where: {
              walletId: command.walletId,
              sourceTransactionId: source.id,
              operation: 'refund',
            },
            _sum: { amountKobo: true, bankAvailableDeltaKobo: true },
          });
          if (
            (refunded._sum.amountKobo ?? 0n) + command.amountKobo >
            source.amountKobo
          )
            throw new InvalidRefundError(
              'Refund exceeds the unrefunded charge.',
            );
          availableDeltaKobo = command.amountKobo;
          const sourceBank =
            -source.bankAvailableDeltaKobo - source.bankHeldDeltaKobo;
          const remainingBank =
            sourceBank - (refunded._sum.bankAvailableDeltaKobo ?? 0n);
          bankAvailableDeltaKobo =
            command.amountKobo < remainingBank
              ? command.amountKobo
              : remainingBank;
          move(
            source.operation === 'payout' ? account.payout : account.sale,
            account.available,
            command.amountKobo,
          );
        } else if (command.operation === 'topup') {
          availableDeltaKobo = command.amountKobo;
          bankAvailableDeltaKobo = bankTopup ? command.amountKobo : 0n;
          move(
            correction ? account.corrections : account.topup,
            account.available,
            command.amountKobo,
          );
        } else {
          requireAvailable(command.amountKobo);
          availableDeltaKobo = -command.amountKobo;
          bankAvailableDeltaKobo = -bankFirst(command.amountKobo);
          move(
            account.available,
            correction
              ? account.corrections
              : command.operation === 'payout'
                ? account.payout
                : account.sale,
            command.amountKobo,
          );
        }
        const row = await tx.ledgerTransaction.create({
          data: {
            id: randomUUID(),
            idempotencyKey: command.idempotencyKey,
            reference: command.reference,
            type: command.operation === 'capture' ? 'debit' : command.operation,
            operation: command.operation,
            walletId: command.walletId,
            amountKobo,
            availableDeltaKobo,
            heldDeltaKobo,
            bankAvailableDeltaKobo,
            bankHeldDeltaKobo,
            requestHash,
            holdId: 'holdId' in command ? command.holdId : null,
            sourceTransactionId:
              'sourceTransactionId' in command
                ? command.sourceTransactionId
                : null,
          },
        });
        await tx.ledgerEntry.createMany({
          data: postings.map((posting, index) => ({
            ...posting,
            transactionId: row.id,
            idempotencyKey: `${command.idempotencyKey}:${index}`,
          })),
        });
        const after = await this.readBalances(tx, command.walletId);
        const bankAfter = await this.bankFunds(command.walletId, tx);
        if (
          bankAfter.availableKobo < 0n ||
          bankAfter.heldKobo < 0n ||
          bankAfter.availableKobo > after.availableKobo ||
          bankAfter.heldKobo > after.heldKobo
        )
          throw new LedgerInvariantError(
            'Funding source balances are inconsistent.',
          );
        if (
          after.availableKobo !== before.availableKobo + availableDeltaKobo ||
          after.heldKobo !== before.heldKobo + heldDeltaKobo
        )
          throw new LedgerInvariantError(
            'Journal deltas do not match wallet balances.',
          );
        await this.recordJournal(
          tx,
          row,
          ledgerDisplayAmount({
            operation: command.operation,
            amountKobo,
            availableDeltaKobo,
          }),
          after,
        );
        return this.receipt(row);
      };
      return transaction
        ? await run(transaction)
        : await this.db.$transaction(run, { maxWait: 60000, timeout: 15000 });
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P2002'
      )
        throw new LedgerConflictError(
          'The request conflicts with an existing ledger record.',
        );
      throw error;
    }
  }
  async history(userId: string, input: WalletHistoryInput) {
    const parsed = walletHistoryInputSchema.safeParse(input);
    if (!parsed.success)
      throw new InvalidLedgerInputError('Invalid history query.');
    const { limit, cursor } = parsed.data;
    let boundary: { id: string; createdAt: string } | undefined;
    if (cursor) {
      try {
        boundary = walletCursorSchema.parse(
          JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')),
        );
      } catch {
        throw new InvalidLedgerInputError('Invalid history cursor.');
      }
    }
    const wallet = await this.db.wallet.findUnique({ where: { userId } });
    if (!wallet) throw new WalletNotFoundError('Open your wallet first.');
    const rows = await this.db.ledgerTransaction.findMany({
      where: {
        walletId: wallet.id,
        ...(boundary
          ? {
              OR: [
                { createdAt: { lt: new Date(boundary.createdAt) } },
                {
                  createdAt: new Date(boundary.createdAt),
                  id: { lt: boundary.id },
                },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const visible = rows.slice(0, limit);
    const last = visible.at(-1);
    const delta = (value: bigint) => {
      if (value < -MAX || value > MAX)
        throw new LedgerInvariantError('Unsafe ledger delta.');
      return Number(value);
    };
    return walletHistorySchema.parse({
      items: visible.map((row) => {
        const receipt = this.receipt(row);
        return {
          id: receipt.id,
          operation: receipt.operation,
          purpose: row.reference?.startsWith('bid-cancel:')
            ? 'bid_cancellation'
            : undefined,
          amountKobo: fromLedgerKobo(receipt.amountKobo),
          availableDeltaKobo: delta(receipt.availableDeltaKobo),
          heldDeltaKobo: delta(receipt.heldDeltaKobo),
          holdId: receipt.holdId,
          sourceTransactionId: receipt.sourceTransactionId,
          createdAt: receipt.createdAt.toISOString(),
        };
      }),
      nextCursor:
        rows.length > limit && last
          ? Buffer.from(
              JSON.stringify({
                id: last.id,
                createdAt: last.createdAt.toISOString(),
              }),
            ).toString('base64url')
          : null,
    });
  }
}
