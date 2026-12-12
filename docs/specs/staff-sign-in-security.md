# Staff sign-in security

Owner-approved 2026-12-12 (staff and roles part 3a). Rules live in `staffSignInRules` (`packages/shared/src/staff-session.ts`).

## Lockout

- Five wrong passwords or authenticator codes in a row lock a staff account for 15 minutes. A missing code (the first step of a two-step sign-in) doesn't count.
- While locked, even the right password is refused with the same answer as the sign-in rate limit ("Too many attempts. Try again later."), so a lock doesn't reveal that an account exists.
- Wrong attempts during a lock don't extend it or send more email.
- A successful sign-in resets the count.
- Recovery-code sign-in refuses a locked account, and a wrong password there counts too.
- The fifth failure writes `staff.locked` to the audit log and emails the person, with a link to reset their password.
- Each failure writes `staff.sign_in_failed` with the masked address. The staff member page (part 3b) counts these over 30 days.
- Failures are counted in their own transaction with a row lock, so concurrent wrong attempts count once each.
- The existing per-address limits still apply (5 sign-in requests per email per 15 minutes).

## Devices

- Every staff sign-in, by password or recovery code, records one `staff_sign_ins` row per session family. Token renewals keep the same row.
- Each row holds:
  - a device name worked out from the browser's user-agent, such as "Chrome on Windows" (the full user-agent is not stored);
  - a masked address (`102.89.x.x`; IPv6 keeps two groups);
  - the sign-in method.
- There is no location lookup.
- A sign-in from a device not used in the last 90 days emails the person with the device, masked address and time. The account's first recorded sign-in doesn't.

## Password reset by email

- **Requesting a link:**
  - "Forgot password?" on the staff sign-in page calls `POST /auth/staff/password-reset/request`. It answers the same for any address and is rate-limited by address, IP and globally.
  - Only active, verified, non-archived staff with a password get a link.
  - Links are single-use, last 30 minutes and are stored only as a hash.
  - A newer link replaces older unused ones.
  - The emailed link is dropped from the stored notification once sent, and is not sent if it already expired or was used.
- **Using the link:** `/reset-password#<token>` checks the link (`/check`), asks for the new password (at least 15 characters) and, when two-step sign-in is on, an authenticator or recovery code. It then calls `/finish`.
- **On finish:**
  - stores the new password and its date;
  - clears any lock and the sign-in limit for that address;
  - revokes every session, with the bid fence;
  - closes pending sign-in and security codes;
  - uses up every open reset link;
  - writes `staff.password_reset` to the audit log.
- It does not sign in.
- A wrong code still counts towards the link's 5 attempts.
- Admin-sent reset links and early unlock come with the staff member page (part 3b).

## Emails

Template `staff-security-v1`, with kinds `locked`, `new-device` and `password-reset`, sent through the notification outbox.
