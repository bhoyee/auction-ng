import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import { withAuditOrigin } from '../security/request-context';
import { withBuyerRows } from './buyer-rows';

// The API holds four pools. PostgreSQL allows 100 connections and a deploy
// briefly runs two APIs, so 4 x 10 x 2 leaves room for backups and tools.
// Five was too few: opening the staff portal sends about thirty reads at once
// (owner report 2026-12-15).
export const DATABASE_POOL_SIZE = 10;
const WAIT_FOR_CONNECTION_MS = 10_000;

// An extended Prisma client has no $on, so the original is kept beside it.
const queryEvents = new WeakMap<object, PrismaClient<'query'>>();

export function createDatabase(
  connectionString: string | undefined,
  onQuery?: (query: string) => void,
) {
  if (!connectionString) throw new Error('DATABASE_URL is required.');
  const client = new PrismaClient({
    log: [{ level: 'query', emit: 'event' }],
    adapter: new PrismaPg({
      connectionString,
      max: DATABASE_POOL_SIZE,
      connectionTimeoutMillis: WAIT_FOR_CONNECTION_MS,
    }),
    // Prisma gives up after two seconds by default, which failed staff pages
    // while a connection was about to come free.
    transactionOptions: { maxWait: WAIT_FOR_CONNECTION_MS },
  });
  if (onQuery) client.$on('query', (event) => onQuery(event.query));
  // Every audited action records where it came from without each of the many
  // writers having to pass it along. Nothing else is changed.
  const audited = client.$extends({
    query: {
      auditLog: {
        create: ({ args, query }) =>
          query({ ...args, data: withAuditOrigin(args.data) }),
        createMany: ({ args, query }) =>
          query({
            ...args,
            data: Array.isArray(args.data)
              ? args.data.map(withAuditOrigin)
              : withAuditOrigin(args.data),
          }),
      },
    },
  }) as unknown as PrismaClient<'query'>;
  const extended = withBuyerRows(audited);
  queryEvents.set(extended, client);
  return extended;
}

/** Hears every query of a client from createDatabase, to count them. */
export function listenToQueries(
  database: PrismaClient<'query'>,
  listener: (query: string) => void,
) {
  const source = queryEvents.get(database);
  if (!source) throw new Error('Use a client made by createDatabase.');
  source.$on('query', (event) => listener(event.query));
}
