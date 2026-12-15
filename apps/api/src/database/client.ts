import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';

// The API holds four pools. PostgreSQL allows 100 connections and a deploy
// briefly runs two APIs, so 4 x 10 x 2 leaves room for backups and tools.
// Five was too few: opening the staff portal sends about thirty reads at once
// (owner report 2026-12-15).
export const DATABASE_POOL_SIZE = 10;
const WAIT_FOR_CONNECTION_MS = 10_000;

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
  return client;
}
