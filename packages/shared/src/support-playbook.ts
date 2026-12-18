// Support playbook (owner-approved 2026-12-17): one short guide per problem,
// for staff only. The Playbook page and the ticket check both read it. It is
// in the shared index too; the package has no side effects, so buyer pages
// never include it unless they import it.
// Figures come from the rules the code uses, so a guide can't quote an old one.
import { COLLECTION_POLICY } from './collection-policy';
import { DEFAULT_WITHDRAWAL_RULES } from './fees';
import { formatNaira } from './money';
import { PICKUP_FREE_WORKING_DAYS } from './pickup-storage-rules';
import { PURCHASE_RESERVATION_MS } from './purchase-schemas';
import { signInLockRules } from './sign-in-lock';
import { z } from 'zod';
import type { SupportCategory } from './support-tickets';

export const supportGuideIds = [
  'sign-in-locked',
  'no-email-code',
  'two-step',
  'top-up-missing',
  'card-problem',
  'top-ups-paused',
  'withdrawal-waiting',
  'withdrawal-returned',
  'payout-bank',
  'bid-refused',
  'held-money',
  'bidding-paused',
  'cancel-bid',
  'buy-now',
  'won-item',
  'pickup',
  'item-problem',
  'account-suspended',
  'app-problem',
  'suspicious-activity',
] as const;
export type SupportGuideId = (typeof supportGuideIds)[number];

export interface SupportGuide {
  id: SupportGuideId;
  category: SupportCategory;
  title: string;
  /** How buyers usually put it; also used by the search. */
  says: string;
  check: string[];
  fix: string[];
  /** When this is no longer support's to solve, and whose it is. */
  passOn: string;
  never: string[];
}

const minutes = (ms: number) => Math.round(ms / 60_000);
const lockSteps = signInLockRules.locksMs.map((ms) =>
  ms < 3_600_000
    ? `${minutes(ms)} minutes`
    : `${ms / 3_600_000} ${ms === 3_600_000 ? 'hour' : 'hours'}`,
);
const lockText = `${lockSteps.slice(0, -1).join(', then ')}, then ${lockSteps.at(-1)}`;

