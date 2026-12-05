import {
  formatNaira,
  fromLedgerKobo,
  reconciliationSourceLabels,
  type ReconciliationKind,
  type ReconciliationSource,
} from '@auction-ng/shared';
import { exceptionFix } from './match';

// What each problem means and how to fix it, in plain words (owner mockup
// admin-recon.png, 2026-12-05). Pure, so every sentence is table-tested.

const naira = (kobo: bigint) => formatNaira(fromLedgerKobo(kobo));
const signed = (kobo: bigint) =>
  (kobo < 0n ? '−' : '+') + naira(kobo < 0n ? -kobo : kobo);

export type AdviceInput = {
  kind: ReconciliationKind;
  direction: 'in' | 'out';
  source: ReconciliationSource;
  paystackKobo: bigint | null;
  oursKobo: bigint | null;
  ledgerKobo: bigint | null;
  userId: string | null;
  buyer: string | null;
};

export function exceptionAdvice(e: AdviceInput) {
  const who = e.buyer ?? 'the buyer';
  const whose = e.buyer ? `${e.buyer}’s` : 'the buyer’s';
  const what = reconciliationSourceLabels[e.source].toLowerCase();
  const fix = exceptionFix(e);
  const p = e.paystackKobo === null ? null : naira(e.paystackKobo);
  const o = e.oursKobo === null ? null : naira(e.oursKobo);
  switch (e.kind) {
    case 'missing_ours':
      return e.direction === 'in'
        ? {
            description: `Paystack received ${p ?? 'a payment'} for a ${what} from ${who}, but the wallet wasn’t credited.`,
            suggestedFix: `Paystack confirms the money arrived. Credit ${whose} wallet once, using this reference, so it can never be credited twice.`,
          }
        : {
            description: `Paystack sent a transfer of ${p ?? 'money'} that has no withdrawal here.`,
            suggestedFix:
              'Find out who started this transfer in Paystack, then explain and close it.',
          };
    case 'missing_paystack':
      return {
        description:
          e.direction === 'in'
            ? `${whose[0]?.toUpperCase()}${whose.slice(1)} wallet was credited ${o ?? 'money'} for a ${what}, but Paystack has no such money.`
            : `A withdrawal of ${o ?? 'money'} is recorded as sent, but Paystack has no such transfer.`,
        suggestedFix:
          fix.action === 'correct' && fix.fixKobo !== null
            ? `Don’t pay anything. An admin posts a correction of ${signed(fix.fixKobo)} to ${whose} wallet and opens a ticket to find out why it was credited.`
            : 'Check it in Paystack, then explain and close it. Nothing moves by itself.',
      };
    case 'amount':
      return {
        description: `Paystack received ${p ?? '—'}; the ledger recorded ${o ?? '—'} for the same reference.`,
        suggestedFix:
          fix.action === 'correct' && fix.fixKobo !== null
            ? `Post a correction of ${signed(fix.fixKobo)} to ${whose} wallet (an admin approves it) and open a ticket to find the cause.`
            : 'The amounts agree on what reached the wallet. Check the fee in Paystack, then explain and close it.',
      };
    case 'no_wallet':
      return {
        description: `Paystack received ${p ?? 'a payment'} into a top-up account that no longer belongs to an active wallet.`,
        suggestedFix:
          'Nobody can be credited. Refund the money to the sender’s bank through Paystack and note why.',
      };
    case 'duplicate':
      return {
        description: `This Paystack payment of ${p ?? o ?? 'money'} was credited to ${whose} wallet more than once.`,
        suggestedFix:
          fix.action === 'correct' && fix.fixKobo !== null
            ? `Reverse the extra credit with a correction of ${signed(fix.fixKobo)} (an admin approves it).`
            : 'Check both credits, then explain and close it.',
      };
    case 'payout':
      return {
        description: `Paystack and our records disagree about a withdrawal of ${p ?? o ?? 'money'} for ${who}.`,
        suggestedFix:
          'Sync the status from Paystack. It posts the matching ledger entry; if the transfer failed, the money goes back to the wallet.',
      };
    default:
      return {
        description: `Something about this ${what} doesn’t match Paystack.`,
        suggestedFix:
          'Check it in Paystack. If it was still in progress, run the check again; otherwise explain and close it.',
      };
  }
}

/** Where to look the record up in the Paystack dashboard. */
export const paystackUrl = (direction: 'in' | 'out', reference: string) =>
  `https://dashboard.paystack.com/#/search?model=${direction === 'in' ? 'transactions' : 'transfers'}&query=${encodeURIComponent(reference)}`;
