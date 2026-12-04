import { ConflictException, NotFoundException } from '@nestjs/common';
import {
  walletFreezeInputSchema,
  walletFreezeResultSchema,
  type WalletFreezeResult,
} from '@auction-ng/shared';
import type { AuthIdentity } from '../auth/auth-service';
import type { StaffAdminService } from '../staff-admin/staff-admin-service';
import { LotSetupBase, parseInput, type Tx } from '../lot-setup/lot-setup-base';
import type { WithdrawalService } from '../withdrawals/withdrawal-service';
import { queueWalletFreezeEmail } from './wallet-freeze-email';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Freeze or unfreeze one buyer's wallet (Wallets and ledger part 2,
 * 2026-12-04; MONEY CHANGE). The freeze row is written under the wallet row
 * lock every ledger write takes, and the ledger service reads it under the
 * same lock, so a bid hold or withdrawal racing a freeze either commits
 * before it (and is then a normal existing hold) or is refused. Audited and
 * idempotent on the request key through the shared staff-change helper.
 */
export class WalletFreezeService extends LotSetupBase {
  constructor(
    staff: StaffAdminService,
    private readonly withdrawals: Pick<
      WithdrawalService,
      'stopForFreezeInTransaction'
    >,
  ) {
    super(staff);
  }

  private async lockWallet(tx: Tx, walletId: string) {
    if (!UUID.test(walletId))
      throw new NotFoundException('This wallet doesn’t exist.');
    const [wallet] = await tx.$queryRaw<{ id: string; user_id: string }[]>`
      SELECT id, user_id FROM wallets WHERE id = ${walletId}::uuid FOR UPDATE`;
    if (!wallet) throw new NotFoundException('This wallet doesn’t exist.');
    const active = await tx.walletFreeze.findFirst({
      where: { walletId, unfrozenAt: null },
    });
    return { userId: wallet.user_id, active };
  }

  async freeze(
    who: AuthIdentity,
    walletId: string,
    raw: unknown,
  ): Promise<WalletFreezeResult> {
    const input = parseInput(walletFreezeInputSchema, raw);
    // The wallet is part of the request: a key replayed on another wallet is
    // refused, not answered with this one's result.
    const request = { ...input, walletId };
    const result = await this.change(
      who,
      request,
      'wallet',
      'freeze',
      async (tx) => {
        const { userId, active } = await this.lockWallet(tx, walletId);
        if (active)
          throw new ConflictException(
            'This wallet is already frozen. Reload to see who froze it.',
          );
        const row = await tx.walletFreeze.create({
          data: {
            walletId,
            reason: input.reason,
            frozenById: who.user.id,
            freezeKey: input.idempotencyKey,
          },
        });
        const stopped = await this.withdrawals.stopForFreezeInTransaction(
          tx,
          walletId,
          row.id,
          who.user.id,
        );
        await queueWalletFreezeEmail(tx, {
          userId,
          frozen: true,
          key: row.id,
          stoppedWithdrawals: stopped,
        });
        const note =
          stopped.count === 0
            ? ''
            : ` ${stopped.count} withdrawal ${stopped.count === 1 ? 'request was' : 'requests were'} stopped and the money returned to the wallet.`;
        return {
          result: { id: row.id, message: `Wallet frozen.${note}` },
          before: { frozen: false },
          after: {
            frozen: true,
            walletId,
            reason: input.reason,
            stoppedWithdrawals: stopped.count,
            returnedKobo: String(stopped.returnedKobo),
          },
        };
      },
      { permission: 'wallets.freeze', auditAction: 'wallet.frozen' },
    );
    return walletFreezeResultSchema.parse(result);
  }

  async unfreeze(
    who: AuthIdentity,
    walletId: string,
    raw: unknown,
  ): Promise<WalletFreezeResult> {
    const input = parseInput(walletFreezeInputSchema, raw);
    // The wallet is part of the request: a key replayed on another wallet is
    // refused, not answered with this one's result.
    const request = { ...input, walletId };
    const result = await this.change(
      who,
      request,
      'wallet',
      'unfreeze',
      async (tx) => {
        const { userId, active } = await this.lockWallet(tx, walletId);
        if (!active)
          throw new ConflictException(
            'This wallet isn’t frozen. Reload to see its current state.',
          );
        await tx.walletFreeze.update({
          where: { id: active.id },
          data: {
            unfrozenById: who.user.id,
            unfrozenAt: new Date(),
            unfreezeReason: input.reason,
            unfreezeKey: input.idempotencyKey,
          },
        });
        await queueWalletFreezeEmail(tx, {
          userId,
          frozen: false,
          key: active.id,
        });
        return {
          result: { id: active.id, message: 'Wallet unfrozen.' },
          before: { frozen: true, reason: active.reason },
          after: { frozen: false, walletId, reason: input.reason },
        };
      },
      { permission: 'wallets.freeze', auditAction: 'wallet.unfrozen' },
    );
    return walletFreezeResultSchema.parse(result);
  }
}