export const supportGuides: readonly SupportGuide[] = [
  {
    id: 'sign-in-locked',
    category: 'account',
    title: 'Sign-in is locked',
    says: 'It says too many attempts. My password is correct but I can’t get in.',
    check: [
      'The ticket check shows if sign-in is locked and until when.',
      `Every ${signInLockRules.maxFailures} wrong passwords in a row lock sign-in for ${lockText}.`,
    ],
    fix: [
      'Ask the buyer to wait until the time shown, or to use Forgot password on the sign-in page. A new password lifts the lock straight away.',
      'If they didn’t type those passwords, tell them to choose a new password and turn on two-step sign-in.',
    ],
    passOn:
      'If it keeps locking and the buyer says it isn’t them, pass it to an admin as suspicious activity.',
    never: ['Never ask for the password or the 6-digit code.'],
  },
  {
    id: 'no-email-code',
    category: 'account',
    title: 'The 6-digit code doesn’t arrive',
    says: 'I’m not getting the code. The code says expired or wrong.',
    check: [
      'The buyer is using the same email as on this ticket, spelled correctly.',
      'The ticket check says if our emails to them have bounced.',
    ],
    fix: [
      'Ask them to check spam and promotions, and to use only the newest code. A code works for 5 minutes.',
      'We send at most 3 codes to one inbox in 15 minutes. If they asked many times, they should wait 15 minutes and ask once.',
    ],
    passOn:
      'If emails have bounced, or no code arrives after the wait, pass it to an admin. They can look at Engineering, System health, Email.',
    never: ['Never read a code out for a buyer or ask them to send you one.'],
  },
  {
    id: 'two-step',
    category: 'account',
    title: 'Lost the phone used for two-step sign-in',
    says: 'I changed my phone and the authenticator code is gone.',
    check: ['Whether they saved their recovery codes when they turned it on.'],
    fix: [
      'Each recovery code works once in place of the authenticator code.',
      'After signing in, they can turn two-step sign-in off and on again with the new phone from their Account page.',
    ],
    passOn:
      'If they have no recovery codes, pass it to an admin. Support can’t turn it off, because that is exactly what a thief would ask for.',
    never: ['Never promise to remove two-step sign-in.'],
  },
  {
    id: 'top-up-missing',
    category: 'topup',
    title: 'Top-up not showing in the wallet',
    says: 'I sent money and my wallet hasn’t changed. My bank debited me.',
    check: [
      'The ticket check lists recent top-ups and any money Paystack received that we haven’t added.',
      'Ask for the amount, the time, and the bank’s receipt.',
    ],
    fix: [
      'If it shows as added, tell the buyer the time and amount, and ask them to refresh the wallet.',
      'If a payment was started but not confirmed, ask if the bank has sent it. Bank transfers can take a while.',
      'If Paystack has it and we don’t, set the priority to High and pass it on at once.',
    ],
    passOn:
      'Finance opens Finance, Reconciliation, checks the payment with Paystack and credits it once.',
    never: [
      'Never ask for card numbers or a PIN.',
      'Never tell the buyer to pay again while the first payment is being checked.',
    ],
  },
  {
    id: 'card-problem',
    category: 'topup',
    title: 'Card payment failed',
    says: 'My card was declined. The payment page didn’t load.',
    check: [
      'Whether the ticket check shows the payment as added or only started.',
    ],
    fix: [
      'If the bank declined it, suggest another card or a bank transfer.',
      'If their bank debited them but nothing was added, use the guide “Top-up not showing in the wallet”.',
    ],
    passOn:
      'If several buyers report it at the same time, tell an admin. It may be a Paystack problem.',
    never: ['Never take card details in chat, by phone or by email.'],
  },
  {
    id: 'top-ups-paused',
    category: 'topup',
    title: 'Top-ups or withdrawals are paused for everyone',
    says: 'The top-up or withdraw button isn’t working.',
    check: [
      'The ticket check says if an admin has paused new top-ups or withdrawals.',
    ],
    fix: [
      'Tell the buyer it is paused for everyone for now, and that their balance is safe.',
      'Payments and withdrawals that had already started still finish.',
    ],
    passOn:
      'Only an admin can pause or allow them again, in Settings, Wallet controls.',
    never: [
      'Never give a time when it will be back unless an admin gave you one.',
    ],
  },
  {
    id: 'withdrawal-waiting',
    category: 'withdrawal',
    title: 'Withdrawal hasn’t arrived',
    says: 'I withdrew money and it’s not in my bank.',
    check: [
      'The ticket check shows the stage: not confirmed, waiting for finance, waiting for ID, waiting to be sent, or sent to the bank.',
    ],
    fix: [
      'Not confirmed: the buyer still has to enter the code from their email.',
      'Waiting for ID: ask them to reply to our email with a clear photo of a government ID.',
      'Sent to the bank: the bank can take some time. The money can’t be lost; if the transfer fails, it goes back to the wallet.',
    ],
    passOn:
      'Waiting for finance or waiting to be sent: pass it to finance. They work from Finance, Refunds and payouts.',
    never: [
      'Never promise an exact time for the bank.',
      'Never ask for a BVN or a full account number in chat.',
      'Never say why finance is checking a withdrawal.',
    ],
  },
  {
    id: 'withdrawal-returned',
    category: 'withdrawal',
    title: 'Withdrawal failed or was rejected',
    says: 'My withdrawal failed. Where is my money?',
    check: [
      'The ticket check shows the withdrawal and the wallet’s available balance.',
    ],
    fix: [
      'Failed or returned transfers go back to the wallet. Ask the buyer to check the balance.',
      'They can try again after checking that the payout bank account is right and open.',
    ],
    passOn:
      'If the balance doesn’t show the money back, pass it to finance as High priority.',
    never: ['Never add money to a wallet or promise that you will.'],
  },
  {
    id: 'payout-bank',
    category: 'withdrawal',
    title: 'Adding or changing the payout bank account',
    says: 'It won’t accept my bank account.',
    check: [
      'The account must be in the buyer’s own name, the same name as on their BVN.',
      'The payout account can’t be changed while a withdrawal is in progress.',
    ],
    fix: [
      'Ask them to check the bank, the account number and the name, then try again from Wallet, Withdraw funds.',
      `The smallest withdrawal is ${formatNaira(DEFAULT_WITHDRAWAL_RULES.minimumKobo)}.`,
    ],
    passOn: 'If the details are right and it still fails, pass it to finance.',
    never: [
      'Never accept a friend’s or relative’s account.',
      'Never ask for a BVN in chat.',
    ],
  },
  {
    id: 'bid-refused',
    category: 'bidding',
    title: 'A bid is refused',
    says: 'It won’t let me bid. It says not enough money.',
    check: [
      'Email verified, account not suspended, and bidding not paused.',
      'Available balance: the bid, the service charge, the lot fee and VAT must all fit.',
      'The bid is higher than the current price.',
    ],
    fix: [
      'Explain that the total before confirming includes the fees, and that held money can’t be used for another bid.',
      'If the buyer cancelled a bid on this item before, they can’t bid on it again.',
    ],
    passOn:
      'If everything looks right and it is still refused, pass it to a manager with the item ID and the time.',
    never: ['Never place a bid for a buyer. Staff accounts can’t bid.'],
  },
  {
    id: 'held-money',
    category: 'bidding',
    title: 'Money is held in the wallet',
    says: 'Some of my money is missing. My balance is lower.',
    check: ['The wallet line beside the ticket shows how much is held.'],
    fix: [
      'Held money covers bids the buyer is leading, a Buy Now being paid, or a withdrawal in progress. It isn’t spent.',
      'It comes back as soon as they are outbid or the withdrawal is cancelled. If they win, it pays for the item.',
    ],
    passOn:
      'If money is held but they lead no bid and have no withdrawal, pass it to finance.',
    never: ['Never call held money a charge or a fee.'],
  },
  {
    id: 'bidding-paused',
    category: 'bidding',
    title: 'Bidding is paused',
    says: 'The timer stopped. The bid button is grey.',
    check: [
      'The ticket check says if bidding is paused for everyone. A single item can also be paused.',
    ],
    fix: [
      'Tell the buyer that bids are safe, their held money stays held, and each item keeps its remaining time.',
    ],
    passOn: 'Questions about when it resumes go to a manager or an admin.',
    never: ['Never say that a paused item has been won or lost.'],
  },
  {
    id: 'cancel-bid',
    category: 'bidding',
    title: 'Buyer wants to cancel a bid',
    says: 'I bid by mistake. Please remove my bid.',
    check: [
      'The item is still open. A bid can’t be cancelled after it closes.',
    ],
    fix: [
      'Ask them to request the cancellation from the item page. Asking is free.',
      'Explain the cost first: if approved, the service charge on the current price is taken, and they can’t bid on that item again.',
    ],
    passOn:
      'An admin decides each request before the item closes, so pass it on quickly.',
    never: ['Never promise that it will be approved.'],
  },
  {
    id: 'buy-now',
    category: 'bidding',
    title: 'Buy Now problem',
    says: 'I paid with Buy Now but didn’t get the item.',
    check: [
      `The item is held for up to ${minutes(PURCHASE_RESERVATION_MS)} minutes while they pay.`,
      'Invoices shows whether the purchase went through.',
    ],
    fix: [
      'If the payment arrived after that time, the money goes to the wallet and the item isn’t bought. Ask them to check the balance.',
      'If the item is still open, they can try again.',
    ],
    passOn:
      'If they were debited and there is no invoice and no wallet credit, use the top-up guide and pass it to finance.',
    never: ['Never promise to keep an item for a buyer.'],
  },
  {
    id: 'won-item',
    category: 'bidding',
    title: 'Buyer won an item',
    says: 'What happens now? Where is my invoice?',
    check: ['Find the invoice under Orders, Invoices.'],
    fix: [
      'The held money pays for the item by itself, so there is nothing else to pay.',
      'The invoice and the private pickup pass are in their account. You can send the invoice again with Resend.',
    ],
    passOn:
      'If an item closed, the buyer was leading, and no invoice shows after 10 minutes, tell an admin.',
    never: ['Never ask a winner to pay by transfer to any account.'],
  },
  {
    id: 'pickup',
    category: 'pickup',
    title: 'Collecting an item',
    says: 'Where do I collect? I lost my pass. Do I pay for storage?',
    check: ['The ticket check lists items waiting for pickup and where.'],
    fix: [
      'The pickup pass is in their account. They show the QR code at the location on the invoice.',
      `Where storage rules are switched on, collection is free for ${PICKUP_FREE_WORKING_DAYS} working days from when the item is ready. The amount due is shown in their account.`,
      'Remind them to inspect and test the item before leaving.',
    ],
    passOn:
      'For a missing item or a question about storage charges, pass it to the pickup team.',
    never: [
      'Never ask for a photo of the QR code.',
      'Never promise delivery. It isn’t available yet.',
    ],
  },
  {
    id: 'item-problem',
    category: 'condition',
    title: 'Item problem or refund request',
    says: 'The item is damaged. It’s not what was listed. I want a refund.',
    check: [
      'Open the invoice and compare the listing’s photos, condition and notes with what the buyer says.',
      'Ask for clear photos and when they collected it.',
    ],
    fix: [
      `Our rule: ${COLLECTION_POLICY.returns}`,
      'If the listing was wrong, use Open dispute on the invoice, then Request refund with the reason.',
    ],
    passOn:
      'Someone with refund approval decides. Approved refunds go to the buyer’s wallet.',
    never: ['Never promise a refund before it is approved.'],
  },
  {
    id: 'account-suspended',
    category: 'account',
    title: 'Account is suspended',
    says: 'I can sign in but I can’t bid or top up.',
    check: [
      'The ticket check says if the account is suspended and until when.',
    ],
    fix: [
      'Tell the buyer the account is under review, and that they can still sign in and see their records.',
      'Ask if there is anything they want the team to know, and add it as an internal note.',
    ],
    passOn: 'Only an admin can lift a suspension, from the buyer’s page.',
    never: [
      'Never say what raised the review.',
      'Never give a date unless one is shown.',
    ],
  },
  {
    id: 'app-problem',
    category: 'other',
    title: 'The app or website isn’t working',
    says: 'The app closes. The page is blank. It keeps saying reconnecting.',
    check: [
      'Ask for the phone model, the app version and what they tapped last.',
      'Ask if the website works on the same phone.',
    ],
    fix: [
      'Ask them to check their network, close the app fully and open it again, then update it from the store.',
      'They can use the website meanwhile. Bids and the wallet are the same.',
    ],
    passOn:
      'Pass the details to an admin. They can look in Engineering, Mobile logs or System logs.',
    never: ['Never ask them to install an app from a link in chat.'],
  },
  {
    id: 'suspicious-activity',
    category: 'account',
    title: 'Buyer thinks someone is in their account',
    says: 'I didn’t make this bid. Someone changed my details.',
    check: [
      'Which bid, payment or withdrawal they don’t recognise, and when they last signed in.',
    ],
    fix: [
      'Ask them to reset their password now. That signs out every device.',
      'Then ask them to turn on two-step sign-in and secure their email account.',
    ],
    passOn:
      'Set the priority to High and tell an admin at once. They can freeze the wallet while it is checked.',
    never: [
      'Never confirm account details to someone who can’t use the account’s own email.',
    ],
  },
];

