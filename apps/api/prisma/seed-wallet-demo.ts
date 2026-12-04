// Demo wallets for Finance › Wallets and ledger (owner mockup admin-wallet.png).
// Usage: pnpm --filter api db:seed:wallet-demo (DATABASE_URL must be local).
import { LedgerService } from '../src/ledger/ledger-service';
import { seedWalletDemo } from './wallet-demo-seed';

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (
    process.env.NODE_ENV === 'production' ||
    !['localhost', '127.0.0.1', 'postgres'].includes(url.hostname)
  )
    throw new Error('Wallet demo data is for local databases only.');
  const ledger = new LedgerService(url.href);
  try {
    const k = await seedWalletDemo(ledger);
    const b = await ledger.balances(k);
    const naira = (v: bigint) =>
      `₦${(Number(v) / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })}`;
    console.log(
      `Wallet demo ready. Kelechi Uba: available ${naira(b.availableKobo)}, held ${naira(b.heldKobo)}, total ${naira(b.availableKobo + b.heldKobo)}.`,
    );
  } finally {
    await ledger.close();
  }
}
main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Wallet seed failed.');
  process.exitCode = 1;
});
