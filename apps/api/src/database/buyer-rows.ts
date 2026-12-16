import type { Prisma, PrismaClient } from '../generated/prisma/client';
import {
  requestContext,
  runInRequestContext,
} from '../security/request-context';

// Row rules (2026-12-16): while a buyer's request is being answered, the
// database shows only that buyer's rows in these tables, so a query that
// forgets to ask "whose?" finds nothing instead of someone else's money.
// See docs/specs/buyer-row-rules.md.

/** Tables with the buyer_own_rows policy; each has a user_id. */
export const buyerRowTables = [
  'virtual_accounts',
  'wallets',
  'withdrawal_bank_changes',
  'withdrawal_banks',
  'withdrawals',
] as const;
export const buyerRowModels = [
  'VirtualAccount',
  'Wallet',
  'Withdrawal',
  'WithdrawalBank',
  'WithdrawalBankChange',
] as const;
/** Every schema field that leads to one of them (checked by a test). */
export const buyerRowRelations = [
  'bank',
  'changesFrom',
  'changesTo',
  'levyWithdrawal',
  'retriedAs',
  'retryOf',
  'source',
  'target',
  'virtualAccounts',
  'wallet',
  'withdrawal',
  'withdrawalBankChanges',
  'withdrawalBanks',
  'withdrawals',
  'withdrawalsDecided',
  'withdrawalsIdReceived',
  'withdrawalsIdRequested',
  'withdrawalsLevyDecided',
] as const;

const models = new Set<string>(buyerRowModels);
const relations = new Set<string>(buyerRowRelations);
const tableNames = new RegExp(`\\b(${buyerRowTables.join('|')})\\b`);

/** On unless the server is told otherwise, as a quick way back. */
export const buyerRowRulesOn = () => process.env.BUYER_ROW_RULES !== 'off';

const currentBuyer = () => requestContext()?.buyerId;

/** Names the buyer until the transaction ends; '' shows every row again. */
const showRowsOf = (tx: Prisma.TransactionClient, buyerId: string) =>
  tx.$queryRaw`SELECT set_config('auction_ng.buyer_id', ${buyerId}, true)`;

/**
 * For the few jobs a buyer's request does on other buyers' records, such as
 * giving outbid bidders their money back. Keep the work inside it small.
 */
export function acrossBuyers<T>(work: () => Promise<T>): Promise<T> {
  const context = requestContext();
  if (!context?.buyerId) return work();
  // Prisma only starts a query when it is awaited, so await it in here.
  return runInRequestContext(
    { ...context, buyerId: undefined },
    async () => await work(),
  );
}

/**
 * The same inside a transaction that already names the buyer. Run nothing else
 * in that transaction at the same time: it would see every row too.
 */
export async function acrossBuyersIn<T>(
  tx: Prisma.TransactionClient,
  work: () => Promise<T>,
): Promise<T> {
  const buyerId = currentBuyer();
  if (!buyerId) return work();
  await showRowsOf(tx, '');
  let result: T;
  try {
    result = await work();
  } catch (error) {
    // After a database error the transaction is over and this fails too.
    await showRowsOf(tx, buyerId).catch(() => undefined);
    throw error;
  }
  await showRowsOf(tx, buyerId);
  return result;
}

function mentionsBuyerRows(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(mentionsBuyerRows);
  if (
    typeof value !== 'object' ||
    value === null ||
    value instanceof Date ||
    ArrayBuffer.isView(value)
  )
    return false;
  return Object.entries(value).some(
    ([key, inner]) =>
      inner !== undefined && (relations.has(key) || mentionsBuyerRows(inner)),
  );
}

/** The SQL text of a raw query, whichever way it was written. */
function rawText(args: unknown): string {
  if (typeof args === 'string') return args;
  if (Array.isArray(args)) return rawText(args[0]);
  if (typeof args !== 'object' || args === null) return '';
  const strings: unknown = Reflect.get(args, 'strings');
  return Array.isArray(strings) ? strings.join('?') : '';
}

type Operation = {
  model?: string;
  operation: string;
  args: unknown;
  query: (args: never) => Promise<unknown>;
  __internalParams?: { transaction?: unknown };
};
type Run = (args: unknown, ...values: unknown[]) => Promise<unknown>;

/** Makes a client name the buyer on everything it does for that buyer. */
export function withBuyerRows<T extends PrismaClient<'query'>>(client: T): T {
  // Every transaction names the buyer first.
  const extended = client.$extends({
    query: {
      $allOperations(input: Operation) {
        const { model, operation, args, query } = input;
        const buyerId = currentBuyer();
        if (
          !buyerId ||
          // Inside a transaction the buyer is already named.
          input.__internalParams?.transaction ||
          !(model
            ? models.has(model) || mentionsBuyerRows(args)
            : tableNames.test(rawText(args)))
        )
          return query(args as never);
        // Alone, it needs a transaction of its own. That also keeps Prisma
        // from joining lookups by two buyers into one query.
        return extended.$transaction(async (tx) => {
          if (model) {
            const name = model.charAt(0).toLowerCase() + model.slice(1);
            const delegate = Reflect.get(tx, name) as Record<string, Run>;
            return delegate[operation]?.(args);
          }
          const raw = Reflect.get(tx, operation) as Run;
          return Array.isArray(args)
            ? raw.call(tx, args[0], ...(args.slice(1) as unknown[]))
            : raw.call(tx, args);
        });
      },
    },
  }) as unknown as T;
  const start = extended.$transaction.bind(extended) as (
    work: unknown,
    options?: unknown,
  ) => Promise<unknown>;
  const transaction = async (work: unknown, options?: unknown) => {
    const buyerId = currentBuyer();
    if (!buyerId) return start(work, options);
    if (typeof work !== 'function')
      throw new Error('A buyer request needs $transaction(async (tx) => …).');
    return start(async (tx: Prisma.TransactionClient) => {
      await showRowsOf(tx, buyerId);
      return (work as (tx: Prisma.TransactionClient) => Promise<unknown>)(tx);
    }, options);
  };
  Reflect.set(extended, '$transaction', transaction);
  return extended;
}