const guides = new Map(supportGuides.map((g) => [g.id, g]));
export function supportGuide(id: SupportGuideId): SupportGuide {
  const guide = guides.get(id);
  if (!guide) throw new Error('Unknown support guide: ' + id);
  return guide;
}

const plain = (value: string) =>
  value
    .toLocaleLowerCase('en-NG')
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ');

/** Guides that contain every word typed, best matches (title) first. */
export function searchSupportGuides(query: string, category?: SupportCategory) {
  const words = plain(query).split(' ').filter(Boolean);
  return supportGuides
    .filter((g) => !category || g.category === category)
    .map((guide) => {
      const title = plain(guide.title);
      const all = plain(
        [
          guide.title,
          guide.says,
          ...guide.check,
          ...guide.fix,
          guide.passOn,
        ].join(' '),
      );
      return {
        guide,
        found: words.every((w) => all.includes(w)),
        // Title words count most; a title that starts with the first word
        // ("Withdrawal hasn't arrived") beats one that only mentions it.
        score:
          words.filter((w) => title.includes(w)).length * 2 +
          (words[0] && title.startsWith(words[0]) ? 1 : 0),
      };
    })
    .filter((r) => r.found)
    .sort((a, b) => b.score - a.score)
    .map((r) => r.guide);
}

// ── Ticket check (read-only) ──────────────────────────────────────────────
export const supportCheckTones = ['red', 'yellow', 'grey', 'green'] as const;
export const supportCheckFindingSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/),
    tone: z.enum(supportCheckTones),
    text: z.string().min(1).max(200),
    guide: z.enum(supportGuideIds).nullable(),
  })
  .strict();
export const supportTicketCheckSchema = z
  .object({
    checkedAt: z.iso.datetime(),
    findings: z.array(supportCheckFindingSchema).min(1).max(16),
  })
  .strict();
export type SupportCheckFinding = z.infer<typeof supportCheckFindingSchema>;
export type SupportTicketCheck = z.infer<typeof supportTicketCheckSchema>;

/** The text a staff note gets when staff add the check to a ticket. */
export function supportCheckNote(check: SupportTicketCheck) {
  return [
    'Ticket check (from our records):',
    ...check.findings.map((f) => '• ' + f.text),
  ].join('\n');
}
