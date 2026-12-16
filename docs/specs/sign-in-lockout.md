# Account lockout

Owner-approved 2026-12-16, for buyers and staff. Rules live in `signInLockRules` (`packages/shared/src/sign-in-lock.ts`). The staff side is described in [staff sign-in security](staff-sign-in-security.md).

## Steps

| Wrong tries in a row      | Sign-in locked for |
| ------------------------- | ------------------ |
| 5                         | 15 minutes         |
| 5 more                    | 1 hour             |
| 5 more, and every 5 after | 4 hours            |

- A finished sign-in, a password reset, or 24 hours without a wrong try starts over from the first step. Admins can also unlock staff.
- Four hours is the longest lock on purpose: anyone who knows an email can cause one.
- Tries made during a lock don't count, don't extend it and send no email.

## Buyers

- **What is locked:** new sign-ins only. Signed-in phones and computers keep working, so a buyer can still bid.
- **The buyer's own devices:** a device the buyer finished signing in on in the last 90 days has its own count. A stranger's wrong tries never lock it.
- **Same answer for every email:** counts are kept by hashed email, not by account. An unknown email locks like a real one, with the same "Too many attempts" answer, even when the password is right.
- **Way out:** "Reset your password" lifts every lock on the account.
- **Email:** each lock sends `buyer-security-v1` to the buyer, with the length, the end time and the reset link, and writes `buyer.locked` to the audit log with a masked address.
- **Simultaneous tries** wait for one another on the email's lock, so each counts once and none gets past a lock set by an earlier one.
- **Storage:** `buyer_sign_in_guards`. Rows older than 24 hours no longer count and are removed a few at a time.

## Emailed codes

- Wrong passwords no longer use up the limit on emailed codes.
- Sign-in codes (sent only after the right password) and recovery or sign-up codes are limited separately, each to 3 per inbox in 15 minutes. Otherwise a stranger could ask for recovery codes to stop a buyer signing in.
- Limits per internet address and per device are unchanged.

## Not included

Wrong passwords typed by someone already signed in (Buy Now, withdrawals, two-step settings) keep their existing limits and don't lock sign-in.
